import { describe, expect, it } from "vitest";
import { groupCatchUp } from "../desktop/renderer/src/lib/groupCatchUp";

type T = Parameters<typeof groupCatchUp>[0][number];

const run = (startedAt: number): T[] => [
  { role: "user", text: "分析一下这个需求" },
  { role: "assistant", text: "分析完了", provider: "cursor", startedAt, status: "done" },
];
const grp = (who: string | null, q: string, a: string, at: number, ok = true): T[] => [
  { role: "user", text: `${who ? `[群消息·${who}]` : "[群消息]"} ${q}` },
  { role: "assistant", text: a, provider: "飞书群", startedAt: at - 1000, times: [at], status: ok ? "done" : "error" },
];

describe("群里的问答补给任务对话的模型", () => {
  it("上一次运行之后新记的群问答带上（群主 / 群成员都标明是谁），运行之前的不再带", () => {
    const turns = [...grp("张三", "旧问题", "旧答案", 500), ...run(1000), ...grp("李四", "退款会影响哪些服务？", "会影响订单和支付。\n详见方案。", 2000), ...grp(null, "那库存呢", "库存不受影响", 3000)];
    const s = groupCatchUp(turns);
    expect(s).toContain("背景资料");
    expect(s).toContain("李四");
    expect(s).toContain("问：退款会影响哪些服务？");
    expect(s).toContain("机器人答：会影响订单和支付。");
    expect(s).toContain("群主（你的主人）");
    expect(s).toContain("问：那库存呢");
    expect(s).not.toContain("旧问题");
    expect(s.indexOf("李四")).toBeLessThan(s.indexOf("群主")); // 按时间顺序
  });

  it("没有新的群问答 / 没有群问答 / 还没跑过：按情况返回空串或全部", () => {
    expect(groupCatchUp([])).toBe("");
    expect(groupCatchUp(run(1000))).toBe("");
    expect(groupCatchUp([...grp("张三", "q", "a", 500), ...run(1000)])).toBe("");
    // 还没跑过任何一轮：群里问过的都算没看过
    expect(groupCatchUp(grp("张三", "最早的问题", "最早的答案", 500))).toContain("最早的问题");
  });

  it("上一次运行之后又跑了一轮就不再带；失败的标明没答成；模型自己跑的问题（带群前缀的用户消息）不算", () => {
    const failed = groupCatchUp([...run(1000), ...grp("王五", "出错的", "运行失败", 2000, false)]);
    expect(failed).toContain("机器人没答成：运行失败");
    const dispatched: T[] = [
      ...run(1000),
      { role: "user", text: "[群消息] 群主直接在群里让任务跑的" },
      { role: "assistant", text: "好的", provider: "cursor", startedAt: 2500, status: "done" },
    ];
    expect(groupCatchUp(dispatched)).toBe("");
    expect(groupCatchUp([...dispatched, ...grp("赵六", "之后的", "答", 3000)])).toContain("之后的");
    expect(groupCatchUp([...dispatched, ...grp("赵六", "之后的", "答", 3000)])).not.toContain("群主直接");
  });

  it("太多只带最近的并说明有几条没列出；过长的问题和回答截断", () => {
    const many = Array.from({ length: 14 }, (_, i) => grp("张三", `问题${i}`, `答案${i}`, 2000 + i)).flat();
    const s = groupCatchUp([...run(1000), ...many]);
    expect(s).toContain("问题13");
    expect(s).not.toContain("问题3：");
    expect(s).toContain("更早的 4 条没有列出");

    const long = groupCatchUp([...run(1000), ...grp("张三", "问".repeat(1000), "答".repeat(5000), 2000)]);
    expect(long.length).toBeLessThan(1700);
    expect(long).toContain("已截断");
  });
});
