/** 任务对话里「每一步的产物」（业务分析、方案设计、进行开发……各取最新一次完成的），整理成给飞书群里 AI 看的参考 */
interface ArtifactTurn {
  role: "user" | "assistant";
  text: string;
  step?: { name: string };
  status?: "running" | "done" | "error" | "aborted";
}

/** 每份产物最多带多少字、总共最多多少字（超了从尾部截，开头的结论 / 范围最重要） */
const PER_STEP = 3500;
const TOTAL = 9000;

/**
 * 群里的人问「这个需求怎么做 / 会影响哪些服务 / 方案是什么」，答案多半就在已经做出来的业务分析和方案设计里。
 * 没有跑过任何步骤（没有产物）返回空串；跑到一半的、失败的、被中断的不算。
 */
export function artifactBlock(turns: ArtifactTurn[], per = PER_STEP, total = TOTAL): string {
  const latest = new Map<string, string>();
  for (let i = 0; i < turns.length - 1; i++) {
    const u = turns[i];
    const a = turns[i + 1];
    if (u.role !== "user" || !u.step?.name || a.role !== "assistant" || a.status !== "done") continue;
    const text = a.text.trim();
    if (!text) continue;
    latest.delete(u.step.name); // 同一步跑了多次：用最新的，并排到后面
    latest.set(u.step.name, text);
  }
  if (!latest.size) return "";
  const parts = [...latest].map(([name, text]) => ({ name, text }));
  const each = Math.max(800, Math.min(per, Math.floor(total / parts.length)));
  const body = parts.map(p => `## ${p.name}\n${p.text.length > each ? p.text.slice(0, each) + "\n…（后面的内容已截断，需要时请说明还要看哪一部分）" : p.text}`).join("\n\n");
  return `【这个任务已经做出来的产物（每一步最新一次，回答时以它们为准；和代码现状不一致的地方要指出来）】\n${body}`;
}
