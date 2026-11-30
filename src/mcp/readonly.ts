/**
 * 判断一个外部工具（MCP / 插件）是不是「只读」的：只读的直接放行，不弹确认。
 *
 * 规则：
 * 1. 工具自己声明了 readOnlyHint（true / false）就听它的；
 * 2. 没声明（很多服务器不写）就看名字：按 `_ - .` 和大小写拆成词，第一个认得的动词是「看」类（get / list / search …）就当只读，
 *    是「改」类（create / delete / execute …）或一个都不认得，就当会改东西——宁可多问一次，也不放过可能写入的。
 *    例如 gitlab_get_job_log、list_docs、search-user 是只读；dbx_execute_query、create-doc、update-doc 不是。
 */

const READ = new Set([
  "get", "list", "search", "read", "describe", "fetch", "find", "show", "query", "view", "check", "status", "count", "stat",
  "info", "preview", "diff", "lookup", "inspect", "browse", "tree", "ls", "cat", "head", "tail", "whoami", "ping", "peek", "exists",
]);

const WRITE = new Set([
  "create", "add", "update", "set", "delete", "remove", "write", "edit", "patch", "put", "post", "push", "send", "run", "exec", "execute",
  "merge", "close", "open", "drop", "kill", "stop", "start", "restart", "install", "uninstall", "upload", "move", "rename", "copy", "save",
  "submit", "approve", "reject", "comment", "reply", "assign", "trigger", "cancel", "retry", "deploy", "commit", "apply", "reset", "clear",
  "revoke", "grant", "import", "publish", "notify", "share", "schedule", "mark", "resolve", "invite", "kick", "ban", "lock", "unlock",
  "enable", "disable", "rollback", "revert", "truncate", "insert", "upsert", "replace", "append", "attach", "detach", "sync", "build",
]);

/** `gitlab_get_job_log` / `getJobLog` / `fetch-doc` → ["gitlab","get","job","log"] */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .map(w => w.toLowerCase())
    .filter(Boolean);
}

export function isReadOnlyTool(name: string, hint?: unknown): boolean {
  if (hint === true) return true;
  if (hint === false) return false;
  for (const w of nameWords(name)) {
    if (READ.has(w)) return true;
    if (WRITE.has(w)) return false;
  }
  return false;
}
