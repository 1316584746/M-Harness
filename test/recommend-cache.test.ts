import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RecommendCache } from "../desktop/main/recommend-cache";
import type { RecRepo } from "../desktop/main/recommend";

// RecommendCache 从 backend.ts 拆出（M6 渐进拆分第四块）：12 小时缓存/并发去重/失败回旧值口径不变，
// 用假拉榜锁定（GitHub API 本身由 recommend 的既有测试覆盖，这里只锁缓存口径）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-reccache-"));
const file = path.join(dir, "recommend-cache.json");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const repo = (full: string): RecRepo => ({ full, description: "", stars: 42, url: `https://github.com/${full}`, topics: ["a", "b", "c", "d", "e"] });
let calls = 0;
let fail = false;
const fetchTop = async (): Promise<RecRepo[]> => {
  calls++;
  if (fail) throw new Error("network down");
  return [repo("acme/one"), repo("acme/two")];
};
const make = () => new RecommendCache({ cacheFile: () => file, fetchTop });

describe("RecommendCache（拆自 backend 的推荐仓库缓存）", () => {
  it("不支持的类型直接报错、不拉榜", async () => {
    expect(await make().recommended("nope")).toEqual({ ok: false, items: [], error: "不支持的类型：nope" });
    expect(calls).toBe(0);
  });

  it("首次拉榜并映射成资源项（无简介占位、话题截 4 个、作者取 owner）；并发只拉一次；命中缓存不再拉", async () => {
    const c = make();
    const [r1, r2] = await Promise.all([c.recommended("skill"), c.recommended("skill")]);
    expect(calls).toBe(1);
    expect(r1.ok).toBe(true);
    expect(r1.items).toHaveLength(2);
    expect(r1.items[0]).toMatchObject({ key: "rec:acme/one", kind: "skill", name: "acme/one", description: "（仓库没有写简介）", author: "acme", tags: ["a", "b", "c", "d"], source: "GitHub 星标榜", stars: 42 });
    expect(r2.ok).toBe(true);

    const hit = await c.recommended("skill");
    expect(hit.at).toBe(r1.at);
    expect(calls).toBe(1);

    // 新实例读磁盘缓存、cacheOnly 语义由 hit 路径覆盖：不联网也能拿到
    const disk = await make().recommended("skill");
    expect(disk.items.map(i => i.name)).toEqual(["acme/one", "acme/two"]);
    expect(calls).toBe(1);
  });

  it("refresh 强制重拉；拉失败时有旧缓存返回 stale，没有缓存的类别返回错误", async () => {
    fail = true;
    const stale = await make().recommended("skill", true);
    expect(stale).toMatchObject({ ok: true, stale: true });
    expect(stale.items.map(i => i.name)).toEqual(["acme/one", "acme/two"]);
    expect(stale.error).toContain("network down");

    const none = await make().recommended("rule");
    expect(none.ok).toBe(false);
    expect(none.error).toContain("network down");
    fail = false;
  });
});
