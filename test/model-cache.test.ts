import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ModelCache } from "../desktop/main/model-cache";
import type { ProbeRequest, ProbeResult } from "../src/models/probe";

// ModelCache 从 backend.ts 拆出（M6 渐进拆分第三块）：缓存键/TTL/cacheOnly/并发去重/失败回旧值口径不变，
// 用假探测锁定（真实联网口径由 updater.test.ts 的 Backend.providerModels 用例覆盖）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-modelcache-"));
const file = path.join(dir, "models-cache.json");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let provider: { type?: string; baseURL?: string; apiKey?: string; command?: string } | undefined = { type: "openai-compat", baseURL: "http://x", apiKey: "k1" };
let probeCalls = 0;
let probeResult: ProbeResult = { ok: true, models: ["m-a", "m-b"] };
const probe = async (_req: ProbeRequest): Promise<ProbeResult> => {
  probeCalls++;
  return probeResult;
};
const make = () => new ModelCache({ cacheFile: () => file, providerOf: () => provider, probe });

describe("ModelCache（拆自 backend 的模型列表缓存）", () => {
  it("未知 provider 返回明确错误、不联网", async () => {
    provider = undefined;
    expect(await make().list("nope")).toEqual({ ok: false, error: "未知 provider：nope" });
    expect(probeCalls).toBe(0);
    provider = { type: "openai-compat", baseURL: "http://x", apiKey: "k1" };
  });

  it("cacheOnly 无缓存不联网；并发只探一次；命中缓存不联网；refresh 才联网；新实例读磁盘缓存", async () => {
    const c = make();
    expect((await c.list("x", { cacheOnly: true })).ok).toBe(false);
    expect(probeCalls).toBe(0);

    const [r1, r2] = await Promise.all([c.list("x"), c.list("x")]);
    expect(r1.models).toEqual(["m-a", "m-b"]);
    expect(r2.ok).toBe(true);
    expect(probeCalls).toBe(1);

    const hit = await c.list("x");
    expect(hit.cached).toBe(true);
    expect(probeCalls).toBe(1);

    await c.list("x", { refresh: true });
    expect(probeCalls).toBe(2);

    const disk = await make().list("x", { cacheOnly: true });
    expect(disk).toMatchObject({ ok: true, cached: true, models: ["m-a", "m-b"] });
    expect(probeCalls).toBe(2);
  });

  it("联网失败但有旧列表时继续给旧的；Key 变了缓存自动失效", async () => {
    const c = make();
    probeResult = { ok: false, error: "network down" };
    const fallback = await c.list("x", { refresh: true });
    expect(fallback).toMatchObject({ ok: true, cached: true, models: ["m-a", "m-b"] });
    probeResult = { ok: true, models: ["m-a", "m-b"] };

    // Key 换了 → 指纹键不同 → cacheOnly 读不到旧缓存
    const prev = provider;
    provider = { ...prev, apiKey: "k2" };
    expect((await make().list("x", { cacheOnly: true })).ok).toBe(false);
    provider = prev;
  });
});
