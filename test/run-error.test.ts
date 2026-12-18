import { describe, expect, it } from "vitest";
import { explainRunError } from "../desktop/renderer/src/lib/runError";

describe("运行失败文案：只思考空转看门狗", () => {
  it("看门狗自动停下（aborted）→ 说清是自动停、不是用户点停止，并给出继续/调上限的办法", () => {
    const e = explainRunError("长时间只有思考、没有工具调用或产出，已自动停下避免继续消耗额度（点「继续」带进度接着做）", true);
    expect(e.title).toContain("只有思考");
    expect(e.title).toContain("自动停下");
    expect(e.userAborted).toBeUndefined();
    expect(e.hints.join("\n")).toContain("继续");
    expect(e.hints.join("\n")).toContain("stallSec");
  });
});

describe("运行失败文案：OpenCode Go / 按量余额", () => {
  it("402：Key 有 Go 订阅但打到按量 Zen、余额为 0 → 指去 Go 地址", () => {
    const e = explainRunError(
      "Error: OpenCode：当前地址按量扣余额、不是 Go 套餐，余额为 0 被拒（402）。（This model is from OpenCode API, which is billed from your balance, not your Go subscription. Your balance is empty. Switch to an OpenCode Go model, or add balance）",
    );
    expect(e.title).toContain("余额");
    expect(e.hints.join("\n")).toContain("https://opencode.ai/zen/go/v1");
    expect(e.hints.join("\n")).toContain("刷新");
  });

  it("429 GoUsageLimitError：说清是 Go 套餐额度用完，并给重置/兜底办法", () => {
    const e = explainRunError(
      "Error: OpenCode Go 套餐额度用完了（429， (weekly, resets in 3d 17h)）：（{\"type\":\"error\",\"error\":{\"type\":\"GoUsageLimitError\",\"message\":\"OpenCode Go usage limit reached (weekly, resets in 3d 17h)\"}}）",
    );
    expect(e.title).toContain("Go 套餐额度");
    expect(e.hints.join("\n")).toContain("Use balance");
  });
});

describe("运行失败文案：命令不存在", () => {
  it("找不到命令 agy（ACP 客户端已归一化）→ 点名是哪个命令找不到", () => {
    const e = explainRunError("找不到命令 agy（请先安装并保证在 PATH 中，或在设置里填绝对路径）");
    expect(e.title).toContain("找不到命令行 Agent");
    expect(e.detail ?? "").toContain("agy");
  });

  it("Windows cmd 中文报错原文（不是内部或外部命令）→ 同样归到命令不存在", () => {
    const e = explainRunError("agy 已退出（码 1）：'agy' 不是内部或外部命令，也不是可运行的程序或批处理文件。");
    expect(e.title).toContain("找不到命令行 Agent");
  });
});
