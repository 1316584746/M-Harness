import { describe, expect, it } from "vitest";
import { artifactBlock } from "../desktop/renderer/src/lib/taskArtifacts";
import { groupSystem, type TaskGroupBinding } from "../src/channels/group-task";
import { GROUP_ANSWER_GUIDE, unboundGroupRules } from "../src/prompt/group";

const bind: TaskGroupBinding = { groupId: "oc_g", taskId: "t1", title: "订单退款优化", briefing: "【任务】订单退款优化\n关联仓库：\n- ms-order：D:/repo/ms-order", repos: ["ms-order"] };

describe("群里回答：对照绑定的需求", () => {
  it("绑定了需求的群：系统提示里有需求说明、回答要求（对照需求 / 查证 / 结论 + 依据 / 自检）", () => {
    const s = groupSystem(bind, true);
    expect(s).toContain("订单退款优化");
    expect(s).toContain(GROUP_ANSWER_GUIDE);
    for (const k of ["对照需求", "仓库/路径:行号", "先用一两句话给结论", "自检", "群聊上下文"]) expect(s).toContain(k);
    expect(s).toContain("只能读，不能改文件");
  });

  it("没绑定需求的群：明说没有需求可对照、不能编；访客只读", () => {
    const g = unboundGroupRules(true);
    expect(g).toContain("没有绑定需求任务");
    expect(g).toContain("我没法确认");
    expect(g).toContain("只能读");
    expect(unboundGroupRules(false)).not.toContain("只能读");
  });
});

describe("任务产物给群里的 AI 看", () => {
  const u = (name: string, text = "做吧") => ({ role: "user" as const, text, step: { name } });
  const a = (text: string, status: "done" | "running" | "error" = "done") => ({ role: "assistant" as const, text, status });

  it("每一步取最新一次完成的；随口问的、跑到一半的、失败的不算", () => {
    const b = artifactBlock([
      u("业务分析"),
      a("旧的分析"),
      u("业务分析"),
      a("新的分析：影响 ms-order"),
      u("方案设计"),
      a("方案：改退款接口"),
      { role: "user", text: "随口问一下" },
      a("随口答"),
      u("进行开发"),
      a("写到一半", "running"),
      u("评审"),
      a("出错了", "error"),
    ]);
    expect(b).toContain("## 业务分析\n新的分析：影响 ms-order");
    expect(b).not.toContain("旧的分析");
    expect(b).toContain("## 方案设计\n方案：改退款接口");
    expect(b).not.toContain("随口答");
    expect(b).not.toContain("写到一半");
    expect(b).not.toContain("出错了");
    expect(b.indexOf("业务分析")).toBeLessThan(b.indexOf("方案设计"));
  });

  it("没有任何完成的步骤：空", () => {
    expect(artifactBlock([])).toBe("");
    expect(artifactBlock([{ role: "user", text: "你好" }, a("你好")])).toBe("");
  });

  it("太长的产物截掉后半（开头的结论 / 范围最重要），并提示被截断", () => {
    const long = "结论在最前。" + "细节".repeat(5000);
    const b = artifactBlock([u("方案设计"), a(long)], 1000, 3000);
    expect(b).toContain("结论在最前");
    expect(b).toContain("已截断");
    expect(b.length).toBeLessThan(1500);
  });
});
