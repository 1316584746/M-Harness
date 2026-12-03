import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectionStore } from "../desktop/main/connections";
import { PluginHost } from "../desktop/main/pluginhost";
import { DEFAULTS } from "../desktop/shared/connections";

// 端到端：用 M-Market 里真正的 Redis 插件 + 它的假 Redis，走本软件的连接适配和 connection/connect。
// 找不到 M-Market 仓库（和本仓库放在同一级目录）就跳过。
const MARKET = process.env.M_MARKET_DIR || path.resolve(__dirname, "..", "..", "M-Market");
const PLUGIN = path.join(MARKET, "plugins", "redis");
const MOCK = path.join(MARKET, "test", "mock-redis.mjs");
const have = fs.existsSync(path.join(PLUGIN, "manifest.json")) && fs.existsSync(MOCK) && fs.existsSync(path.join(MARKET, "shared", "rpc.cjs"));

describe.skipIf(!have)("真实的 Redis 插件：用「设置 → 连接 → Redis」，不用再填", () => {
  let tmp: string;
  let store: ConnectionStore;
  let mock: { port: number; close: () => void };
  let PASS = "";
  const hosts: PluginHost[] = [];

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "redis-e2e-"));
    store = new ConnectionStore(path.join(tmp, "home"));
    const m = await import(pathToFileURL(MOCK).href);
    PASS = m.PASS;
    mock = await m.startMockRedis();
    // 装插件：源码 + 打包时才会复制进去的 rpc.cjs
    const dir = path.join(tmp, "plugins", "redis", "versions", "9.9.9");
    fs.cpSync(PLUGIN, dir, { recursive: true });
    fs.copyFileSync(path.join(MARKET, "shared", "rpc.cjs"), path.join(dir, "bin", "rpc.cjs"));
    const mf = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...mf, version: "9.9.9" }));
  });
  afterEach(async () => {
    for (const h of hosts.splice(0)) await h.stopAll();
    mock?.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function mk(): PluginHost {
    const h = new PluginHost({
      localDir: path.join(tmp, "plugins"),
      dataRoot: path.join(tmp, "data"),
      consentFile: path.join(tmp, "consent.json"),
      launch: exe => ({ command: process.execPath, args: [exe] }),
      connections: {
        list: kind => store.list().filter(c => c.kind === kind),
        get: id => {
          const conn = store.get(id);
          return conn && { conn, secrets: store.secretsOf(id) };
        },
      },
    });
    hosts.push(h);
    return h;
  }
  const redisConn = (name: string, o: { env?: string; password?: string } = {}) =>
    store.save({ kind: "redis", name, env: o.env ?? "测试", machine: "", fields: { ...DEFAULTS.redis, host: "127.0.0.1", port: String(mock.port) }, secrets: { password: o.password ?? PASS } });

  it("插件是连接类：在列表里带 redis 类型，可选的连接来自「设置 → 连接 → Redis」，不含密码", () => {
    const c = redisConn("悟空");
    const h = mk();
    h.trust("redis");
    expect(h.list().find(p => p.id === "redis")?.connKind).toBe("redis");
    const l = h.connectionsFor("redis");
    expect(l.map(x => x.id)).toEqual([c.id]);
    expect(JSON.stringify(l)).not.toContain(PASS);
  });

  it("界面带着 connectionId 调后台：宿主自动 connection/connect，插件直接连上并读到键", async () => {
    const c = redisConn("悟空");
    const h = mk();
    h.trust("redis");
    const st = await h.request("redis", "backend.invoke", { method: "rd/status", params: { connectionId: c.id } });
    expect(st.ok, String(st.error)).toBe(true);
    expect(st.result).toMatchObject({ connected: true, fromHost: true, connName: "悟空", version: "7.2.4" });
    expect(JSON.stringify(st.result)).not.toContain(PASS);
    const ks = await h.request("redis", "backend.invoke", { method: "rd/keys", params: { connectionId: c.id, match: "user:*" } });
    expect(ks.ok).toBe(true);
    expect((ks.result as { items: { key: string }[] }).items.map(i => i.key).sort()).toEqual(["user:1", "user:2"]);
  });

  it("密码错：给出人话，而且不带密码", async () => {
    const c = redisConn("错的", { password: "wrong-pass-xyz" });
    const h = mk();
    h.trust("redis");
    const r = await h.request("redis", "backend.invoke", { method: "rd/keys", params: { connectionId: c.id } });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("账号或密码不对");
    expect(String(r.error)).not.toContain("wrong-pass-xyz");
  });

  it("「生产」环境的连接插件里永远只读", async () => {
    const c = redisConn("生产库", { env: "生产" });
    const h = mk();
    h.trust("redis");
    const a = await h.request("redis", "backend.invoke", { method: "rd/setReadonly", params: { connectionId: c.id, readonly: false } });
    expect(a.ok).toBe(false);
    expect(String(a.error)).toContain("生产");
    const w = await h.request("redis", "backend.invoke", { method: "rd/write", params: { connectionId: c.id, op: "set", key: "k", value: "1" } });
    expect(w.ok).toBe(false);
  });

  it("AI 调用：只有一个连接就直接用它，连接信息只在主进程里交给插件", async () => {
    const c = redisConn("悟空");
    const h = mk();
    h.trust("redis");
    const r = (await h.aiCall("redis", "redis_status", {})) as { content: { text: string }[] };
    expect(r.content[0].text).toContain("7.2.4");
    expect(JSON.stringify(r)).not.toContain(PASS);
    expect(c.id).toBeTruthy();
  });
});
