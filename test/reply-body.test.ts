import { describe, expect, it } from "vitest";
import { replyBody } from "../src/channels/group-task";

describe("发回飞书的运行结果文字", () => {
  it("步数用完：有总结就带上进展并提示回复「继续」；没有总结也给出下一步", () => {
    const a = replyBody({ reason: "max_steps", text: "已查完订单表，还差支付表", error: "超过最大步数 20" });
    expect(a).toContain("步数用完了");
    expect(a).toContain("已查完订单表，还差支付表");
    expect(a).toContain("回复「继续」");
    const b = replyBody({ reason: "max_steps", error: "超过最大步数 20" });
    expect(b).toContain("回复「继续」");
    expect(b).not.toContain("进展如下");
  });

  it("其余情况不变", () => {
    expect(replyBody({ reason: "final", text: "好了" })).toBe("好了");
    expect(replyBody({ reason: "error", error: "炸了" })).toBe("任务未完成：炸了");
    expect(replyBody({ reason: "aborted", text: "" })).toContain("已中断");
  });
});
