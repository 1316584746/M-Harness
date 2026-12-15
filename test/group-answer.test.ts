import { describe, expect, it } from "vitest";
import { artifactBlock, isProductRevision, latestProductsFromTurns, productDisplayRound, productRevisionExtra, resolveProductRevision } from "../desktop/renderer/src/lib/taskArtifacts";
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

describe("哪些话算「改产物」（才同步左侧）", () => {
  it("改稿口令 / 点名步骤要改 → true；闲聊提问 → false", () => {
    expect(isProductRevision("把接口清单补上", "方案设计")).toBe(true);
    expect(isProductRevision("方案设计里把第三节改短一点", "方案设计")).toBe(true);
    expect(isProductRevision("补上非接口改造项", "方案设计")).toBe(true);
    expect(isProductRevision("更新一下产物")).toBe(true);
    expect(isProductRevision("这个需求影响哪些服务？", "方案设计")).toBe(false);
    expect(isProductRevision("方案设计里接口清单对吗？", "方案设计")).toBe(false);
    expect(isProductRevision("请补充说明一下这个接口为什么这样设计", "方案设计")).toBe(false);
    expect(isProductRevision("只是问问，不用改产物：有几个仓库？", "方案设计")).toBe(false);
    expect(isProductRevision("你好")).toBe(false);
  });

  it("群里让按对方结论改方案 → 绑到「方案设计」产物", () => {
    const products = latestProductsFromTurns([
      { role: "user", text: "分析", step: { id: "analysis", name: "业务分析" } },
      { role: "assistant", text: "# 分析\n…", status: "done" },
      { role: "user", text: "方案", step: { id: "plan", name: "方案设计" } },
      { role: "assistant", text: "# 方案\n对接点待定", status: "done" },
    ]);
    expect(products.map(p => p.name)).toEqual(["业务分析", "方案设计"]);
    const msg = "你看看安若流年的输出结论，如果有需要我们优化改动的地方，我们的方案设计做相应改动使整体是可以对接上";
    const hit = resolveProductRevision(msg, products);
    expect(hit).toMatchObject({ id: "plan", name: "方案设计", text: "# 方案\n对接点待定" });
    expect(resolveProductRevision("按技术方案改一下接口清单", products)?.name).toBe("方案设计");
    expect(resolveProductRevision("这个需求影响哪些服务？", products)).toBeUndefined();
  });
});

describe("右侧追问同步左侧产物", () => {
  it("有已有正文：附带当前产物 + 要求输出完整正文覆盖左边", () => {
    const e = productRevisionExtra("方案设计", "## 方案\n改退款接口");
    expect(e).toContain("「方案设计」");
    expect(e).toContain("## 方案\n改退款接口");
    expect(e).toContain("同步覆盖左边「产物」栏");
    expect(e).toContain("必须输出完整正文");
  });

  it("尚无正文：只要求这一轮产出完整产物", () => {
    const e = productRevisionExtra("业务分析", undefined);
    expect(e).toContain("「业务分析」");
    expect(e).toContain("必须输出完整正文");
    expect(e).not.toContain("已有的产物");
  });

  it("超长已有正文会截断", () => {
    const e = productRevisionExtra("方案设计", "x".repeat(20001));
    expect(e).toContain("已截断");
    expect(e.length).toBeLessThan(21000);
  });

  it("最新一轮还在跑 / 失败时，展示回退到上一次成功产物", () => {
    const done = { n: 1, user: { step: { name: "方案设计" } }, ai: { status: "done" as const, text: "旧方案" } };
    const running = { n: 2, user: { step: { name: "方案设计" } }, ai: { status: "running" as const, text: "" } };
    const failed = { n: 3, user: { step: { name: "方案设计" } }, ai: { status: "error" as const, text: "崩了" } };
    expect(productDisplayRound(running, [done, running])).toBe(done);
    expect(productDisplayRound(failed, [done, running, failed])).toBe(done);
    const fresh = { n: 4, user: { step: { name: "方案设计" } }, ai: { status: "done" as const, text: "新方案" } };
    expect(productDisplayRound(fresh, [done, fresh])).toBe(fresh);
  });
});
