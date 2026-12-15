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
 * 右侧这句话是不是在改当前产物（才绑 step、同步左侧）。
 * 闲聊、纯提问、明确说不动产物 → false；带改/补/删等动手口令，或点名步骤并要改 → true。
 */
export function isProductRevision(text: string, stepName?: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (/不(?:用|要|必|用再)?(?:改|动|更新|同步)?(?:左侧)?产物|只是问问|随便问问|别改产物|不要同步|无关闲聊/.test(t)) return false;
  // 「补充说明 / 解释一下」是提问，不是改稿
  if (/补充说明|补充解释|解释一下|说明一下|什么意思|怎么理解|为什么这样/.test(t)) return false;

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
  return parts.join("\n\n");
}

/** 从对话里取出每一步最新一次完成的产物（顺序：先完成的在前） */
export function latestProductsFromTurns(turns: ArtifactTurn[]): ProductArtifact[] {
  const latest = new Map<string, ProductArtifact>();
  for (let i = 0; i < turns.length - 1; i++) {
    const u = turns[i];
    const a = turns[i + 1];
    if (u.role !== "user" || !u.step?.name || a.role !== "assistant" || a.status !== "done") continue;
    const text = a.text.trim();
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
