import { describe, expect, it } from "vitest";
import { blockedSteps, builtinSteps, composeStep, computeSlotStates, continuationOkOf, correspondingStepId, flowSteps, landingStepName, moveItem, READ_ONLY_STEP_IDS, skillTemplate, templateOf, visibleSteps, type FlowSlot, type SlotState } from "../desktop/renderer/src/lib/actionSteps";

describe("推进任务：合成要发出去的话", () => {
  it("模板里有 {{input}}：替换成指令", () => {
    expect(composeStep({ prompt: "请翻译：\n\n{{input}}" }, " hello ")).toBe("请翻译：\n\nhello");
  });
  it("模板里没有 {{input}}：指令接在后面；没有指令就只发模板", () => {
    expect(composeStep({ prompt: "做复核" }, "重点看边界")).toBe("做复核\n\n重点看边界");
    expect(composeStep({ prompt: "做复核" }, "")).toBe("做复核");
  });
  it("没选下一步：只发指令；都没有就是空（不能推进）", () => {
    expect(composeStep(null, "  直接做  ")).toBe("直接做");
    expect(composeStep(null, " ")).toBe("");
  });
});

describe("动作列表：内置顺序 / 显隐", () => {
  it("默认五个内置步骤都显示", () => {
    expect(builtinSteps({}).map(b => b.id)).toEqual(["analysis", "plan", "build", "review", "dev", "ship", "release"]);
    expect(visibleSteps({}).builtins).toHaveLength(7);
  });
  it("按设置里的顺序排，隐藏的不进推进任务", () => {
    const cfg = { actionPrefs: { order: ["review", "plan"], hidden: ["build"] }, actions: [{ id: "a", name: "A", prompt: "p" }, { id: "b", name: "B", prompt: "q", hidden: true }] };
    expect(builtinSteps(cfg).map(b => b.id)).toEqual(["review", "plan", "analysis", "build", "dev", "ship", "release"]);
    const v = visibleSteps(cfg);
    expect(v.builtins.map(b => b.id)).toEqual(["review", "plan", "analysis", "dev", "ship", "release"]);
    expect(v.custom.map(a => a.id)).toEqual(["a"]);
  });
  it("自定义开了「替换」：对应通用步不再显示；关着或对应「其他」时通用步还在", () => {
    const base = { actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan", replacing: true }] };
    const v = visibleSteps(base);
    expect(v.builtins.map(b => b.id)).not.toContain("plan");
    expect(v.custom.map(a => a.id)).toEqual(["mine"]);
    // 替换关着：通用步照常显示，自定义并列
    expect(visibleSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan" }] }).builtins.map(b => b.id)).toContain("plan");
    // 对应「其他」（replaces 为空）开了替换也不影响任何通用步
    expect(visibleSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replacing: true }] }).builtins).toHaveLength(7);
    // 替换者自己被隐藏时不顶替通用步
    expect(visibleSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan", replacing: true, hidden: true }] }).builtins.map(b => b.id)).toContain("plan");
  });
  it("流程条槽位：老配置里同名的自定义（没写对应关系）合进通用步那一槽，不在末尾另起同名步骤", () => {
    const slots = flowSteps({ actions: [{ id: "mine", name: "方案设计", prompt: "p" }] });
    expect(slots).toHaveLength(7);
    const plan = slots.find(s => s.id === "plan")!;
    expect(plan.ids).toEqual(["plan", "mine"]);
    expect(plan.names).toEqual(["方案设计"]);
    expect(slots.map(s => s.id)).not.toContain("mine");
  });
  it("流程条槽位：对应同一步但没开替换（名字也不同）同样合进那一槽", () => {
    const slots = flowSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan" }] });
    expect(slots).toHaveLength(7);
    const plan = slots.find(s => s.id === "plan")!;
    expect(plan.ids).toEqual(["plan", "mine"]);
    expect(plan.names).toEqual(["方案设计", "我的方案"]);
  });
  it("流程条槽位：开了替换的自定义顶在通用步位置，只算自己的 id", () => {
    const slots = flowSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan", replacing: true }] });
    expect(slots).toHaveLength(7);
    expect(slots[1]).toMatchObject({ id: "mine", name: "我的方案", ids: ["mine"] });
    expect(slots.flatMap(s => s.ids)).not.toContain("plan");
  });
  it("流程条槽位：独立自定义（对应其他、名字不重名）追加到末尾；隐藏的替换者不顶替", () => {
    const slots = flowSteps({ actions: [{ id: "mine", name: "周报生成", prompt: "p" }] });
    expect(slots).toHaveLength(8);
    expect(slots[7]).toMatchObject({ id: "mine", ids: ["mine"] });
    const hiddenRep = flowSteps({ actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan", replacing: true, hidden: true }] });
    expect(hiddenRep.find(s => s.id === "plan")!.ids).toEqual(["plan"]);
    expect(hiddenRep.map(s => s.id)).not.toContain("mine");
  });
  it("流程条槽位：通用步被隐藏时，它对应的自定义成独立槽追加在末尾", () => {
    const slots = flowSteps({ actionPrefs: { hidden: ["plan"] }, actions: [{ id: "mine", name: "我的方案", prompt: "p", replaces: "plan" }] });
    expect(slots.map(s => s.id)).not.toContain("plan");
    expect(slots[slots.length - 1]).toMatchObject({ id: "mine", ids: ["mine"] });
  });
  it("对应关系：写了 replaces 用写的（哪怕名字和另一步同名）；没写的按同名认；都不沾返回 undefined", () => {
    expect(correspondingStepId({ name: "方案设计", replaces: "build" })).toBe("build");
    expect(correspondingStepId({ name: "方案设计" })).toBe("plan");
    expect(correspondingStepId({ name: "周报生成" })).toBeUndefined();
    // 写了对应到别步的同名自定义合进对应那一槽，不合进同名那一槽
    const slots = flowSteps({ actions: [{ id: "mine", name: "方案设计", prompt: "p", replaces: "build" }] });
    expect(slots.find(s => s.id === "plan")!.ids).toEqual(["plan"]);
    expect(slots.find(s => s.id === "build")!.ids).toEqual(["build", "mine"]);
  });
  it("只读步名单认 BUILTIN_STEPS 的 readOnly 标记", () => {
    expect([...READ_ONLY_STEP_IDS].sort()).toEqual(["analysis", "plan", "release", "review"]);
  });
  it("moveItem 换位，越界不动", () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(moveItem([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });
});

describe("自带动作：提示词文件", () => {
  const vars = { taskTitle: "导出报表", taskId: "t1", repoPath: "D:/repo/web", crReportPath: "D:/data/cr-reports/cr-t1-20261224.html", crReportUrl: "file:///D:/data/cr-reports/cr-t1-20261224.html" };
  const steps = builtinSteps({});
  it("每个自带动作都是 共享规范 + 动作文件，并带文件名", () => {
    for (const s of steps) {
      expect(s.file).toMatch(/^action-.+\.md$/);
      expect(s.prompt).toContain("跨动作共享规范");
      expect(s.prompt).toContain("## 本次指令");
    }
  });
  it("发送时占位符都被替换，不留 {{...}}", () => {
    for (const s of steps) {
      const out = composeStep(s, "只看登录页", vars);
      expect(out).not.toMatch(/\{\{/);
      expect(out).toContain("导出报表");
      expect(out).toContain("D:/repo/web");
      expect(out).toContain("只看登录页");
    }
  });
  it("没写指令：用默认一句话，不空着", () => {
    expect(composeStep(steps[0], "", vars)).toContain("没有额外指令");
  });
  it("出方案和复核明确不改代码，改代码不提交", () => {
    const by = (id: string) => steps.find(s => s.id === id)!.prompt;
    expect(by("plan")).toContain("不写代码");
    expect(by("plan")).toContain("不新增、不修改仓库里的文件");
    expect(by("review")).toContain("不改仓库里任何文件");
    expect(by("build")).toContain("不提交、不推送");
  });
  it("联调 / 提测：不强推，不把目标分支合进 feature；联调要确认才推送，提测默认直接做、异常才停", () => {
    const by = (id: string) => steps.find(s => s.id === id)!.prompt;
    for (const id of ["dev", "ship"]) {
      expect(by(id)).toContain("绝不把");
      expect(by(id)).toContain("不强推");
    }
    expect(by("dev")).toContain("没确认");
    expect(by("ship")).toContain("只创建 MR，不合并 MR");
    expect(by("ship")).toContain("默认不提问");
    expect(by("dev")).toContain("branches.integration");
    expect(by("ship")).toContain("branches.test");
    // 联调：合进 master 直推、先建 MR；提测：没有合并权限，只建 MR
    expect(by("dev")).toContain("master");
    expect(by("dev")).toContain("git_mr");
    expect(by("dev")).not.toContain("提 PR");
    expect(by("ship")).toContain("git_mr");
    expect(by("ship")).toContain("没有合并权限");
  });
  it("方案设计：按团队模板分章（一到八），含库表 / 接口 / 灰度 / 配置与分支", () => {
    const p = steps.find(s => s.id === "plan")!.prompt;
    for (const k of ["一. 需求背景 & prd", "二.数据库设计", "三.接口逻辑", "四.变更事项", "五.数据清洗", "六.灰度方案", "七.风险点&解决方案", "八.增加配置& 分支", "7.2", "不新增、不修改仓库里的文件"]) expect(p).toContain(k);
  });
  it("改过的内置提示词：只换动作自己的那份，共享规范不变；和默认一样 / 空的不算改过", () => {
    const cfg = { actionPrefs: { overrides: { plan: { body: "# 我的方案模板\n{{input}}" }, build: { body: "  " } } } };
    const by = (id: string) => builtinSteps(cfg).find(b => b.id === id)!;
    expect(by("plan").edited).toBe(true);
    expect(by("plan").prompt).toContain("跨动作共享规范");
    expect(by("plan").prompt).toContain("# 我的方案模板");
    expect(by("plan").prompt).not.toContain("八.增加配置");
    expect(by("plan").defaultBody).toContain("八.增加配置");
    expect(by("build").edited).toBe(false);
    expect(builtinSteps({ actionPrefs: { overrides: { plan: { body: by("plan").defaultBody } } } }).find(b => b.id === "plan")!.edited).toBe(false);
    expect(visibleSteps(cfg).builtins.find(b => b.id === "plan")!.prompt).toContain("# 我的方案模板");
  });
  it("上线检查：只读，覆盖 xxl-job / MQ / 数据库 / 配置中心 / 机器配置，不泄露密钥", () => {
    const p = steps.find(s => s.id === "release")!.prompt;
    for (const k of ["xxl-job", "MQ", "数据库", "Nacos", "机器", "不改任何文件", "绝不把密码"]) expect(p).toContain(k);
    expect(p).toContain("branches.base");
  });
  it("自定义动作没写指令仍然不带默认句", () => {
    expect(composeStep({ prompt: "做周报：{{input}}" }, "", vars)).toBe("做周报：");
  });
});

describe("自定义动作：绑定技能 + 产出要求", () => {
  const a = { prompt: "", skill: "perf-audit", output: "输出：慢点位置和建议" };
  it("模板里写明技能名、产出要求和指令位置", () => {
    const t = skillTemplate({ skill: "perf-audit", output: "输出：慢点位置和建议" });
    expect(t).toContain("技能「perf-audit」");
    expect(t).toContain("## 产出要求");
    expect(t).toContain("输出：慢点位置和建议");
    expect(t).toContain("{{input}}");
  });
  it("绑了技能的动作统一带「先对照知识库」前置；绑的就是知识库技能时不重复", () => {
    expect(skillTemplate({ skill: "wiki-design-scaffold" })).toContain("knowledge-base-qa");
    expect(skillTemplate({ skill: "wiki-design-scaffold" })).toContain("知识库依据");
    expect(skillTemplate({ skill: "knowledge-base-qa" })).not.toContain("先对照知识库");
    expect(skillTemplate({ skill: "requirement-analyzer" })).not.toContain("先对照知识库");
  });
  it("业务分析 / 方案设计的内置提示词都有「先查知识库」这一步和「知识库依据」", () => {
    for (const id of ["analysis", "plan"]) {
      const p = builtinSteps({}).find(s => s.id === id)!.prompt;
      expect(p).toContain(id === "analysis" ? "先查知识库" : "查知识库（必做）");
      expect(p).toContain("knowledge-base-qa");
      expect(p).toContain("知识库依据");
    }
  });
  it("没写产出要求就不带这一段", () => {
    expect(skillTemplate({ skill: "x" })).not.toContain("产出要求");
  });
  it("绑了技能就不看 prompt；没绑才用 prompt", () => {
    expect(templateOf({ prompt: "旧的", skill: "x" })).toContain("技能「x」");
    expect(templateOf({ prompt: "自己写的" })).toBe("自己写的");
  });
  it("推进时指令替换进去，没写指令用默认句", () => {
    expect(composeStep(a, "只看首页")).toContain("只看首页");
    expect(composeStep(a, "")).toContain("没有额外指令");
    expect(composeStep(a, "x")).not.toMatch(/\{\{/);
  });
});

describe("推进任务：联调 / 提测要有关联仓库才能选（联调分支默认 master、提测分支回退 test）", () => {
  const cfg = { repos: { web: { branches: { integration: "develop" } }, api: { branches: { test: "test" } } } };
  it("关联了仓库就放行，没配联调 / 提测分支也行（回退默认值）", () => {
    expect(blockedSteps(cfg, ["api", "web"])).toEqual({});
    expect(blockedSteps(cfg, ["api"])).toEqual({});
  });
  it("没关联仓库：联调和提测都置灰并说明原因", () => {
    expect(blockedSteps(cfg, []).dev).toContain("关联");
    expect(blockedSteps(cfg, []).ship).toContain("关联");
  });
  it("替换型自定义顶在提测/联调槽位上时同样拦截（按对应关系认）", () => {
    const withRepl = { actions: [{ id: "my-ship", name: "我的提测", prompt: "x", replaces: "ship", replacing: true }, { id: "my-dev", name: "我的联调", prompt: "x", replaces: "dev", replacing: true }] };
    const b = blockedSteps(withRepl, []);
    expect(b["my-ship"]).toContain("关联代码仓库");
    expect(b["my-dev"]).toContain("关联代码仓库");
    expect(blockedSteps(withRepl, ["api"])).toEqual({});
  });
  it("只是对应同一步但没开替换的自定义不另设拦截（合进通用步槽位、按通用 id 拦）", () => {
    const noRepl = { actions: [{ id: "alt-ship", name: "提测备选", prompt: "x", replaces: "ship", replacing: false }] };
    const b = blockedSteps(noRepl, []);
    expect(b.ship).toContain("关联");
    expect(b["alt-ship"]).toBeUndefined();
  });
});

describe("进入任务的默认落点：停在流程当前节点", () => {
  const slots: FlowSlot[] = [
    { id: "analysis", name: "业务分析", ids: ["analysis"], names: ["业务分析"] },
    { id: "plan", name: "方案设计", ids: ["plan"], names: ["方案设计"] },
    { id: "build", name: "进行开发", ids: ["build"], names: ["进行开发"] },
  ];
  const r = (stepId: string, stepName: string, status: string) => ({ stepId, stepName, status });

  it("有正在跑的步 → 落到它", () => {
    expect(landingStepName(slots, [r("analysis", "业务分析", "done"), r("build", "进行开发", "running")])).toBe("进行开发");
  });
  it("最近执行且完成（黄点当前步）→ 落到它", () => {
    expect(landingStepName(slots, [r("analysis", "业务分析", "done"), r("plan", "方案设计", "done")])).toBe("方案设计");
  });
  it("前面小步重跑失败、后面大步已完成 → 落到最远已完成步，不回退到失败步产物", () => {
    expect(
      landingStepName(slots, [
        r("analysis", "业务分析", "done"),
        r("plan", "方案设计", "done"),
        r("build", "进行开发", "done"),
        r("plan", "方案设计", "error"),
      ]),
    ).toBe("进行开发");
  });
  it("尚无完成步（如首步就失败）→ 落回最近执行的失败步", () => {
    expect(landingStepName(slots, [r("plan", "方案设计", "error")])).toBe("方案设计");
  });
  it("一轮没跑过 → 空串（调用方沿用旧默认）", () => {
    expect(landingStepName(slots, [])).toBe("");
    expect(landingStepName(slots, [{}, { status: "done" }])).toBe("");
  });
});

describe("流程条节点状态：单一事实来源 computeSlotStates", () => {
  const slots: FlowSlot[] = [
    { id: "analysis", name: "业务分析", ids: ["analysis"], names: ["业务分析"] },
    { id: "plan", name: "方案设计", ids: ["plan", "mine"], names: ["方案设计", "我的方案"] },
    { id: "build", name: "进行开发", ids: ["build"], names: ["进行开发"] },
  ];
  const r = (stepId: string, stepName: string, status: string) => ({ stepId, stepName, status });
  const byId = (states: SlotState[]) => Object.fromEntries(states.map(s => [s.slot.id, s]));

  it("基础状态：完成绿✓、最近完成为当前步、没跑过灰序号、最新失败为红", () => {
    const m = byId(computeSlotStates(slots, [r("analysis", "业务分析", "done"), r("plan", "方案设计", "done"), r("build", "进行开发", "error")]).states);
    expect(m.analysis.state).toBe("done");
    expect(m.plan.state).toBe("done");
    expect(m.build.state).toBe("failed");
    const m2 = byId(computeSlotStates(slots, [r("analysis", "业务分析", "done"), r("plan", "方案设计", "done")]).states);
    expect(m2.plan.state).toBe("current");
    expect(m2.build.state).toBe("todo");
  });
  it("同槽两个跑法（通用+对应自定义）合算：取更新的一轮，次数相加", () => {
    const m = byId(computeSlotStates(slots, [r("plan", "方案设计", "error"), r("mine", "我的方案", "done")]).states);
    expect(m.plan.state).toBe("current");
    expect(m.plan.count).toBe(2);
    expect(m.plan.stepName).toBe("我的方案");
  });
  it("运行中：黄转圈，且已完成的步不再亮黄（都算 done）", () => {
    const m = byId(computeSlotStates(slots, [r("analysis", "业务分析", "done"), r("build", "进行开发", "running")]).states);
    expect(m.build.state).toBe("running");
    expect(m.analysis.state).toBe("done");
  });
  it("输入框续跑归属：失败步之后无标记完成轮把它救回（节点不再红、次数+1），落点也认这一步", () => {
    const rounds = [r("analysis", "业务分析", "done"), r("plan", "方案设计", "error"), { status: "done" }];
    const m = byId(computeSlotStates(slots, rounds).states);
    expect(m.plan.state).toBe("current");
    expect(m.plan.count).toBe(2);
    expect(landingStepName(slots, rounds)).toBe("方案设计");
  });
  it("续跑归属排除：系统补答类（continuationOk=false）不认领，失败步保持红", () => {
    const m = byId(computeSlotStates(slots, [r("plan", "方案设计", "error"), { status: "done", continuationOk: false }]).states);
    expect(m.plan.state).toBe("failed");
    expect(m.plan.count).toBe(1);
  });
  it("续跑只认领紧跟失败步的无标记轮：前面步成功后闲聊不误认领任何步", () => {
    const m = byId(computeSlotStates(slots, [r("plan", "方案设计", "done"), { status: "done" }]).states);
    expect(m.plan.state).toBe("current");
    expect(m.plan.count).toBe(1);
  });
  it("明确续跑归属：继续类文本认领失败步，普通自由对话不洗绿（根治闲聊救绿）", () => {
    const chatty = continuationOkOf("第三部分按上面说的改一下重新跑", {});
    const explicit = continuationOkOf("继续，再把支付也查一下", {});
    expect(chatty).toBe(false);
    expect(explicit).toBe(true);
    const m1 = byId(computeSlotStates(slots, [r("plan", "方案设计", "error"), { status: "done", continuationOk: chatty }]).states);
    expect(m1.plan.state).toBe("failed");
    expect(m1.plan.count).toBe(1);
    const m2 = byId(computeSlotStates(slots, [r("plan", "方案设计", "error"), { status: "done", continuationOk: explicit }]).states);
    expect(m2.plan.state).toBe("current");
    expect(m2.plan.count).toBe(2);
    // 系统补答 / 群记录 / 只给建议轮即便写着「继续」也不认领
    expect(continuationOkOf("继续", { auto: true })).toBe(false);
    expect(continuationOkOf("继续", { groupTagged: true })).toBe(false);
    expect(continuationOkOf("继续", { pendingStep: { id: "plan", name: "方案设计" } })).toBe(false);
  });
});
