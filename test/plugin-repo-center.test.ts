import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PluginRepoCenter } from "../desktop/main/plugin-repo-center";
import type { PluginRepo } from "../desktop/shared/plugins";

// PluginRepoCenter 从 backend.ts 拆出（M6 插件分区第一块）：种子预置、增删启停错误口径、测试读目录不变，
// 用真实 PluginRepos + 临时文件 + 假 testRepo 锁定（存储层本身的保留/迁移逻辑由既有测试覆盖）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-plugrepos-"));
const file = path.join(dir, "plugin-repos.json");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let tested: PluginRepo[] = [];
const make = () =>
  new PluginRepoCenter({
    file: () => file,
    dbxCatalogUrl: () => "https://example.com/dbx-catalog.json",
    officialRepoUrl: () => null,
    testRepo: async (r: PluginRepo) => {
      tested.push(r);
      return { entries: ["a", "b", "c", "d", "e", "f", "g"].map(name => ({ name }) as never), skipped: [] };
    },
  });

describe("PluginRepoCenter（拆自 backend 的插件仓库）", () => {
  it("首次访问预置种子仓库（DBX 行在列，官方关闭时不预置官方），store 懒建单例", () => {
    const c = make();
    const list = c.list();
    expect(list.some(r => r.url.includes("dbx-catalog.json"))).toBe(true);
    expect(c.store()).toBe(c.store());
  });

  it("添加/删除/启停走通，重复与不存在走明确错误", () => {
    const c = make();
    expect(c.add({ name: "我的源", url: "https://example.com/plugins.json" })).toEqual({ ok: true });
    expect(c.add({ name: "我的源", url: "https://example.com/other.json" }).ok).toBe(false); // 名称重复
    expect(c.add({ name: "坏地址", url: "ftp://example.com/x.json" }).ok).toBe(false);
    const added = c.list().find(r => r.name === "我的源");
    expect(added?.enabled).toBe(true);
    expect(c.setEnabled(added!.id, false)).toEqual({ ok: true });
    expect(c.list().find(r => r.id === added!.id)?.enabled).toBe(false);
    expect(c.setEnabled("没有这个", true)).toEqual({ ok: false, error: "没有这个仓库" });
    expect(c.remove("没有这个")).toEqual({ ok: false, error: "没有这个仓库" });
    expect(c.remove(added!.id)).toEqual({ ok: true });
    expect(c.list().some(r => r.id === added!.id)).toBe(false);
  });

  it("测试仓库：地址先校验，调 testRepo 成功给数量与前 5 个名字；坏地址不调 testRepo", async () => {
    tested = [];
    const c = make();
    const ok = await c.test({ name: "", url: "https://example.com/plugins.json" });
    expect(ok).toMatchObject({ ok: true, count: 7 });
    expect(ok.names).toEqual(["a", "b", "c", "d", "e"]);
    expect(tested[0]).toMatchObject({ id: "test", name: "测试", enabled: true });

    const before = tested.length;
    const bad = await c.test({ name: "x", url: "ftp://example.com/x.json" });
    expect(bad.ok).toBe(false);
    expect(tested.length).toBe(before);
  });
});
