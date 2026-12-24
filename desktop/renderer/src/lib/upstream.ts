/**
 * 推进动作的「上游产物」：后面的步骤直接拿到前面步骤的完整产物，不用重新翻仓库。
 * 外部 Agent 拿到的「此前对话」只有最近几条、每条截断，产物会被截掉大半，所以这里单独、完整地带上（有上限）。
 */
import { textFileLink } from "./fileLink";

const UPSTREAM: Record<string, string[]> = {
  plan: ["analysis"],
  build: ["plan"],
  review: ["plan", "build"],
  dev: ["plan", "build"],
  // 提测 / 上线检查带 CR 结论：CR 回复只有三行（链接+计数），完整报告在 HTML 文件里，靠下面的提示去读
  ship: ["plan", "build", "review"],
  release: ["plan", "build", "review"],
};
/** 自定义动作没有固定上游：默认带最新的方案设计 */
const DEFAULT_UP = ["plan"];

export interface UpstreamRound {
  user: { step?: { id: string; name: string } };
  ai?: { status?: string; text?: string };
}

/** 单份产物和总量的上限（字符） */
export const UPSTREAM_CAP = 12_000;
export const UPSTREAM_TOTAL = 24_000;

export function upstreamBlock(rounds: UpstreamRound[], stepId: string, stepName: string): string | undefined {
  const want = UPSTREAM[stepId] ?? (stepId === "analysis" ? [] : DEFAULT_UP);
  const parts: string[] = [];
  let total = 0;
  for (const id of want) {
    const r = [...rounds].reverse().find(x => x.user.step?.id === id && x.user.step.name !== stepName && x.ai?.status === "done" && x.ai.text);
    if (!r) continue;
    let text = r.ai!.text!;
    const left = UPSTREAM_TOTAL - total;
    if (left <= 500) break;
    const cap = Math.min(UPSTREAM_CAP, left);
    if (text.length > cap) text = text.slice(0, cap) + "\n…（已截断，需要后面的内容就自己查）";
    // 交付物在本地 HTML 文件里（CR 报告）：摘要里带链接，细节别凭摘要编，去读文件
    const link = textFileLink(r.ai!.text!);
    if (link) text += `\n（完整报告在这个本地 HTML 文件里，需要逐条细节时直接读它：${link}）`;
    total += text.length;
    parts.push(`### 上游产物：${r.user.step!.name}\n${text}`);
  }
  if (!parts.length) return undefined;
  return ["【上游产物】前面步骤已经产出的结果（完整内容，已经查过的结论直接用，不要重新查一遍）：", "---", parts.join("\n\n---\n\n"), "---"].join("\n");
}
