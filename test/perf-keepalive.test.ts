import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (...p: string[]) => fs.readFileSync(path.resolve(process.cwd(), ...p), "utf8");
const app = () => read("desktop/renderer/src/App.tsx");

describe("系统卡顿防回归：流式事件别连带重渲染所有常驻页面", () => {
  it("页面常驻挂载时隐藏期间跳过重渲染（keepAlive），回到页面用最新 props", () => {
    const s = app();
    expect(s).toContain("const keepAlive");
    expect(s).toContain("!prev.active && !next.active");
    expect(s).toContain("<DatabasePage");
    expect(s).toContain("<TaskPageView");
    expect(s).toContain("<ChatPage");
  });

  it("任务同步主进程先指纹挡刷新再防抖，不每 100ms 重跑 artifactBlock / 查 bug 清单 / 整表 stringify", () => {
    const s = app();
    expect(s).toContain("lastFp");
    expect(s).toContain("}, 400);");
  });

  it("插件界面只常驻最近 3 个，被挤掉的回插件栏重新加载", () => {
    expect(app()).toContain("openedPlugins.slice(-3)");
  });

  it("任务页轮次包装按身份复用，buildRunView / stepKeyInfo 走按身份缓存", () => {
    const s = read("desktop/renderer/src/pages/Task.tsx");
    expect(s).toContain("roundCache");
    expect(s).toContain("cachedRunView");
    expect(s).toContain("stepKeyLines");
    expect(s).not.toContain("JSON.stringify(r.ai.events ?? [])).length");
  });

  it("数据库树大库默认只列前 300 张表，行支持 content-visibility", () => {
    expect(read("desktop/renderer/src/pages/db/DbTree.tsx")).toContain("list.slice(0, 300)");
    expect(read("desktop/renderer/src/styles.css")).toMatch(/\.dt-row\s*\{\s*content-visibility:\s*auto/);
  });
});
