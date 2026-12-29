/** 任务在某个仓库里的独立工作区（git worktree）：目录 + 所在分支 */
export interface TaskWorktree {
  path: string;
  branch?: string;
}

/** 任务各仓库的独立工作区目录（仓库名 → 目录），只含还关联着的仓库 */
export function taskDirs(t: { repos: string[]; worktrees?: Record<string, TaskWorktree> }): Record<string, string> {
  return Object.fromEntries(t.repos.filter(n => t.worktrees?.[n]?.path).map(n => [n, t.worktrees![n].path]));
}

/**
 * 给 AI 的「隔离工作区」说明：这些目录是系统为这个任务专门检出的 git worktree，不是用户在 IDEA 里打开的那个仓库目录。
 * worktree 和原仓库共用同一份分支，AI 在里面乱动基线分支会连原仓库一起改掉，所以要把规矩讲清楚。
 */
export function isolationNote(items: Array<{ name: string; path: string; branch?: string }>): string {
  if (!items.length) return "";
  return [
    "⚠️ 任务隔离工作区（git worktree）：下面这些目录是系统为本任务专门检出的，不是用户在 IDEA 里打开的原仓库目录，改动互不影响：",
    ...items.map(i => `  - ${i.name}：${i.path}${i.branch ? `（任务分支 ${i.branch}）` : ""}`),
    "  - 改代码、跑 git、读文件一律用上面这些 path；git_repos 返回的 path 也是这里。不要用设置里登记的 IDEA 原路径（例如 E:\\IDEA\\…），那是另一份目录；",
    "  - 上面列出的每个隔离工作区都已绑成可写根（不只会话主目录的那一个仓）：要改哪个仓就用哪个仓的 path——文件工具给该仓工作区的绝对路径，git 工具给仓库名。不要因为自己当前在别的仓目录里就说这个仓只能只读、改不了或要另开一个任务；同一个任务关联的仓库都在本任务里改完；若你自带的文件编辑工具只认会话主目录、拒绝往其它工作区写，就用终端命令按上面的绝对路径写（或用软件挂的文件工具），不要改 IDEA 原路径、也不要说改不了；",
    "  - 排查问题、搜代码、核对结论时别只看当前目录这一个仓：对上面列的每个工作区用绝对路径各查一遍（终端 rg 就给各仓工作区路径），主仓没找到不等于没有——逐仓核对完再下结论，结论里注明证据出自哪个仓；",
    "  - 任务分支已经检出好：不要自己 checkout / switch 到别的分支，也不要 cd 到原仓库目录去改代码；",
    "  - git 的 status / diff / add / commit / push 在这里照常用；但它和原仓库共用同一份分支，所以绝不能在这里创建、重置、移动本地基线分支（git checkout -B / git branch -f / git reset 到基线分支）——会连原仓库的同名分支一起改掉；要基线的内容用 origin/<基线分支>；",
    "  - 已被原仓库或别的任务检出的分支无法直接 checkout；要基于某个分支 / 提交工作，用 git checkout -b <新分支名> <起点>；",
    "  - 依赖目录（node_modules、target 等被忽略的文件）不在这里，需要时自己安装。",
  ].join("\n");
}

/** 悟空产研需求管理空间的 project-key（其它空间的类型名 / 字段 key 可能不同，不能写死过去） */
export const WUKONG_SPACE_KEY = "67bd99b84b71ca10c5256428";

/**
 * 给 AI 的「查本需求关联 bug」提示行（拼进任务说明）。
 * 通用四步：先用 feishu_project_read 的 workitem meta-types 找名字带「缺陷 / bug」的类型拿类型名，
 * 再 workitem meta-fields 找名字带「关联产品需求」的字段拿 field key，最后 workitem query 按该字段 = 本需求全名过滤。
 * 悟空产研空间额外给一条实测过的现成 MQL（2026-12-29 实测：按需求名称等值查得通；按 wid 数字查返回空、不能用）；
 * 不是悟空空间就不给样例，免得把别人的字段名写死过去。查不到时提示先 workitem get 本需求拿名称原文再查。
 * projectKey 非法字符或标题为空时返回空串（任务说明里就不加这行）。
 */
export function feishuBugHint(t: { projectKey?: string; title: string }): string {
  const pk = (t.projectKey ?? "").trim();
  if (!/^[\w.-]+$/.test(pk)) return "";
  const name = (t.title ?? "").replace(/['\r\n\\]/g, "").trim();
  if (!name) return "";
  const sample =
    pk === WUKONG_SPACE_KEY
      ? `\n  悟空产研空间的现成查询（类型「bug 管理」、关联字段 field_cf759f，2026-12-29 实测）：meegle workitem query --project-key ${pk} --mql="SELECT \`work_item_id\`, \`name\`, \`work_item_status\`, \`priority\` FROM \`${pk}\`.\`bug 管理\` WHERE \`field_cf759f\` = '${name}' LIMIT 50" --format=json`
      : "";
  return `- 本需求关联的 bug 清单：用户说看 bug / 缺陷 / 问题清单时先查这里（别让用户贴截图或复制缺陷标题，先查到再定位）：用 feishu_project_read 先 workitem meta-types 找到名字带「缺陷 / bug」的类型，再 workitem meta-fields 找到名字带「关联产品需求」的字段，然后 workitem query 按该字段 = 本需求全名过滤；按全名查不到就先 workitem get 本需求（工作项 ID 见上面）拿名称原文再查，多半是标题差了字。${sample}`;
}

/** 宿主侧预查到的本需求关联 bug 清单 → 拼进任务说明的文本；空清单返回空串（不加这段）。条目超过 20 条只列前 20 并注明总数 */
export function bugListText(items: Array<{ id: string; title: string; status: string; priority?: string; url?: string }>): string {
  if (!items.length) return "";
  const shown = items.slice(0, 20);
  const lines = shown.map(d => `- ${d.title}（状态：${d.status}${d.priority ? ` · ${d.priority}` : ""}）${d.url ? ` [查看](${d.url})` : ""}`);
  if (items.length > shown.length) lines.push(`（还有 ${items.length - shown.length} 条未列出，需要时按上面的自查办法查全量）`);
  return `本需求关联的 bug 清单（宿主侧刚从飞书项目查到；用户说「看看这个问题 / 看 bug 清单」时先对着这份定位到具体哪一条，再用 feishu_project_read 看那条的详情分析——清单里没有的不要编；若怀疑有刚提的新 bug 不在这份里，再按上面的办法自查一次）：\n${lines.join("\n")}`;
}

/** 关联 bug 清单的指纹（wid 列表）：变了就重发任务说明，好让 AI 看到最新清单 */
export function bugFingerprint(items: Array<{ id: string }>): string {
  return items.map(d => d.id).join(",");
}

/**
 * 从回合文本里提取 MR 链接（提测交卷自动 @ 测试用）：按 URL 去重，label 取路径里的仓库名。
 * 只认 .../<仓名>/-/merge_requests/<数字> 形态，普通链接不进名单。
 */
export function extractMrLinks(text: string): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s"'()<>]+?\/merge_requests\/\d+/g)) {
    const url = m[0].replace(/\/+$/, "");
    if (seen.has(url)) continue;
    seen.add(url);
    const repo = /\/([^/]+)\/-\/merge_requests\/\d+$/.exec(url)?.[1];
    out.push({ label: repo ?? "MR", url });
  }
  return out;
}

/**
 * 各仓现状（宿主预查）→ 本轮附带文本：每仓当前分支 + 未提交文件数。
 * 治「默认只管主仓」：模型 cwd 在第一个仓时看不见其它仓，这里每轮把各仓状态喂到眼前，并点名提交/提测前逐仓清点。
 * 空返回空串。查不到状态的仓单独标注、不挡其它仓。
 */
export function repoStatusText(items: Array<{ name: string; branch?: string; changed: number; ahead: number; behind: number; error?: string }>): string {
  if (!items.length) return "";
  const lines = items.map(s =>
    s.error
      ? `- ${s.name}：查不到状态（${s.error}）`
      : `- ${s.name}：在 ${s.branch ?? "未知分支"}${s.changed ? `，未提交 ${s.changed} 个文件` : "，工作区干净"}${s.ahead ? `，领先远端 ${s.ahead} 个提交` : ""}${s.behind ? `，落后远端 ${s.behind} 个提交` : ""}`,
  );
  return `各仓现状（宿主刚查）：\n${lines.join("\n")}\n（提交 / 提测 / 合并前先逐仓清点：哪仓还有未提交文件就先在那仓处理完或报给用户，别默认只管当前目录这一个仓。）`;
}