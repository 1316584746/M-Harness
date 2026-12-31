import { describe, expect, it } from "vitest";
import { approvalWaitExtra, asksQuestion, artifactBlock, chatAnswer, chatStepIntent, groupStepIntent, hasProductEditIntent, isApprovalToApply, isPlainQuestion, isProductRevision, isPureProductReply, latestProductsFromTurns, productBody, productDisplayRound, productRevisionExtra, questionHoldExtra, resolveMentionedProduct, resolveProductRevision, stepKeyInfo, waitsForApproval } from "../desktop/renderer/src/lib/taskArtifacts";
import { groupSystem, type TaskGroupBinding } from "../src/channels/group-task";
import { GROUP_ANSWER_GUIDE, unboundGroupRules } from "../src/prompt/group";

const bind: TaskGroupBinding = { groupId: "oc_g", taskId: "t1", title: "订单退款优化", briefing: "【任务】订单退款优化\n关联仓库：\n- ms-order：D:/repo/ms-order", repos: ["ms-order"] };

describe("群里点名联调 / 提测：认成对应步骤", () => {
  it("部署到开发环境 / 联调 → dev；提测 / 部署到测试环境 → ship", () => {
    expect(groupStepIntent("修改了提交，部署到开发环境")).toBe("dev");
    expect(groupStepIntent("执行联调操作")).toBe("dev");
    expect(groupStepIntent("部署到测试环境")).toBe("ship");
    expect(groupStepIntent("执行提测操作")).toBe("ship");
    expect(groupStepIntent("能不能提测一下")).toBe("ship");
  });
  it("两类都沾边按提测（更靠后的动作）；光说部署不猜", () => {
    expect(groupStepIntent("先联调再提测，一起做了")).toBe("ship");
    expect(groupStepIntent("部署一下")).toBeUndefined();
    expect(groupStepIntent("这个接口逻辑讲一下")).toBeUndefined();
  });
  it("对话框里明确指令才绑步骤：整句就是命令、或明说提交/发起/直接提测", () => {
    expect(chatStepIntent("提测")).toBe("ship");
    expect(chatStepIntent("提交提测")).toBe("ship");
    expect(chatStepIntent("发起提测吧")).toBe("ship");
    expect(chatStepIntent("做完直接提测")).toBe("ship");
    expect(chatStepIntent("部署到测试环境")).toBe("ship");
    expect(chatStepIntent("联调")).toBe("dev");
    expect(chatStepIntent("开始联调")).toBe("dev");
  });
  it("对话框里的问句和讨论不劫持成执行：问为什么失败、聊提测流程都走普通对话", () => {
    expect(chatStepIntent("提测为什么失败？")).toBeUndefined();
    expect(chatStepIntent("能不能提测一下")).toBeUndefined();
    expect(chatStepIntent("我觉得提测前应该先跑测试")).toBeUndefined();
    expect(chatStepIntent("这个接口逻辑讲一下")).toBeUndefined();
  });
});

describe("群里回答：对照绑定的需求", () => {
  it("绑定了需求的群：系统提示里有需求说明、回答要求（对照需求 / 查证 / 结论 + 依据 / 自检）", () => {
    const s = groupSystem(bind, true);
    expect(s).toContain("订单退款优化");
    expect(s).toContain(GROUP_ANSWER_GUIDE);
    for (const k of ["对照需求", "仓库/路径:行号", "先用一两句话给结论", "自检", "群聊上下文"]) expect(s).toContain(k);
    expect(s).toContain("查询类操作全部放开");
    expect(s).toContain("不能改文件");
  });

  it("没绑定需求的群：明说没有需求可对照、不能编；访客查询放开、写操作禁", () => {
    const g = unboundGroupRules(true);
    expect(g).toContain("没有绑定需求任务");
    expect(g).toContain("我没法确认");
    expect(g).toContain("查询全部放开");
    expect(unboundGroupRules(false)).not.toContain("查询全部放开");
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

  it("先给建议、确认后再写入 → 这一轮不改产物；拍板后再同步", () => {
    const askFirst = "5.1数据清洗额度时账，这里面成交的数据可能存在查不到订单的情况，比如从其他系统迁移过来的数据，可能找不到订单有这种的数据。这种怎么处理，你通过走读代码给个建议，通过后再写入文档";
    expect(waitsForApproval(askFirst)).toBe(true);
    expect(isProductRevision(askFirst, "方案设计")).toBe(false);
    expect(isProductRevision("这种怎么处理，先给建议，确认后再写入文档", "方案设计")).toBe(false);
    expect(isApprovalToApply("通过")).toBe(true);
    expect(isProductRevision("通过", "方案设计")).toBe(true);
    expect(isProductRevision("通过，写入文档", "方案设计")).toBe(true);
    expect(isProductRevision("按你的建议写入方案", "方案设计")).toBe(true);
    expect(approvalWaitExtra("方案设计")).toContain("不要改左边「方案设计」产物");
    expect(approvalWaitExtra("方案设计")).toContain("确认或通过之后再写入");
  });

  it("「别写文档」类说法这轮不改产物；带问句的拍板也不立刻写", () => {
    expect(waitsForApproval("先给建议，别写文档")).toBe(true);
    expect(isProductRevision("先给建议，别写文档", "方案设计")).toBe(false);
    expect(waitsForApproval("先别写进文档")).toBe(true);
    expect(isProductRevision("先给建议，先别写进文档", "方案设计")).toBe(false);
    expect(waitsForApproval("你先说说怎么处理，我看了再定")).toBe(true);
    expect(isProductRevision("通过，写入文档。dryRun是啥？", "方案设计")).toBe(false);
    expect(isApprovalToApply("可以写进去吗？")).toBe(false);
    expect(approvalWaitExtra("方案设计")).toContain("不要调用提问工具");
  });

  it("否定作用域的改法词不算改稿：明说不要把某处改掉时绝不往反方向改产物", () => {
    expect(isProductRevision("不要把65天改成62天", "方案设计")).toBe(false);
    expect(isProductRevision("别把第三节改短", "方案设计")).toBe(false);
    expect(isProductRevision("不用把接口清单补上", "方案设计")).toBe(false);
    expect(isProductRevision("千万别把方案里的支付流程删了", "方案设计")).toBe(false);
    expect(hasProductEditIntent("不要把65天改成62天", "方案设计")).toBe(false);
    expect(isPlainQuestion("不要把65天改成62天，对吗？")).toBe(true);
    // 正向口令对照组照常认；「别把字段改错了」管的是「错」、不在否定守卫内
    expect(isProductRevision("把65天改成62天", "方案设计")).toBe(true);
    expect(hasProductEditIntent("别把字段改错了", "方案设计")).toBe(false);
  });

  it("联调/提测的关键结果留对话：MR 链接和部署环境从回复或工具结果里捞出来", () => {
    const reply = "# 联调\n| 仓 | MR |\n| wk-crm | [MR](https://gitlab.wukongedu.net/x/-/merge_requests/123) |\n部署环境：测试环境 https://test.example.com 已更新。\n其余正文略。";
    const got = stepKeyInfo({ id: "dev", name: "联调" }, reply);
    expect(got.some(l => l.includes("merge_requests/123"))).toBe(true);
    expect(got.some(l => l.includes("测试环境"))).toBe(true);
    expect(got.length).toBeLessThanOrEqual(3);
    // MR 只在工具结果里、最终回复没复述时也能捞到
    const fromEvents = stepKeyInfo({ id: "ship", name: "提测" }, "提测完成，见产物。", '{"output":"created MR https://gitlab.wukongedu.net/y/-/merge_requests/9 ok"}');
    expect(fromEvents.some(l => l.includes("merge_requests/9"))).toBe(true);
    // 非联调/提测步骤、没有关键行时返回空
    expect(stepKeyInfo({ id: "plan", name: "方案设计" }, reply)).toEqual([]);
    expect(stepKeyInfo({ id: "dev", name: "联调" }, "# 联调\n没有链接的一段说明。")).toEqual([]);
    expect(stepKeyInfo(undefined, reply)).toEqual([]);
  });

  it("口语拍板也能认成改产物", () => {
    expect(isApprovalToApply("可以，写进去吧")).toBe(true);
    expect(isApprovalToApply("行，就这么改")).toBe(true);
    expect(isApprovalToApply("没问题，同步吧")).toBe(true);
    expect(isApprovalToApply("OK，按这个落")).toBe(true);
    expect(isProductRevision("可以，写进去吧", "方案设计")).toBe(true);
  });

  it("无问号问句也拦下改稿：点名了哪份产物能单独认出来", () => {
    const products = latestProductsFromTurns([
      { role: "user", text: "分析", step: { id: "analysis", name: "业务分析" } },
      { role: "assistant", text: "# 分析\n…", status: "done" },
      { role: "user", text: "方案", step: { id: "plan", name: "方案设计" } },
      { role: "assistant", text: "# 方案\n对接点待定", status: "done" },
    ]);
    const mixed = "方案里65天怎么改成62天，要不要先灰度";
    expect(asksQuestion(mixed)).toBe(true);
    expect(isProductRevision(mixed, "方案设计")).toBe(false);
    expect(resolveMentionedProduct(mixed, products)?.name).toBe("方案设计");
    expect(resolveProductRevision(mixed, products)).toBeUndefined();
  });

  it("长回答、标题分段回答也能拆出产物，长回复不再被截到 600 字", () => {
    const mixed = "那个方案里的65天修改成62天 dryRun是啥？";
    const longAnswer = "dryRun是只演练不落库的开关。" + "补充依据说明。".repeat(120);
    const reply = `${longAnswer}\n\n# 方案\n有效期 62 天`;
    expect(productBody(reply)).toBe("# 方案\n有效期 62 天");
    expect(chatAnswer(mixed, reply)).toContain("补充依据说明");
    const headed = "## dryRun是啥？\n只演练不落库。\n\n## 65天为什么是62？\n因为合同期是62天。\n\n# 方案\n有效期 62 天";
    expect(productBody(headed)).toBe("# 方案\n有效期 62 天");
    expect(chatAnswer(mixed, headed)).toContain("只演练不落库");
    const plain = "回答开始。" + "细节说明。".repeat(400);
    const shown = chatAnswer(mixed, plain);
    expect(shown.length).toBeGreaterThan(2000);
    expect(shown).toContain("细节说明");
    // 纯产物正文（标题开头、无回答段）：对话区不贴全文，不管哪家供给方；逐问标题分段的回答照常显示
    expect(isPureProductReply("# 方案设计\n拓科倒计时历史数据刷数……")).toBe(true);
    expect(isPureProductReply("## dryRun是啥？\n只演练。")).toBe(false);
    expect(chatAnswer(mixed, "# 方案设计\n" + "正文。".repeat(300))).toBe("");
  });

  it("同一句既改方案又提问 → 先回答，不立刻改产物；回答从产物正文里拆出来", () => {
    const mixed = "那个方案里的65天修改成62天 2.dryRun是啥？";
    expect(asksQuestion(mixed)).toBe(true);
    expect(isProductRevision(mixed, "方案设计")).toBe(false);
    expect(isProductRevision("为什么改成62天？", "方案设计")).toBe(false);
    expect(isApprovalToApply("改吧")).toBe(true);
    expect(isProductRevision("改吧", "方案设计")).toBe(true);
    expect(questionHoldExtra("方案设计")).toContain("先像对话一样把问题答清楚");
    expect(questionHoldExtra("方案设计")).toContain("每个都要回答");
    expect(questionHoldExtra("方案设计")).toContain("用提问工具带选项确认");
    const reply = "dryRun 是只演练、不落库的开关。\n\n# 方案\n有效期 62 天";
    expect(chatAnswer(mixed, reply)).toContain("dryRun 是只演练");
    expect(productBody(reply)).toBe("# 方案\n有效期 62 天");
    const products = latestProductsFromTurns([
      { role: "user", text: mixed, step: { id: "plan", name: "方案设计" } },
      { role: "assistant", text: reply, status: "done" },
    ]);
    expect(products[0]?.text).toBe("# 方案\n有效期 62 天");
  });

  it("只是问一句、没有改稿/重跑口令 → 纯提问，不直接重写产物", () => {
    expect(isPlainQuestion("这个字段目前这样加是最优方案了吧？")).toBe(true);
    expect(isProductRevision("这个字段目前这样加是最优方案了吧？", "方案设计")).toBe(false);
    expect(isPlainQuestion("这个需求影响哪些服务？")).toBe(true);
    expect(isPlainQuestion("把接口清单补上，对吗？")).toBe(false);
    expect(isPlainQuestion("65天改成62天合理吗？")).toBe(false);
    expect(isPlainQuestion("重新跑一遍，为什么上次失败？")).toBe(false);
    expect(isPlainQuestion("通过，写入文档")).toBe(false);
    expect(isPlainQuestion("按新方案重新输出一遍")).toBe(false);
    expect(isPlainQuestion("")).toBe(false);
  });

  it("isPlainQuestion 的「把…」动词表与 hasProductEditIntent 对齐：改短/改长/重写/补充问句不是纯提问", () => {
    // 探针复现：这四个词原来不在 isPlainQuestion 的表里，带问句时被误判纯提问（弹窗补充指令会只回答不重跑）
    expect(isPlainQuestion("把第三节改短一点，可以吗？")).toBe(false);
    expect(isPlainQuestion("把第三节改长一点，对吗？")).toBe(false);
    expect(isPlainQuestion("把第三节重写一遍，可以吗？")).toBe(false);
    expect(isPlainQuestion("把第三节补充一下，对吗？")).toBe(false);
    expect(hasProductEditIntent("把第三节改短一点，可以吗？", "方案设计")).toBe(true);
    // 否定守卫先判、对照组不变：明说别这样改的问句仍是纯提问；没「把」的可行性问句仍是纯提问
    expect(isPlainQuestion("不要把第三节改短，对吗？")).toBe(true);
    expect(isPlainQuestion("第三节能改短一点吗？")).toBe(true);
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
    expect(resolveProductRevision("这种怎么处理，给个建议，通过后再写入文档", products)).toBeUndefined();
    expect(resolveProductRevision("通过", products)?.name).toBe("方案设计");
  });
});

describe("右侧追问同步左侧产物", () => {
  it("有已有正文：附带当前产物 + 要求输出完整正文覆盖左边", () => {
    const e = productRevisionExtra("方案设计", "## 方案\n改退款接口");
    expect(e).toContain("「方案设计」");
    expect(e).toContain("## 方案\n改退款接口");
    expect(e).toContain("同步覆盖左边「产物」栏");
    expect(e).toContain("必须输出完整正文");
    expect(e).toContain("先在回复开头直接回答");
    expect(e).toContain("评审文档");
    expect(e).toContain("每条写清现状、是否已改、为什么");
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
