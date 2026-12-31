import { parseContinue } from "../../../../src/prompt/continue";
import { ACTION_ATTACH, ACTION_FILES, builtinPrompt, fillVars, withShared, type PromptVars } from "./actionPrompts";
export interface ActionItem {
  id: string;
  name: string;
  prompt: string;
  description?: string;
  /** 在推进任务 / 输入框「/」菜单里隐藏 */
  hidden?: boolean;
  /** 绑定的技能名：绑了就用「技能 + 产出要求」生成提示词，不再用 prompt */
  skill?: string;
  /** 产出要求（选填）：这一步最后要交什么 */
  output?: string;
  /** 推进输入框里的提示（选填）：告诉使用者该填什么 */
  placeholder?: string;
  /** 对应哪一步通用（内置）步骤的 id（如 plan）；不填 = 其他（独立自定义） */
  replaces?: string;
  /** 替换开关：true 时通用的那一步被顶掉、只用这个自定义的（位置也顶在通用步那儿） */
  replacing?: boolean;
}

export interface BuiltinStep {
  id: string;
  slug: string;
  name: string;
  description: string;
  prompt: string;
  /** 提示词来自哪个文件 */
  file?: string;
  /** 只读步：直接用原仓读、不提前铺隔离工作区（名单见 READ_ONLY_STEP_IDS） */
  readOnly?: boolean;
  /** 没有关联仓库不能跑（见 blockedSteps） */
  requiresRepo?: boolean;
  /** 附带「服务识别方法」（值来自 ACTION_ATTACH 标记，见 actionPrompts.ts） */
  attachServices?: boolean;
  /** 附完整阿里巴巴 Java 开发手册（值来自 ACTION_ATTACH 标记） */
  attachAlibaba?: boolean;
  /** 推进时带上游哪几步的产物（值来自 ACTION_ATTACH 标记，见 upstream.ts） */
  upstream?: readonly string[];
}

/** 通用的几步：软件自带（可以隐藏、调顺序，不能删）。提示词来自 src/prompts/*.md */
export const BUILTIN_STEPS: BuiltinStep[] = [
  { id: "analysis", ...ACTION_ATTACH.analysis, slug: "analysis", name: "业务分析", description: "读飞书需求 / PRD 对照代码仓库，做业务分析（不改代码）", prompt: builtinPrompt("analysis"), file: "action-analysis.md", readOnly: true },
  { id: "plan", ...ACTION_ATTACH.plan, slug: "plan", name: "方案设计", description: "读需求扫仓库，按团队模板出技术方案：整体流程、自动识别涉及的服务、业务边界、库表、接口和核心方法流程图（高亮改动）、变更、灰度、风险、配置（不改代码）", prompt: builtinPrompt("plan"), file: "action-plan.md", readOnly: true },
  { id: "build", ...ACTION_ATTACH.build, slug: "build", name: "进行开发", description: "按方案或指令改代码并自检", prompt: builtinPrompt("build"), file: "action-build.md" },
  { id: "review", ...ACTION_ATTACH.review, slug: "review", name: "代码CR", description: "换个视角对账、找问题（不改代码）", prompt: builtinPrompt("review"), file: "action-review.md", readOnly: true },
  { id: "dev", ...ACTION_ATTACH.dev, slug: "dev", name: "联调", description: "有未提交改动先提交（提交前问你确认）→ 把开发分支合到 master 并推送，返回代码 MR", prompt: builtinPrompt("dev"), file: "action-dev.md", requiresRepo: true },
  { id: "ship", ...ACTION_ATTACH.ship, slug: "ship", name: "提测", description: "有未提交改动先提交（提交前问你确认）→ 推分支并准备提测 MR（目标是测试分支）", prompt: builtinPrompt("ship"), file: "action-ship.md", requiresRepo: true },
  { id: "release", ...ACTION_ATTACH.release, slug: "release", name: "上线检查", description: "列出本次改动涉及服务要新增的配置：xxl-job、MQ、数据库字段、Nacos / 机器配置文件等（不改代码）", prompt: builtinPrompt("release"), file: "action-release.md", readOnly: true },
];

/** 只读步 id 集：认 BUILTIN_STEPS 的 readOnly 标记（任务页懒建工作区用），新增只读步只改标记一处 */
export const READ_ONLY_STEP_IDS: ReadonlySet<string> = new Set(BUILTIN_STEPS.filter(b => b.readOnly).map(b => b.id));

/** 没写指令时，自带动作里的 {{input}} 用这句代替 */
export const EMPTY_INPUT = "（没有额外指令，按上面的流程做。）";
export interface ActionPrefs {
  /** 自带步骤的顺序（id 列表，没列到的排在后面） */
  order?: string[];
  /** 隐藏的自带步骤 id */
  hidden?: string[];
  /** 自带步骤被用户改过的提示词（只存动作自己的那份，共享规范仍然用软件自带的）：id → 内容 */
  overrides?: Record<string, { body: string }>;
}

type Cfg = Record<string, any> | null | undefined;

/** 自带步骤：按设置里的顺序排好，标出有没有被隐藏、提示词有没有被用户改过（改过的用改后的，共享规范不变） */
export function builtinSteps(cfg: Cfg): Array<BuiltinStep & { hidden: boolean; edited: boolean; body: string; defaultBody: string }> {
  const prefs = (cfg?.actionPrefs ?? {}) as ActionPrefs;
  const order = prefs.order ?? [];
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + BUILTIN_STEPS.findIndex(b => b.id === id) : i;
  };
  return [...BUILTIN_STEPS].sort((a, b) => rank(a.id) - rank(b.id)).map(b => {
    const defaultBody = ACTION_FILES[b.id]?.body ?? "";
    const mine = prefs.overrides?.[b.id]?.body;
    const edited = typeof mine === "string" && mine.trim().length > 0 && mine.trim() !== defaultBody;
    const body = edited ? mine!.trim() : defaultBody;
    return { ...b, prompt: edited ? withShared(body, b.id) : b.prompt, hidden: (prefs.hidden ?? []).includes(b.id), edited, body, defaultBody };
  });
}

/** 自定义动作（设置 → ACTIONS 里配的），保持设置里的顺序 */
export function customActions(cfg: Cfg): ActionItem[] {
  return ((cfg?.actions ?? []) as ActionItem[]).filter(a => a && a.id && a.name);
}

/** 推进任务 / 「/」菜单里能看到的：没被隐藏的；自定义开了「替换」时，对应的通用步被顶掉（只用自定义的那个） */
export function visibleSteps(cfg: Cfg): { builtins: BuiltinStep[]; custom: ActionItem[] } {
  const custom = customActions(cfg).filter(a => !a.hidden);
  const replaced = new Set(custom.filter(a => a.replaces && a.replacing).map(a => a.replaces!));
  return { builtins: builtinSteps(cfg).filter(b => !b.hidden && !replaced.has(b.id)), custom };
}

/** 这个自定义对应流程里的哪一步通用 Action：写了 replaces 用写的；老配置没写该字段时按名字与通用步同名认（和产物按名字合并、流程条合槽同一口径） */
export function correspondingStepId(a: { name: string; replaces?: string }): string | undefined {
  return a.replaces ?? BUILTIN_STEPS.find(b => b.name === a.name)?.id;
}

export interface FlowSlot {
  /** 槽位主 id：点未开始的槽打开推进弹窗时预选它（替换者顶位时是自定义的，否则是通用步的） */
  id: string;
  name: string;
  /** 归到这一步的全部动作 id（通用步 + 对应它的自定义），流程条状态/次数按它们合算 */
  ids: string[];
  /** 归到这一步的全部名字（去重）：产物按步骤名分，同名或同一对应步的不同跑法都算这一步 */
  names: string[];
}

/**
 * 任务页流程条的槽位（一步一槽）：按通用步先后排。
 * - 开了「替换」的自定义顶在被替换通用步的槽位上，只算自己的状态（通用步已从推进入口去掉）；
 * - 没开替换但对应同一步的自定义（replaces 指向它，或老配置里没写 replaces、但名字和通用步同名）
 *   合进那一步的槽位，不在末尾另起一个同名步骤——和产物按名字合并是同一套口径；
 * - 真独立的自定义（对应「其他」、且名字不与任何通用步重名）追加在末尾。
 */
export function flowSteps(cfg: Cfg): FlowSlot[] {
  const { builtins: visibleBuiltins, custom } = visibleSteps(cfg);
  const out: FlowSlot[] = [];
  const slotted = new Set<string>();
  for (const b of builtinSteps(cfg)) {
    if (b.hidden) continue;
    const rep = custom.find(c => c.replaces === b.id && c.replacing);
    if (rep) {
      out.push({ id: rep.id, name: rep.name, ids: [rep.id], names: [rep.name] });
      slotted.add(rep.id);
      continue;
    }
    if (!visibleBuiltins.some(x => x.id === b.id)) continue; // 被替换但替换者已隐藏之类：通用步已去掉，这里也不占位
    const related = custom.filter(c => correspondingStepId(c) === b.id);
    const ids = [b.id, ...related.map(c => c.id)];
    ids.forEach(id => slotted.add(id));
    out.push({ id: b.id, name: b.name, ids, names: [...new Set([b.name, ...related.map(c => c.name)])] });
  }
  for (const c of custom) if (!slotted.has(c.id)) out.push({ id: c.id, name: c.name, ids: [c.id], names: [c.name] });
  return out;
}

/**
 * 无标记轮的续跑归属资格（单一口径）：只有「明确续跑」文本（继续 / 接着做 / go on…，口径同发送时的 parseContinue）
 * 且不是系统补答、不是群记录、不是只给建议（pendingStep）轮，才认领给最近失败步。
 * 普通自由对话（哪怕花式续写）不认领——失败节点保持红，直到用户明确续跑（发送时绑步）或点该步重跑，
 * 杜绝无关闲聊把失败节点「救」绿。带步轮在发送时已绑定，不走这条。
 */
export function continuationOkOf(text: string, flags: { auto?: boolean; pendingStep?: unknown; groupTagged?: boolean }): boolean {
  return !flags.auto && !flags.pendingStep && !flags.groupTagged && parseContinue(text) !== undefined;
}

/** 流程条/落点共用的归一化轮次：带步轮有 stepId；无标记轮靠 continuationOk（见 continuationOkOf）判定能否归属为失败步的续跑 */
export interface SlotRoundLike {
  stepId?: string;
  stepName?: string;
  /** 该轮 AI 状态：done / running / error / aborted 等 */
  status?: string;
  /** 无标记轮的续跑归属资格：明确续跑文本且非系统补答/群记录/只给建议轮（continuationOkOf 判定） */
  continuationOk?: boolean;
}

/** 旧名别名：落点计算的入参类型，兼容已有引用 */
export type LandingRoundLike = SlotRoundLike;

export interface SlotState {
  slot: FlowSlot;
  state: "done" | "current" | "running" | "todo" | "failed";
  /** 这一步有效轮次数（带步轮 + 被归属的输入框续跑轮） */
  count: number;
  /** 槽里最新带步轮的步骤名（点开定位/落点用）；无带步轮为 undefined */
  stepName?: string;
  /** 槽里最新带步轮的轮次下标；无则 -1 */
  latestIdx: number;
}

/**
 * 进入任务时的默认落点步名（左侧产物停靠处），按流程现状而不是最后一轮算：
 * 正在跑的步 → 黄点当前步（最近执行且已完成）→ 流程最远已完成的那一步（后面小步重跑失败也不回退到失败步的产物上）→
 * 最近执行的步（尚无任何完成步、如首步就失败时落回它本身）。都没有则返回空串（沿用旧默认：最新一轮带步的运行）。
 */
/**
 * 流程条节点状态的单一事实来源：带步轮按槽位取最新一轮；一步失败后、下一轮带步运行之前出现的无标记轮次
 * 里只有明确续跑（continuationOkOf 为真、状态 done/running）归属到这一步合算——它跑完/跑起来，这步节点就不再是红的；
 * 普通自由对话不归属，失败节点保持红（防闲聊洗绿）。
 * 任务页流程条与默认落点（landingStepName）共用这份计算，不许再各算一份（曾出现流程条亮绿、落点却停在旧步的不一致）。
 */
export function computeSlotStates(slots: FlowSlot[], rounds: SlotRoundLike[]): { states: SlotState[]; runningId?: string; lastExecutedId?: string } {
  const latestById = new Map<string, SlotRoundLike>();
  const countById = new Map<string, number>();
  const lastIdxById = new Map<string, number>();
  const attrBySlot = new Map<number, { idx: number; count: number; status?: string }>();
  let attrSlot = -1;
  let attrFailed = false;
  let runningId: string | undefined;
  let lastExecutedId: string | undefined;
  rounds.forEach((r, i) => {
    const sid = r.stepId;
    if (sid) {
      latestById.set(sid, r);
      countById.set(sid, (countById.get(sid) ?? 0) + 1);
      lastIdxById.set(sid, i);
      lastExecutedId = sid;
      if (r.status === "running") runningId = sid;
      attrSlot = slots.findIndex(s => s.ids.includes(sid));
      attrFailed = r.status === "error" || r.status === "aborted";
      return;
    }
    if (attrSlot < 0 || !attrFailed) return;
    if (r.status !== "done" && r.status !== "running") return;
    if (r.continuationOk === false) return;
    const prev = attrBySlot.get(attrSlot);
    attrBySlot.set(attrSlot, { idx: i, count: (prev?.count ?? 0) + 1, status: r.status });
    lastExecutedId = slots[attrSlot]!.id;
    if (r.status === "running") runningId = slots[attrSlot]!.id;
  });
  const states = slots.map((d, slotIdx) => {
    let latest: SlotRoundLike | undefined;
    let latestIdx = -1;
    let count = 0;
    for (const id of d.ids) {
      count += countById.get(id) ?? 0;
      const idx = lastIdxById.get(id);
      if (idx !== undefined && idx > latestIdx) {
        latestIdx = idx;
        latest = latestById.get(id);
      }
    }
    // 输入框续跑的轮比带步的最新轮更晚且成功/运行中：节点按它算（失败不再一直红）
    const attr = attrBySlot.get(slotIdx);
    if (attr) count += attr.count;
    const effStatus = attr && attr.idx > latestIdx ? attr.status : latest?.status;
    const state: SlotState["state"] = !latest ? "todo" : effStatus === "running" ? "running" : effStatus === "done" ? (runningId || !d.ids.includes(lastExecutedId ?? "") ? "done" : "current") : "failed";
    return { slot: d, state, count, stepName: latest?.stepName, latestIdx };
  });
  return { states, runningId, lastExecutedId };
}

export function landingStepName(slots: FlowSlot[], rounds: SlotRoundLike[]): string {
  const { states, runningId, lastExecutedId } = computeSlotStates(slots, rounds);
  const pick = (st: SlotState | undefined) => st?.stepName ?? st?.slot.name ?? "";
  if (runningId) {
    const hit = states.find(s => s.slot.ids.includes(runningId));
    if (hit) return pick(hit);
  }
  const cur = states.find(s => s.state === "current");
  if (cur) return pick(cur);
  for (let i = states.length - 1; i >= 0; i--) if (states[i].state === "done") return pick(states[i]);
  if (lastExecutedId) {
    const hit = states.find(s => s.slot.ids.includes(lastExecutedId));
    if (hit) return pick(hit);
  }
  return "";
}

/** 数组里把第 i 项和相邻项换位置（越界不动） */
export function moveItem<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (i < 0 || j < 0 || i >= list.length || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** 知识库技能本身；绑的就是它们时不用再加知识库前置 */
const KB_SKILLS = ["knowledge-base-qa", "requirement-analyzer"];

/** 绑了技能的动作统一加的前置：这件事碰到业务 / 模块 / 跨工程关系时，先对照工程知识库再动手 */
const KB_PRELUDE = "## 先对照知识库\n\n动手前，如果这件事涉及业务规则、术语、模块归属或跨工程关系：先用技能「knowledge-base-qa」对照工程知识库（找不到该技能、知识库读不到或没有相关内容，就如实说明，不要编造），再按上面技能的说明执行；知识库和代码、需求冲突时以代码和需求为准，并把冲突点说出来。最后一条回复里用一行写明「知识库依据」用了哪些内容（不要改动技能规定的文档模板结构）。纯技术、和业务无关的事可以跳过这一步。";

/** 绑了技能的动作：按「技能 + 产出要求」生成提示词模板（{{input}} 留给你填的指令） */
export function skillTemplate(a: { skill: string; output?: string }): string {
  const out = a.output?.trim();
  return [`请使用技能「${a.skill}」完成这件事：先读取该技能的完整说明，再严格按说明执行。`, KB_SKILLS.includes(a.skill) ? "" : KB_PRELUDE, out ? `## 产出要求\n\n${out}` : "", "## 本次指令\n\n{{input}}"].filter(Boolean).join("\n\n");
}

/** 动作的提示词模板：绑了技能的用生成的，否则用自己写的 prompt */
export function templateOf(a: { prompt: string; skill?: string; output?: string }): string {
  return a.skill?.trim() ? skillTemplate({ skill: a.skill.trim(), output: a.output }) : a.prompt;
}

/** 把动作的提示词模板和你写的指令合成一条要发出去的话；vars 替换 {{taskTitle}} 等占位符 */
export function composeStep(a: { prompt: string; file?: string; skill?: string; output?: string } | null, input: string, vars: PromptVars = {}): string {
  const text = input.trim();
  if (!a) return text;
  const p = fillVars(templateOf(a).trim(), vars);
  if (!p) return text;
  if (p.includes("{{input}}")) return p.split("{{input}}").join(text || (a.file || a.skill ? EMPTY_INPUT : "")).trim();
  return text ? `${p}\n\n${text}` : p;
}

/** 「进行开发」开始前，软件已经替 AI 把开发分支建好了；把每个仓库的结果写成一段话，跟在指令后面发给 AI */
export function branchNote(rs: Array<{ name: string; ok: boolean; branch?: string; base?: string; created?: boolean; reused?: boolean; skipped?: string; error?: string }>): string {
  if (!rs.length) return "";
  const lines = rs.map(r => {
    if (!r.ok) return `- 仓库 ${r.name}：新建开发分支失败（${r.error ?? "未知原因"}）。先把原因告诉用户，不要在基线分支上直接改代码。`;
    if (!r.branch) return `- 仓库 ${r.name}：${r.skipped ?? "没有处理"}`;
    const how = r.created ? `已基于基线分支 ${r.base ?? ""} 的最新代码新建并切到 ${r.branch}` : `当前就在这个需求的开发分支 ${r.branch} 上，直接继续`;
    return `- 仓库 ${r.name}：${how}${r.skipped ? `（${r.skipped}）` : ""}`;
  });
  return `## 开发分支（软件已处理好，不用再新建、不用再问用户）\n\n${lines.join("\n")}\n\n在这个分支上开发，不要切回基线分支改代码。`;
}

/**
 * 现在做不了的步骤：id → 原因。联调要把开发分支合进仓库的 master（或配置的联调分支）、提测要推送并建 MR，没关联仓库都没法做。
 * 开了「替换」的自定义顶在 dev/ship 槽位上时槽 id 是自定义的，按对应关系（replaces）同样拦截，别让它绕过没仓拦截直接去跑。
 */
export function blockedSteps(cfg: Cfg, repoNames: string[]): Record<string, string> {
  if (repoNames.length) return {};
  // 要仓库的步认 BUILTIN_STEPS 的 requiresRepo 标记（新增此类步只改标记一处）
  const out: Record<string, string> = {};
  for (const b of BUILTIN_STEPS) if (b.requiresRepo) out[b.id] = `还没有关联代码仓库，${b.name}不知道往哪个仓库送`;
  for (const c of customActions(cfg)) {
    if (!c.hidden && c.replacing && c.replaces && out[c.replaces]) out[c.id] = out[c.replaces];
  }
  return out;
}
