/**
 * 分支命名模板（参照 Flowship）：纯函数，不依赖 node / git，渲染端设置页也能直接用。
 *
 * 默认 `feature/{storyId}-{taskTitle}`：
 * - {storyId}   需求工作项 id（同一需求多仓同名；没有就空）
 * - {taskTitle} 任务名
 * - {username}  git user.name
 * - {date:yyyyMMdd} 日期（yyyy yy MM dd HH mm ss 都能用）
 * 逐段清洗、校验合法性；不合法就兜底 `feature/<storyId|task>-<yyyyMMdd-HHmmss>`。
 */

// 允许中文等字母（需求名称常是中文），仍然不允许空格和 git 不接受的符号
const BRANCH_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_./@+-]*$/u;
export const validBranchName = (n: string) => BRANCH_NAME.test(n) && !n.includes("..") && !n.endsWith("/") && !n.endsWith(".lock");

/** 需求名称 → 能放进分支名的一段：空白和 git 不接受 / 难看的符号换成 -，不超过 max 个字 */
export function branchSlug(title: string, max = 40): string {
  const s = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\s~^:?*[\]\\@{}<>|"'`!#$%&()=;,/+【】（）：，、；！？“”‘’《》「」]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return Array.from(s).slice(0, max).join("").replace(/[-.]+$/, "");
}

/** 默认的分支命名模板（参照 Flowship） */
export const DEFAULT_BRANCH_TEMPLATE = "feature/{storyId}-{taskTitle}";
const TEMPLATE_VARS = new Set(["storyId", "taskTitle", "username"]);
const DATE_TOKENS = ["yyyy", "yy", "MM", "dd", "HH", "mm", "ss"];

/** 模板里每段只留字母数字中文和 . _ -（跟 Flowship 一样） */
const tplPart = (s: string) =>
  s
    .trim()
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .replace(/\.lock$/i, "-lock");

function dateTokens(fmt: string, now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return fmt
    .split("yyyy").join(String(now.getFullYear()))
    .split("yy").join(p(now.getFullYear() % 100))
    .split("MM").join(p(now.getMonth() + 1))
    .split("dd").join(p(now.getDate()))
    .split("HH").join(p(now.getHours()))
    .split("mm").join(p(now.getMinutes()))
    .split("ss").join(p(now.getSeconds()));
}

/** 模板里写了认不得的占位符 / 日期格式里还有没认得的字母 → 返回它们（设置页保存时提示） */
export function branchTemplateIssues(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{[^}]*\}/g)) {
    const raw = m[0];
    const inner = raw.slice(1, -1);
    if (TEMPLATE_VARS.has(inner)) continue;
    if (inner.startsWith("date:")) {
      let rest = inner.slice(5);
      for (const t of DATE_TOKENS) rest = rest.split(t).join("");
      if (!/[a-zA-Z]/.test(rest)) continue;
    }
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

export interface BranchNameVars {
  /** 需求工作项 id（存在就以它开头，同一需求多仓同名） */
  storyId?: string;
  taskTitle?: string;
  /** git user.name（{username} 用） */
  username?: string;
  now?: Date;
}

/** 按模板生成开发分支名（参照 Flowship）：逐段清洗、校验；不合法就兜底 feature/<storyId|task>-<时间> */
export function branchNameFromTemplate(template: string | undefined, v: BranchNameVars): string {
  const tpl = (template ?? "").trim() || DEFAULT_BRANCH_TEMPLATE;
  const now = v.now ?? new Date();
  const storyId = branchSlug(v.storyId ?? "", 40).replace(/^-+|-+$/g, "");
  const name = tpl
    .replace(/\{date:([^}]*)\}/g, (_m, f: string) => tplPart(dateTokens(f, now)))
    .replace(/\{(username|storyId|taskTitle)\}/g, (_m, k: string) => tplPart(k === "username" ? (v.username ?? "") : k === "storyId" ? storyId : (v.taskTitle ?? "")))
    .replace(/\/{2,}/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map(tplPart)
    .filter(Boolean)
    .join("/");
  const ok = validBranchName(name) && name.split("/").every(seg => seg && !seg.startsWith(".") && !seg.endsWith(".") && !seg.endsWith(".lock"));
  if (ok) return name;
  return `feature/${storyId || "task"}-${dateTokens("yyyyMMdd-HHmmss", now)}`;
}

/** 打算复用的「同任务旧分支」匹配：把模板里会变的部分（storyId 不确定 / 日期 / 用户名）当通配 */
export function branchNamePattern(template: string | undefined, v: BranchNameVars): RegExp {
  const tpl = (template ?? "").trim() || DEFAULT_BRANCH_TEMPLATE;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let out = "";
  let i = 0;
  for (const m of tpl.matchAll(/\{[^}]*\}/g)) {
    out += esc(tpl.slice(i, m.index));
    const inner = m[0].slice(1, -1);
    if (inner === "storyId") out += esc(branchSlug(v.storyId ?? "", 40)) || "[^-/]+";
    else if (inner === "taskTitle") out += esc(branchSlug(v.taskTitle ?? "", 40)) || ".+";
    else if (inner === "username") out += ".+";
    else out += "[^/]+";
    i = (m.index ?? 0) + m[0].length;
  }
  out += esc(tpl.slice(i));
  try {
    return new RegExp(`^${out}$`);
  } catch {
    return /^$/;
  }
}
