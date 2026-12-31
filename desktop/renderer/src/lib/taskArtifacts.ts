import { asksQuestion, looksLikeQuestion, splitUserQuestions } from "../../../../src/prompt/answer-questions";

export { asksQuestion, splitUserQuestions };

/** 任务对话里「每一步的产物」（业务分析、方案设计、进行开发……各取最新一次完成的），整理成给飞书群里 AI 看的参考 */
interface ArtifactTurn {
  role: "user" | "assistant";
  text: string;
  step?: { id?: string; name: string };
  status?: "running" | "done" | "error" | "aborted";
}

/** 某一步已完成的最新产物（含 step id，便于群消息绑 revise / 限预算） */
export interface ProductArtifact {
  id: string;
  name: string;
  text: string;
}

/** 步骤名常见简称 → 用来从群消息里认「改的是哪一份产物」 */
const STEP_ALIASES: Record<string, string[]> = {
  业务分析: ["业务分析", "需求分析"],
  方案设计: ["方案设计", "技术方案", "技术设计"],
  进行开发: ["进行开发", "改动记录", "开发记录"],
  代码CR: ["代码CR", "代码审查", "CR"],
  联调: ["联调"],
  提测: ["提测"],
  上线检查: ["上线检查", "上线清单"],
};

/** 每份产物最多带多少字、总共最多多少字（超了从尾部截，开头的结论 / 范围最重要） */
const PER_STEP = 3500;
const TOTAL = 9000;

/** 左侧产物展示用的一轮：最新一轮还在跑 / 失败 / 没正文时，继续显示同一步上一次成功的，避免整栏变空白 */
export function productDisplayRound<T extends { user: { step?: { name: string } }; ai?: { status?: string; text?: string } }>(cur: T | undefined, rounds: T[]): T | undefined {
  if (!cur?.user.step) return cur;
  if (cur.ai?.status === "done" && cur.ai.text?.trim()) return cur;
  const prev = [...rounds].reverse().find(r => r.user.step?.name === cur.user.step!.name && r.ai?.status === "done" && !!r.ai.text?.trim());
  return prev ?? cur;
}

/**
 * 用户要先看建议、确认之后再改产物 / 写文档。
 * 这一轮只回答，不绑产物、不同步左侧。
 */
export function waitsForApproval(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return false;
  // 明说别写：别/不要/先别/暂不 + 写类词 +（进/了）? +（文档/产物/左侧…）? + 句末或标点（避开「别写错了」）
  if (/(?:先别|先不要|别|不要|暂不|先不)(?:写|写入|落|同步|更新|改)(?:进|到|入|了)?(?:文档|产物|左侧|文件|方案|分析|步骤)?(?=$|[。！!，,；;、])/.test(t)) return true;
  // 明说直接写就不再等确认（「先别写」已在上面先判）
  if (/(?:直接|马上|立刻)(?:写进|写入|写到|落进|同步|更新产物|改产物|写|改)/.test(t)) return false;
  if (/(?:通过|确认|同意|批准|拍板)(?:之)?后(?:再|才)(?:写|改|更新|同步|落|覆盖)/.test(t)) return true;
  if (/等我(?:确认|通过|同意|看完|看一下|拍板|点头|决定)/.test(t)) return true;
  if (/(?:我)?(?:看完|看一下|看了)(?:之后|完了|了)?再(?:写|改|定|落|说)/.test(t)) return true;
  if (/(?:先|请先).{0,16}(?:建议|看法|处理意见).{0,24}(?:通过|确认|同意|批准|再写|再改)/.test(t)) return true;
  if (/(?:给个建议|给建议|出个建议|给个处理).{0,40}(?:通过|确认|同意|批准).{0,16}(?:写|改|更新)/.test(t)) return true;
  // 只说了先给建议/先说说怎么处理、没说确认后写，进入等确认口径
  if (/(?:先|请先)(?:给|出|列|写)?(?:个|一份)?(?:建议|处理意见|看法|想法)/.test(t)) return true;
  if (/(?:先说说|先讲讲|先聊聊).{0,20}(?:怎么处理|处理意见|处理办法|处理|想法|看法)/.test(t)) return true;
  return false;
}

/** 用户已经拍板，可以把上一轮建议写进当前产物。 */
export function isApprovalToApply(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || waitsForApproval(t)) return false;
  // 以问号结尾是在问能不能做，不算已拍板
  if (/[？?]\s*$/.test(t)) return false;
  if (/^(?:通过|确认|同意|就这样|按这个来|按你的建议|按推荐的?|就按这个|可以|可以的|行|行吧|好|好的|好吧|没问题|OK|ok)(?:[，,。！!\s]*(?:就|按|照|写|改|落|同步|更新|写入|写进|这么办|这样办|这么改|这样改|这个来)[^。！!]{0,12})?[。！!]?$/i.test(t)) return true;
  if (/^(?:改吧|就改|确认修改|按这个改|可以改)[。！!]?$/.test(t)) return true;
  if (/(?:通过|确认|同意|可以|没问题|行|就这么|就这样)[，,。\s].{0,24}(?:写入|写进|写到|落进|落到|同步(?:到|进|过去)?(?:左侧|产物)|更新产物|改产物|写进去|写吧|改吧|落吧)/.test(t)) return true;
  if (/按(?:这个|你的建议|推荐|刚才的?(?:建议|处理)).{0,16}(?:写|改|更新|落进|写入|落|同步)/.test(t)) return true;
  if (/照(?:这个|上面说的|你的建议).{0,16}(?:写|改|更新|落|同步)/.test(t)) return true;
  return false;
}

/** 同一句既改产物又提问：先回答，确认前不改左侧。 */
export function questionHoldExtra(stepName?: string): string {
  const where = stepName?.trim() ? `左边「${stepName.trim()}」产物` : "左侧产物";
  return [
    "【先回答】用户这句话里有提问。先像对话一样把问题答清楚，不要只改产物、不回答。一句话里有多个问题时，先自行拆开分析，每个都要回答；这一轮不受简短回复限制。",
    `如果同一句还要求改产物：先把问题答清楚并说明准备怎么改，然后用提问工具带选项确认（照这个改 / 先不改），不要只在回复末尾写一句「你确认我就改」；这一轮不要输出完整产物，不要改${where}。`,
  ].join("");
}

/**
 * 回复若先回答问题、再写产物：拆开。
 * 左侧和下一轮改稿只用产物正文；对话里显示前面的回答。
 */
export function splitReplyProduct(text: string): { answer: string; product: string } {
  const t = text.trim();
  if (!t) return { answer: "", product: "" };
  // 产物以一级标题开头（输出约定）。逐问的回答若用标题分段，多半是问句标题，跳过它们找产物标题；
  // 回答长短不限（多问逐条答很容易超过千字）。
  const heads: Array<{ index: number; level: number; title: string }> = [];
  for (const m of t.matchAll(/^#{1,3}\s+(.+)$/gm)) {
    const level = /^#{1,3}/.exec(m[0])?.[0].length ?? 1;
    heads.push({ index: m.index, level, title: m[1].trim() });
  }
  const usable = heads.filter(h => h.index > 0 && !looksLikeQuestion(h.title));
  const chosen = usable.find(h => h.level === 1) ?? usable.find(h => looksLikeQuestion(t.slice(0, h.index)));
  if (chosen) {
    const answer = t.slice(0, chosen.index).trim();
    const product = t.slice(chosen.index).trim();
    if (answer && product) return { answer, product };
  }
  return { answer: "", product: t };
}

/** 产物正文：去掉回复开头那段问答，避免问答写进左侧。 */
export function productBody(text: string | undefined): string {
  return splitReplyProduct(text ?? "").product;
}

/**
 * 对话里该显示的回答段：回复开头先答后产物的，先答部分。
 * 纯产物正文（标题开头、前面没有回答段）不往对话区贴全文——不管哪家供给方，产物只进左侧，
 * 对话只留过程与已同步提示；有提问时生成那一轮就按 answerFirstExtra 先答后产物，不再事后补问一轮。
 */
/** 回复是不是纯产物正文：以非问句标题开头、前面没有回答段（不管哪家供给方，对话区都不整段贴它） */
export function isPureProductReply(reply: string): boolean {
  const body = (reply ?? "").trim();
  const firstHeading = /^#{1,3}\s+(.+)$/m.exec(body);
  return !!firstHeading && firstHeading.index === 0 && !looksLikeQuestion(firstHeading[1]!);
}

export function chatAnswer(userText: string, reply: string): string {
  const split = splitReplyProduct(reply);
  if (split.answer) return split.answer;
  if (!asksQuestion(userText)) return "";
  const body = reply.trim();
  if (!body) return "";
  if (isPureProductReply(body)) return "";
  if (body.length <= 4000) return body;
  return `${body.slice(0, 4000).trim()}\n…（全文在左侧产物里）`;
}

/** 先确认再写入：这一轮只给建议并提问，不改左侧产物。建议在回复正文里给，不要先弹提问卡（卡片会赶在建议送达前出现） */
export function approvalWaitExtra(stepName?: string): string {
  const where = stepName?.trim() ? `左边「${stepName.trim()}」产物` : "左侧产物";
  return [
    "【先确认再写入】用户要你先给出建议，等他确认或通过之后再写入文档、改产物。",
    "这一轮：查清依据后，像跟人商量一样把建议说清楚——依据是什么、可选做法有哪些、你推荐哪一个以及为什么（这一轮不受简短回复限制），末尾用一句话请用户确认。不要调用提问工具（卡片会赶在建议送达前弹出）。",
    `不要输出完整产物，不要改${where}，也不要写进文档。用户确认后的下一轮再改。`,
  ].join("");
}

/**
 * 联调 / 提测这类步骤的关键结果（MR 链接、部署环境）要在对话框里固定露出来：
 * 从最终回复里挑带链接/环境的关键行（表格行摊平成一行文本），最终回复没复述时再从工具结果文本里捞 MR 链接。
 * 其余步骤返回空（产物全文只进左侧，对话只留过程与已同步提示）。
 */
export function stepKeyInfo(step: { id?: string; name: string } | undefined, reply: string, eventsText = ""): string[] {
  const name = step?.name?.trim() ?? "";
  const id = step?.id?.trim() ?? "";
  if (!/联调|提测/.test(name) && id !== "dev" && id !== "ship") return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    let line = raw.replace(/^\s*(?:[-*+>]\s*)+/, "").replace(/^\s*#{1,6}\s*/, "").trim();
    if (!line) return;
    if (line.startsWith("|")) line = line.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
    if (line.length > 220) line = line.slice(0, 220) + "…";
    if (seen.has(line)) return;
    seen.add(line);
    out.push(line);
  };
  const keyLine = (l: string) => /merge_requests|合并请求|部署|访问地址|环境地址|测试环境|预发环境|生产环境/i.test(l) || /\bMR\b/.test(l);
  for (const l of (reply ?? "").split(/\n/)) {
    if (out.length >= 3) break;
    if (keyLine(l)) push(l);
  }
  if (eventsText) {
    for (const m of eventsText.matchAll(/https?:\/\/[^\s"'\)\]]*?merge_requests\/\d+[^\s"'\)\]]*/g)) {
      if (out.length >= 3) break;
      push(`MR：[MR 链接](${m[0]})`);
    }
  }
  return out;
}

/** 步骤轮里带了提问：先在正文开头逐条回答，再输出完整产物正文（回答用编号列表，不要用 # 标题分段） */
export function answerFirstExtra(): string {
  return "【必须回答】用户这句话里如果有提问、或引用/点名的文档（评审文档、PRD、需求文档）里有待回答的问题或修改意见，先在回复开头直接回答，不要只改产物、不回答问题。文档里有几条问题/意见就逐条答几条，每条写清现状、是否已改、为什么。一句话里有多个问题时，先自行拆开，每个都要回答。回答像跟人说话一样自然：只有一个问题时就一段话说清，不用硬套编号；多个问题时逐个编号回答。不要用 # 标题分段（会和产物正文混在一起）；回答单独成段，然后空一行，再从一级标题「# 」开始输出完整产物。左侧只收标题之后的产物正文。";
}

/**
 * 右侧这句话是不是在改当前产物（才绑 step、同步左侧）。
 * 闲聊、纯提问、明确说不动产物、要求先确认再写入 → false；
 * 已经拍板、带改/补/删等动手口令，或点名步骤并要改 → true。
 */
export function isProductRevision(text: string, stepName?: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (/不(?:用|要|必|用再)?(?:改|动|更新|同步)?(?:左侧)?产物|只是问问|随便问问|别改产物|不要同步|无关闲聊/.test(t)) return false;
  // 「补充说明 / 解释一下」是提问，不是改稿
  if (/补充说明|补充解释|解释一下|说明一下|什么意思|怎么理解|为什么这样/.test(t)) return false;
  if (waitsForApproval(t)) return false;
  // 带提问的句子先回答：同一句里就算写了「修改成」或「通过，写入」，也等确认后再改产物
  if (asksQuestion(t)) return false;
  if (isApprovalToApply(t)) return true;
  return hasProductEditIntent(t, stepName);
}

/**
 * 只问不改：有提问、没有明确动手口令（改成多少 / 把…补上 / 直接写入 / 重新跑一遍）。
 * 点步骤时在弹框补充里只问这一句（如「这个字段目前这样加是最优方案了吧？」）就只回答、不重跑整步重写产物；
 * 真要改或重跑的句子自带动手词，不会被判成纯提问。
 */
export function isPlainQuestion(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || waitsForApproval(t) || isApprovalToApply(t) || !asksQuestion(t)) return false;
  // 否定式改法（「不要把65天改成62天，对吗？」）是发问/反对，不是动手口令，按纯提问算
  if (NEGATED_EDIT.test(t)) return true;
  if (/(?:重新跑|再跑|重跑|重试|重新执行|再执行|跑一遍|执行一遍)/.test(t)) return false;
  if (/(?:直接|马上|立刻)(?:去|给|帮|把)?.{0,12}(?:改|补|更新|写入|写进|同步|删|覆盖|重写|调整|加上)/.test(t)) return false;
  // 动词表须与 hasProductEditIntent 的「把…」式一致（含改短/改长/重写/补充）：少一个词，
  // 「把第三节改短一点，可以吗？」就会被误判纯提问、走只回答不重跑
  if (/把.{0,40}(?:改成|改为|换成|改写|改短|改长|修改成|删掉|删除|去掉|移除|补上|补全|补充(?!说明|解释)|加上|增加|新增|写入|写进|更新|调整|重写|完善|润色|扩写|精简)/.test(t)) return false;
  if (/^(?:请|麻烦|帮我)?\s*(?:改|补上|补全|更新|调整|重写|完善|润色|补充(?!说明|解释)|加上|删掉|去掉|删除|修改)/.test(t)) return false;
  if (/(?:改成|改为|换成|修改成|更新成|调整为|调整成)\s*\S+/.test(t)) return false;
  return true;
}

/**
 * 否定作用域的动手词不算改稿口令：「不要把65天改成62天 / 别把第三节改短 / 不用把接口清单补上」
 * 说的是别做这件事，若只按动手词匹配会判反（往用户明说不要的方向改产物）。
 * 只认「否定词直接管着具体改法动词」的形态；「别把字段改错了」这类管的是「错」不在此列，不误拦。
 */
const NEGATED_EDIT = /(?:不要|别|不用|无需|不必|先别|先不要|切勿)(?:请)?\s*(?:把|将).{0,24}?(?:改成|改为|换成|改写|修改成|改短|改长|删掉|删除|删了|去掉|移除|补上|补全|加上|增加|新增|更新|调整|重写|覆盖)|(?:不要|别|不用|无需|不必|先别|先不要|切勿)(?:改成|改为|换成|修改|改写|删除|删掉|删了|去掉|移除|补上|补全|加上|新增|更新|调整|重写)/;

/** 这句话里有没有明确的动手改稿词（不看问句/拍板/先行确认）：判断「带问句的那半句是不是也要改产物」用（否定作用域的改法词除外） */
export function hasProductEditIntent(text: string, stepName?: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || NEGATED_EDIT.test(t)) return false;
  const edit = /改|补上|补全|更新|删|加上|增加|新增|调整|重写|完善|润色|扩写|精简|同步|覆盖|替换|插入|合并|写进|写到/;
  if (/改(?:一下)?(?:左侧)?产物|更新产物|同步(?:到)?左侧|覆盖(?:左侧)?产物/.test(t)) return true;

  const name = stepName?.trim();
  if (name && t.includes(name) && edit.test(t)) return true;

  // 「把第三节改短 / 接口清单补上 / 方案里加上…」这类动手改稿
  if (/(?:把|将).{0,40}(?:改成|改为|换成|改写|改短|改长|重写|补充|补上|补全|加上|增加|新增|删掉|删除|去掉|移除|调整|完善|润色|扩写|精简)/.test(t)) return true;
  if (/^(?:请|麻烦|帮我)?(?:改|补上|补全|更新|调整|重写|完善|润色|补充(?!说明|解释)|加上|删掉|去掉|删除)/.test(t)) return true;
  if (/(?:方案|分析|产物|文档|章节|一节|部分|清单|列表)(?:里|中|内)?.{0,20}(?:加|补|改|删|更新|写)/.test(t)) return true;
  if (/(?:加|补|改|删|更新|写).{0,20}(?:方案|分析|产物|文档|章节|清单|列表)/.test(t)) return true;
  return false;
}

/**
 * 右侧自由追问绑到某步产物时，附带给 AI 的附加说明（不进对话记录）：
 * 带上左侧当前正文，并要求最后仍交一份完整产物以便覆盖左边。
 */
export function productRevisionExtra(stepName: string, prevText: string | undefined): string {
  const parts: string[] = [];
  const prev = prevText?.trim();
  if (prev) {
    const body = prev.length > 20000 ? `${prev.slice(0, 20000)}\n…（已截断）` : prev;
    parts.push(
      [
        `【这一步已有的产物】「${stepName}」当前左侧显示的是下面这份。请按用户新的指令在它基础上修改；`,
        "最后仍然输出一份完整的最新产物（会同步覆盖左边「产物」栏，不会另存一份）。",
        "【速度】已有结论不要重新查；禁止大范围搜代码 / 反复读同一批文件。最多再补查少数几个确缺的点，然后立刻写完整产物。",
        "---",
        body,
        "---",
      ].join("\n"),
    );
  }
  parts.push(`【产物要求】这一轮的最后一条回复会同步到左边「${stepName}」产物栏。必须输出完整正文，不要只回复「已改好」或几条要点。`);
  parts.push(answerFirstExtra());
  return parts.join("\n\n");
}

/** 从对话里取出每一步最新一次完成的产物（顺序：先完成的在前） */
export function latestProductsFromTurns(turns: ArtifactTurn[]): ProductArtifact[] {
  const latest = new Map<string, ProductArtifact>();
  for (let i = 0; i < turns.length - 1; i++) {
    const u = turns[i];
    const a = turns[i + 1];
    if (u.role !== "user" || !u.step?.name || a.role !== "assistant" || a.status !== "done") continue;
    const text = productBody(a.text);
    if (!text) continue;
    const id = u.step.id?.trim() || u.step.name;
    latest.delete(u.step.name); // 同一步跑了多次：用最新的，并排到后面
    latest.set(u.step.name, { id, name: u.step.name, text });
  }
  return [...latest.values()];
}

/**
 * 这句话要不要绑某一步产物来改（群消息 / 任务页共用）。
 * 点名步骤名或简称 + 动手口令 → 返回该步；只说「改产物」→ 取最近一份。
 */
/** 这句话点名了哪一份产物（不看动手口令/问句）：记下「建议是关于哪一步」给下一轮确认用 */
export function resolveMentionedProduct(text: string, products: ProductArtifact[]): ProductArtifact | undefined {
  if (!products.length) return undefined;
  const t = text.replace(/\s+/g, " ");
  // 完整步骤名优先（后出现的同名取最新，products 里已是每步最新）
  for (let i = products.length - 1; i >= 0; i--) {
    const p = products[i];
    if (t.includes(p.name)) return p;
  }
  // 简称：方案 → 方案设计
  for (let i = products.length - 1; i >= 0; i--) {
    const p = products[i];
    const keys = STEP_ALIASES[p.name] ?? [p.name];
    if (keys.some(k => k !== p.name && t.includes(k))) return p;
  }
  // 「方案…改动」但没写全称：只有一份带「方案」的产物就绑它
  if (/方案/.test(t)) {
    const hit = products.filter(p => /方案/.test(p.name));
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return hit[hit.length - 1];
  }
  if (/分析/.test(t)) {
    const hit = products.filter(p => /分析/.test(p.name));
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return hit[hit.length - 1];
  }
  // 「更新产物 / 改产物」没点名：绑最近一份完成的
  if (/产物/.test(t)) return products[products.length - 1];
  return undefined;
}

/**
 * 群消息里点名执行联调 / 提测：命中就按对应步骤模板在任务对话里跑（模板保证建 MR、产物含 MR 汇总，
 * 回复发回群里就带 MR 链接），不命中走普通对话轮。
 * 「部署到开发环境」= 联调（合联调分支触发 dev 部署）；「部署到测试环境 / 提测」= 合测试分支。
 * 两类都命中时按提测算（更靠后的动作）；只说「部署」不带环境的不猜。
 */
export function groupStepIntent(text: string): "dev" | "ship" | undefined {
  const t = text.replace(/\s+/g, " ");
  if (/提测|部署到测试|测试环境|上测试|发测试/.test(t)) return "ship";
  if (/联调|部署到开发|开发环境|上开发|dev ?环境/i.test(t)) return "dev";
  return undefined;
}

/**
 * 任务页对话框里直接打「提测 / 联调」的明确指令：和群消息同一处理——按对应步骤模板跑（应用内确认提交、合流分支复用、MR 规范），
 * 不然自由对话里 Agent 临场拼提交和 MR，不符合规范会直接失败（实测对话框说「提测」就是这么翻车的）。
 * 比群消息那条严：整句基本就是命令本身才算数，问句（「提测为什么失败？」）绝不劫持成执行。
 */
export function chatStepIntent(text: string): "dev" | "ship" | undefined {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || asksQuestion(t) || isPlainQuestion(t)) return undefined;
  if (/^(请|麻烦|直接|开始|现在|做完直接|提交|发起)?\s*(提测|部署到测试环境|部署到测试|上测试|发测试)\s*(吧|一下|了)?[。.!！]*$/.test(t) || /(提交提测|发起提测|开始提测|直接提测|做完直接提测|现在提测)/.test(t)) return "ship";
  if (/^(请|麻烦|直接|开始|现在|做完直接)?\s*(联调|部署到开发环境|上开发)\s*(吧|一下|了)?[。.!！]*$/.test(t) || /(开始联调|直接联调|做完直接联调|现在联调)/.test(t)) return "dev";
  return undefined;
}

export function resolveProductRevision(text: string, products: ProductArtifact[]): ProductArtifact | undefined {
  if (!products.length || !isProductRevision(text)) return undefined;
  const t = text.replace(/\s+/g, " ");
  // 完整步骤名优先（后出现的同名取最新，products 里已是每步最新）
  for (let i = products.length - 1; i >= 0; i--) {
    const p = products[i];
    if (t.includes(p.name) && isProductRevision(text, p.name)) return p;
  }
  // 简称：方案 → 方案设计
  for (let i = products.length - 1; i >= 0; i--) {
    const p = products[i];
    const keys = STEP_ALIASES[p.name] ?? [p.name];
    if (keys.some(k => k !== p.name && t.includes(k)) && isProductRevision(text, p.name)) return p;
  }
  const mentioned = resolveMentionedProduct(text, products);
  if (mentioned) return mentioned;
  // 「通过 / 按你的建议写入」没点名步骤：写进最近一份完成的产物（有上一轮待确认记录时调用方先按记录绑，不走这里）
  if (isApprovalToApply(text)) return products[products.length - 1];
  return undefined;
}

/**
 * 群里的人问「这个需求怎么做 / 会影响哪些服务 / 方案是什么」，答案多半就在已经做出来的业务分析和方案设计里。
 * 没有跑过任何步骤（没有产物）返回空串；跑到一半的、失败的、被中断的不算。
 */
export function artifactBlock(turns: ArtifactTurn[], per = PER_STEP, total = TOTAL): string {
  const parts = latestProductsFromTurns(turns);
  if (!parts.length) return "";
  const each = Math.max(800, Math.min(per, Math.floor(total / parts.length)));
  const body = parts.map(p => `## ${p.name}\n${p.text.length > each ? p.text.slice(0, each) + "\n…（后面的内容已截断，需要时请说明还要看哪一部分）" : p.text}`).join("\n\n");
  return `【这个任务已经做出来的产物（每一步最新一次，回答时以它们为准；和代码现状不一致的地方要指出来）】\n${body}`;
}
