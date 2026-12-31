import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PluginCenter } from "../desktop/main/plugin-center";

// PluginCenter 从 backend.ts 拆出（M6 插件分区第二块）：这里只测不联网的短路路径与配置映射，
// 真扫描/真安装由打包冒烟与 plugin-native-install 既有测试覆盖
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mh-plugcenter-"));
const skillsDir = path.join(dir, "skills");
const configFile = path.join(dir, "harness.config.json");
fs.mkdirSync(skillsDir, { recursive: true });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function make(providers: Record<string, unknown> = {}) {
  let stopped = 0;
  const center = new PluginCenter({
    home: () => dir,
    skillsDir: () => skillsDir,
    configFile: () => configFile,
    config: () => ({ providers }) as never,
    saveConfig: () => ({ ok: true }),
    saveSkill: () => ({ ok: true }),
    stopPluginHost: async () => {
      stopped++;
    },
    reposExtra: () => [],
  });
  return { center, stoppedCount: () => stopped };
}

describe("PluginCenter（拆自 backend 的插件市场/安装/资源导入）", () => {
  it("添加未知条目明确报错（要重新扫描），不写配置", async () => {
    const { center } = make();
    expect(await center.resourceAdd("没有这个条目")).toEqual({ ok: false, error: "找不到这一项了，请重新扫描一次" });
  });

  it("同步平台映射：按 provider 类型认出加过账号的平台；不认识的平台 id 直接拒", async () => {
    const { center } = make({
      a: { type: "cursor-sdk" },
      b: { type: "cli", preset: "codex" },
      c: { type: "openai-compat" },
    });
    const platforms = center.resourceSyncPlatforms();
    expect(platforms.find(p => p.id === "cursor")?.configured).toBe(true);
    expect(platforms.find(p => p.id === "codex")?.configured).toBe(true);
    expect(platforms.find(p => p.id === "claude")?.configured).toBe(false);
    expect(await center.resourceSyncScan("nope")).toEqual({ ok: false, error: "不认识这个平台" });
  });

  it("装坏包走错误返回且先停插件宿主（覆盖安装路径不断）", async () => {
    const { center, stoppedCount } = make();
    const r = await center.installPackage(new Uint8Array([1, 2, 3]));
    expect(r.ok).toBe(false);
    expect(stoppedCount()).toBe(1);
  });
});
