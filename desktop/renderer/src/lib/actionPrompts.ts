// 自带动作的提示词：写成 markdown 文件放在 src/prompts 里，构建时打进应用。
// 结构参照 Flowship：_shared.md（所有动作共用的规范）+ action-<id>.md（每个动作自己的流程和产物骨架）。
import shared from "../prompts/_shared.md?raw";
import alibaba from "../prompts/_alibaba.md?raw";
import services from "../prompts/_services.md?raw";
import analysis from "../prompts/action-analysis.md?raw";
import plan from "../prompts/action-plan.md?raw";
import build from "../prompts/action-build.md?raw";
import review from "../prompts/action-review.md?raw";
import dev from "../prompts/action-dev.md?raw";
import ship from "../prompts/action-ship.md?raw";
import release from "../prompts/action-release.md?raw";

export const SHARED_PROMPT = shared.trim();

/** 每个动作自己的那份（不含共享规范），key 是动作 id */
export const ACTION_FILES: Record<string, { file: string; body: string }> = {
  analysis: { file: "action-analysis.md", body: analysis.trim() },
  plan: { file: "action-plan.md", body: plan.trim() },
  build: { file: "action-build.md", body: build.trim() },
  review: { file: "action-review.md", body: review.trim() },
  dev: { file: "action-dev.md", body: dev.trim() },
  ship: { file: "action-ship.md", body: ship.trim() },
  release: { file: "action-release.md", body: release.trim() },
};

/**
 * 动作附带项的单一来源标记（与 BUILTIN_STEPS 的 readOnly/requiresRepo 同法）：
 * - attachServices：附「服务识别方法」；
 * - attachAlibaba：附完整阿里巴巴 Java 开发手册；
 * - upstream：推进时带上游哪几步的产物（见 upstream.ts；没写 = 自定义动作默认带方案设计，analysis 显式写 [] 表示不带）。
 * 新增内置动作只改这一处，withShared 与 upstreamBlock 都认它，不再各维护一份 id 名单。
 */
export interface ActionAttachMeta {
  attachServices?: boolean;
  attachAlibaba?: boolean;
  upstream?: readonly string[];
}
export const ACTION_ATTACH: Record<string, ActionAttachMeta> = {
  analysis: { attachServices: true, upstream: [] },
  plan: { attachServices: true, attachAlibaba: true, upstream: ["analysis"] },
  build: { attachAlibaba: true, upstream: ["plan"] },
  review: { attachAlibaba: true, upstream: ["plan", "build"] },
  dev: { upstream: ["plan", "build"] },
  // 提测 / 上线检查带 CR 结论：CR 回复只有三行（链接+计数），完整报告在 HTML 文件里，靠 upstream.ts 的提示去读
  ship: { upstream: ["plan", "build", "review"] },
  release: { upstream: ["plan", "build", "review"] },
};

/** 共享规范 + 动作自己的那份（附带项按 ACTION_ATTACH 标记拼） */
export function withShared(body: string, id?: string): string {
  let out = `${SHARED_PROMPT}\n\n---\n\n${body}`;
  const meta = id ? ACTION_ATTACH[id] : undefined;
  if (meta?.attachServices) out += `\n\n---\n\n${SERVICES_PROMPT}`;
  if (meta?.attachAlibaba) out += `\n\n---\n\n${ALIBABA_PROMPT}`;
  return out;
}

export const ALIBABA_PROMPT = alibaba.trim();

/** 服务识别方法：从 PRD 自己判断要改哪些服务（候选仓库、全仓库关键词扫描、调用链、定性） */
export const SERVICES_PROMPT = services.trim();

/** 实际发给 AI 的完整提示词：共享规范 + 动作本身 */
export function builtinPrompt(id: string): string {
  const a = ACTION_FILES[id];
  return a ? withShared(a.body, id) : "";
}

export interface PromptVars {
  taskTitle?: string;
  taskId?: string;
  repoPath?: string;
  /** CR 报告 HTML 的落盘路径（数据目录下，仓库外）；拿不到数据目录时是占位提示 */
  crReportPath?: string;
  /** CR 报告的 file:// 链接（对话里回给用户点开） */
  crReportUrl?: string;
}

/** 替换 {{taskTitle}} {{taskId}} {{repoPath}} {{crReportPath}} {{crReportUrl}}；没给的变量原样留着 */
export function fillVars(text: string, vars: PromptVars = {}): string {
  return text.replace(/\{\{(taskTitle|taskId|repoPath|crReportPath|crReportUrl)\}\}/g, (m, k: keyof PromptVars) => vars[k] ?? m);
}
