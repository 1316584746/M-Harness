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

describe("运行失败文案：CLI 未登录（别跟 API Key 混）", () => {
  it("agy 未登录原文（not signed in）→ 说清是没登录、指去 agy login，别提示填 API Key", () => {
    const e = explainRunError("Error: not signed in; run 'agy.exe login' to sign in");
    expect(e.title).toContain("还没登录");
    expect(e.title).not.toContain("API Key");
    expect(e.hints.join("\n")).toContain("agy login");
    expect(e.hints.join("\n")).toContain("不用填 API Key");
  });

  it("真实链路原文（ACP -32000 经 formatAcpError 包装）→ 归未登录类，不被 Authentication 带偏到 API Key", () => {
    const e = explainRunError("需要先在终端登录 CLI（Authentication required）。请运行对应命令登录后再试");
    expect(e.title).toContain("还没登录");
    expect(e.title).not.toContain("API Key");
  });

  it("401 Invalid API Key → 仍归 API Key 类", () => {
    const e = explainRunError("Error: 401 Invalid API Key provided");
    expect(e.title).toContain("API Key 无效");
  });
});
