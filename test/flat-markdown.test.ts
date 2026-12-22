import { describe, expect, it } from "vitest";
import { repairFlatMarkdown, tidyReply } from "../desktop/renderer/src/lib/flatMarkdown";

describe("repairFlatMarkdown：把换行全丢了的回复还原", () => {
  it("正常带换行的回复、短文字、没有 Markdown 痕迹的长文字原样返回", () => {
    const ok = "第一段\n\n## 标题\n\n- a\n- b ".repeat(10);
    expect(repairFlatMarkdown(ok)).toBe(ok);
    expect(repairFlatMarkdown("## 短")).toBe("## 短");
    const prose = "这是一段很长的普通文字，没有任何标题、表格或者编号条目，只是一直在说话。".repeat(8);
    expect(repairFlatMarkdown(prose)).toContain("只是一直在说话。\n\n这是一段很长的普通文字");
    const hash = "C# 和 F# 都是语言，item #3 也不是标题。".repeat(8);
    expect(repairFlatMarkdown(hash)).toContain("也不是标题。\n\nC# 和 F#");
    expect(repairFlatMarkdown(hash)).not.toContain("##");
  });

  it("表格：一行一行拆开，表头前面空一行", () => {
    const flat =
      "线上 start 用的是 prod，基线里实际会进这个进程的是包内配置，这几项在线上不会加载，机器上这份没有、而基线里有的是下面这些。有实际取值的：|配置项 |基线里的值 ||---|---|| `spring.kafka.consumer.auto-offset-reset` | `latest` || `spring.kafka.listener.ack-mode` | `manual` || `common.search.pageSize` | `20` |基线里有这几个键，值是空的。";
    const out = repairFlatMarkdown(flat);
    const lines = out.split("\n");
    expect(lines).toContain("|配置项 |基线里的值 |");
    expect(lines).toContain("|---|---|");
    expect(lines).toContain("| `spring.kafka.consumer.auto-offset-reset` | `latest` |");
    expect(lines).toContain("| `spring.kafka.listener.ack-mode` | `manual` |");
    // 表头前面是空行，不和正文挤在一起
    const i = lines.indexOf("|配置项 |基线里的值 |");
    expect(lines[i - 1]).toBe("");
    expect(lines[i - 2]).toContain("有实际取值的：");
  });

  it("标题和加粗编号条目：另起一段", () => {
    const flat =
      "方案主体能对上 PRD：花果现有下单页发订阅单、资格校验、待支付可取消，对照当前代码，方案里有几处会直接做歪，需要先改文档再开发。## 必须先改**1.支付链接写错了**，按现文实现家长打开不会直接支付。**2.创建订阅的收货信息缺失**，要补手机号。**3.取消订单不会取消订阅**，待授权订阅可以重复建。";
    const out = repairFlatMarkdown(flat);
    expect(out).toContain("\n\n## 必须先改\n\n**1.支付链接写错了**");
    expect(out).toContain("\n\n**2.创建订阅的收货信息缺失**");
    expect(out).toContain("\n\n**3.取消订单不会取消订阅**");
  });

  it("同一段话重复贴了好几遍时只留一遍，接口和句子分开", () => {
    const one =
      "全流程主线是对的，建单到拓科与方案一致。但 1.2 图里还挂着已删除的 GET /api/multi-child/check 准入接口，与方案不一致。";
    const out = tidyReply(one + one + one);
    expect(out.split("全流程主线是对的").length - 1).toBe(1);
    expect(out).toContain("\n\nGET /api/multi-child/check");
    expect(out).toContain("与方案一致。\n\n但");
  });

  it("长段按场景和功能拆开：全流程、图、接口不要挤在一行", () => {
    const flat =
      "全流程主线是对的，建单到拓科与方案一致。但 1.2 图里还挂着已删除的 GET /api/multi-child/check 准入接口，与方案不一致。方案设计 1.2 图需要按现方案重画，提交后创建内校验不再走这个接口。";
    const out = tidyReply(flat);
    expect(out).toContain("与方案一致。\n\n但");
    expect(out).toContain("\n\nGET /api/multi-child/check");
    expect(out.split("\n").some(l => l.includes("方案设计"))).toBe(true);
    expect(out).toMatch(/方案不一致。\n\n方案设计/);
    expect(out).not.toMatch(/校验\n/);
  });
});
