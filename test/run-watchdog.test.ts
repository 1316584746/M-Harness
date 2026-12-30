import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("运行路径兜底定时器不再用 unref", () => {
  it("runtime 准备预算、cursor 连接超时/选模型、loop 停滞看门狗、整轮时限都不用 unref", () => {
    expect(read("src/runtime.ts")).not.toContain(".unref");
    expect(read("src/models/cursor-sdk.ts")).not.toContain(".unref");
    expect(read("src/core/loop.ts")).not.toContain("timer.unref");
    expect(read("src/core/deadline.ts")).not.toContain(".unref");
    expect(read("src/channels/ask-gate.ts")).not.toContain("timer.unref");
  });

  it("分支选择器切换/拉取有界面侧超时兜底", () => {
    const s = read("desktop/renderer/src/components/BranchPicker.tsx");
    expect(s).toContain("timeoutNull(api.switchBranch");
    expect(s).toContain("timeoutNull(api.fetchRepo");
  });

  it("运行记录写入失败留痕（不再静默吞掉）", () => {
    expect(read("src/core/trace.ts")).toContain("写入运行记录失败");
  });

  it("git 调用超时后强制结算（不依赖 close 事件）", () => {
    const s = read("src/tools/git.ts");
    expect(s).toContain("forceAfterKill");
    expect(s).toContain("taskkill");
  });

  it("Cursor 代理的导入也设了限时", () => {
    expect(read("src/models/cursor-sdk.ts")).toContain('withTimeout(import(/* @vite-ignore */ pkg), CONNECT_TIMEOUT_MS, "加载 @cursor/sdk")');
  });

  it("续接失败分类处理：网络类保留锚点（对齐 Flowship runner），确定性失败才删锚点新开", () => {
    const s = read("src/models/cursor-sdk.ts");
    expect(s).toContain("续接失败分类处理");
    expect(s).toContain("if (signal.aborted || isRetryableRunError(e)) throw friendlyConnError(e);");
  });

  it("配置迁移写盘也走原子写（写一半断电不把配置写坏）", () => {
    const s = read("desktop/main/backend.ts");
    expect(s.match(/writeFileAtomic\(this\.configFile/g)?.length ?? 0).toBeGreaterThanOrEqual(7);
    expect(s).not.toContain("writeFileSync(this.configFile, JSON.stringify(j");
  });

  it("Cursor 流结束后的 wait() 也封顶（流完但 wait 不返回时不干等）", () => {
    expect(read("src/models/cursor-sdk.ts")).toContain('withTimeout(cur.wait(), CONNECT_TIMEOUT_MS * 4, "等待 Cursor 本轮结束")');
  });

  it("事件翻译坏消息跳过、模型目录失败冷却、MCP 工具同名改名（对齐 Flowship）", () => {
    const c = read("src/models/cursor-sdk.ts");
    expect(c).toContain("事件翻译失败、已跳过一条流事件");
    expect(c).toContain("PICK_FAIL_COOLDOWN_MS");
    expect(read("src/mcp/manager.ts")).toContain("工具名冲突");
  });
});
