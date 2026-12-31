import { describe, expect, it } from "vitest";
import { ConnectionCenter } from "../desktop/main/connection-center";
import type { ConnectionStore } from "../desktop/main/connections";
import type { Connection, ConnectionInput } from "../desktop/shared/connections";

// ConnectionCenter 从 backend.ts 拆出（M6 渐进拆分第五块）：存删启停的踢缓存/通知口径、
// GitLab 一键建连、测试补已保存秘密不变，用内存假存储 + 计数回调锁定（真实存储/探测由既有测试覆盖）
function fakeStore(initial: Connection[] = []) {
  const items = [...initial];
  const secrets: Record<string, Record<string, string>> = { c1: { token: "saved-token" } };
  let seq = 100;
  const store = {
    list: () => items,
    get: (id: string) => items.find(c => c.id === id),
    save: (input: ConnectionInput) => {
      const conn: Connection = {
        id: input.id ?? `c${++seq}`,
        kind: input.kind,
        name: input.name,
        env: input.env ?? "",
        machine: input.machine ?? "",
        enabled: true,
        fields: input.fields ?? {},
        secretSet: {},
        createdAt: 1,
        updatedAt: 2,
      };
      const i = items.findIndex(c => c.id === conn.id);
      if (i >= 0) items[i] = conn;
      else items.push(conn);
      return conn;
    },
    remove: (id: string) => {
      const i = items.findIndex(c => c.id === id);
      if (i < 0) return { ok: false, usedBy: undefined as string[] | undefined };
      if (id === "c1") return { ok: false, usedBy: ["灰度终端"] };
      items.splice(i, 1);
      return { ok: true, usedBy: undefined as string[] | undefined };
    },
    setEnabled: (id: string, enabled: boolean) => {
      const c = items.find(x => x.id === id);
      if (!c) throw new Error("不存在");
      c.enabled = enabled;
    },
    secretsOf: (id: string) => secrets[id] ?? {},
    revealSecrets: (id: string) => secrets[id] ?? {},
  };
  return { store, items };
}

const conn = (over: Partial<Connection> = {}): Connection => ({
  id: "c1",
  kind: "gitlab",
  name: "GitLab（来自代码托管设置）",
  env: "生产",
  machine: "",
  enabled: true,
  fields: { url: "https://gitlab.example.com" },
  secretSet: { token: true },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function make(initial: Connection[] = []) {
  const { store, items } = fakeStore(initial);
  const evicted: string[] = [];
  let notified = 0;
  let gitlab = { url: "https://gitlab.example.com", token: "tok", enabled: true };
  const center = new ConnectionCenter({
    store: () => store as unknown as ConnectionStore,
    gitlab: () => gitlab,
    evict: id => evicted.push(id),
    notifyChanged: () => notified++,
    dbLogin: async () => "8.0.0",
    testConnection: async (input, saved, deps) => ({ ok: true, ms: 1, message: "ok", detail: `${input.kind}|${saved.token ?? ""}|${deps.serverFields?.("c1")?.url ?? ""}` }),
    sls: () => ({ projects: async () => ["p1"], logstores: async () => ["ls1"], query: async (req: any) => [{ connId: req.connId }] }) as never,
  });
  return { center, items, evicted, notified: () => notified, setGitlab: (g: typeof gitlab) => (gitlab = g) };
}

const input = (over: Partial<ConnectionInput> = {}): ConnectionInput => ({ kind: "database", name: "库1", env: "测试", machine: "", fields: {}, secrets: {}, ...over });

describe("ConnectionCenter（拆自 backend 的连接增删改查/测试）", () => {
  it("保存：新建不踢缓存、编辑踢旧缓存，两种都通知界面；存储抛错转明确错误不抛", () => {
    const { center, evicted, notified } = make();
    expect(center.save(input()).ok).toBe(true);
    expect(evicted).toEqual([]);
    expect(center.save(input({ id: "c9" })).ok).toBe(true);
    expect(evicted).toEqual(["c9"]);
    expect(notified()).toBe(2);

    const boom = make();
    (boom.center as any); // 占位保持结构清晰
    const bad = new ConnectionCenter({
      store: () => ({ save: () => { throw new Error("盘坏了"); } }) as never,
      gitlab: () => ({ url: "", token: "", enabled: false }),
      evict: () => {},
      notifyChanged: () => {},
      dbLogin: async () => "",
      testConnection: async () => ({ ok: true, ms: 1, message: "ok" }),
      sls: () => { throw new Error("unused"); },
    });
    expect(bad.save(input())).toEqual({ ok: false, error: "盘坏了" });
  });

  it("删除：被引用时拒删并点名是谁，删掉后踢缓存+通知，不存在报明确错误", () => {
    const { center, evicted, notified } = make([conn(), conn({ id: "c2", kind: "database", name: "库2" })]);
    expect(center.remove("c1")).toEqual({ ok: false, error: "还有内嵌终端连接在用它：灰度终端，先改掉那边再删" });
    expect(center.remove("nope")).toEqual({ ok: false, error: "这个连接已经不存在了" });
    expect(center.remove("c2")).toEqual({ ok: true });
    expect(evicted).toEqual(["c2"]);
    expect(notified()).toBe(1);
  });

  it("启停：停用踢缓存、启用不踢，都通知；列表不脱敏但也不含秘密（透传存储结果）", () => {
    const { center, evicted, notified, items } = make([conn()]);
    expect(center.list().map(c => c.id)).toEqual(["c1"]);
    expect(center.setEnabled("c1", true)).toEqual({ ok: true });
    expect(evicted).toEqual([]);
    expect(center.setEnabled("c1", false)).toEqual({ ok: true });
    expect(evicted).toEqual(["c1"]);
    expect(items[0].enabled).toBe(false);
    expect(notified()).toBe(2);
    expect(center.setEnabled("nope", true).ok).toBe(false);
    expect(center.secrets("c1")).toEqual({ token: "saved-token" });
  });

  it("GitLab 一键建连：没令牌/未启用拒绝；已有同名连接保留 env 与字段只换地址令牌", () => {
    const { center, setGitlab } = make([conn()]);
    expect(center.gitlabHostsInfo()).toEqual({ hasToken: true, url: "https://gitlab.example.com", exists: true });
    setGitlab({ url: "https://gitlab.example.com", token: "", enabled: true });
    expect(center.gitlabHostsInfo().hasToken).toBe(false);
    expect(center.connectionFromHosts()).toEqual({ ok: false, error: "「设置 → 代码托管」里还没有填 GitLab 令牌" });

    setGitlab({ url: "https://gl.new.example.com/", token: "tok2", enabled: true });
    const r = center.connectionFromHosts();
    expect(r.ok).toBe(true);
    expect(r.conn).toMatchObject({ id: "c1", env: "生产" });
    expect(r.conn?.fields.url).toBe("https://gl.new.example.com/");
    expect(r.conn?.fields.authMethod).toBe("token");
  });

  it("测试连接：已保存的秘密补进探测、内嵌终端的服务器字段从存储取", async () => {
    const { center } = make([conn()]);
    const r = await center.test(input({ id: "c1", kind: "terminal" }));
    expect(r.detail).toBe("terminal|saved-token|https://gitlab.example.com");
  });

  it("SLS 三个方法透传并统一 connId 转字符串", async () => {
    const { center } = make();
    expect(await center.slsProjects(7 as never)).toEqual(["p1"]);
    expect(await center.slsLogstores("c1")).toEqual(["ls1"]);
    expect(await center.slsQuery({ connId: 9 } as never)).toEqual([{ connId: "9" }]);
  });
});
