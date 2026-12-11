import fs from "node:fs";
import path from "node:path";

/**
 * 按厂商记住登录成功过的 API Key：校验通过后记下 Key + 用户名，设置页下拉可选。
 * 存在数据目录的 provider-accounts.json（和 .env 同级，不进配置文件）。
 */

export interface ProviderAccount {
  apiKey: string;
  /** 显示名（如公司名 / 人名） */
  name?: string;
  email?: string;
  keyName?: string;
  savedAt: number;
}

export type AccountsFile = Record<string, ProviderAccount[]>;

/** 厂商分组键：cursor-sdk / anthropic；OpenAI 兼容再按 Base URL 的主机名细分 */
export function vendorKey(type: string, baseURL?: string): string {
  const t = (type || "").trim();
  if (t === "openai-compat") {
    const raw = (baseURL ?? "").trim();
    if (!raw) return "openai-compat";
    try {
      const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).host.toLowerCase();
      return host ? `openai-compat|${host}` : "openai-compat";
    } catch {
      return "openai-compat";
    }
  }
  return t || "unknown";
}

/** 下拉显示：优先姓名，其次邮箱 / 密钥名，再退回 Key 末尾 */
export function accountLabel(a: ProviderAccount): string {
  const who = [a.name?.trim(), a.email?.trim()].filter(Boolean).join(" · ");
  if (who) return a.keyName?.trim() ? `${who}（密钥「${a.keyName.trim()}」）` : who;
  if (a.keyName?.trim()) return `密钥「${a.keyName.trim()}」`;
  const k = a.apiKey.trim();
  return k.length <= 8 ? k : `…${k.slice(-6)}`;
}

export function loadAccounts(file: string): AccountsFile {
  try {
    if (!fs.existsSync(file)) return {};
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as AccountsFile;
    if (!j || typeof j !== "object" || Array.isArray(j)) return {};
    const out: AccountsFile = {};
    for (const [k, list] of Object.entries(j)) {
      if (!Array.isArray(list)) continue;
      out[k] = list
        .filter((a): a is ProviderAccount => !!a && typeof a === "object" && typeof a.apiKey === "string" && a.apiKey.trim().length >= 8)
        .map(a => ({
          apiKey: a.apiKey.trim(),
          ...(a.name ? { name: String(a.name) } : {}),
          ...(a.email ? { email: String(a.email) } : {}),
          ...(a.keyName ? { keyName: String(a.keyName) } : {}),
          savedAt: typeof a.savedAt === "number" ? a.savedAt : 0,
        }));
    }
    return out;
  } catch {
    return {};
  }
}

export function saveAccounts(file: string, data: AccountsFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

/** 记下 / 更新一条（同 Key 覆盖用户信息，挪到最前）；返回最新列表 */
export function rememberAccount(
  file: string,
  vendor: string,
  account: Omit<ProviderAccount, "savedAt"> & { savedAt?: number },
  now = Date.now(),
): ProviderAccount[] {
  const v = vendor.trim();
  const key = account.apiKey.trim();
  if (!v || key.length < 8) return listAccounts(file, v);
  const all = loadAccounts(file);
  const next: ProviderAccount = {
    apiKey: key,
    ...(account.name?.trim() ? { name: account.name.trim() } : {}),
    ...(account.email?.trim() ? { email: account.email.trim() } : {}),
    ...(account.keyName?.trim() ? { keyName: account.keyName.trim() } : {}),
    savedAt: account.savedAt ?? now,
  };
  const rest = (all[v] ?? []).filter(a => a.apiKey !== key);
  all[v] = [next, ...rest].slice(0, 30);
  saveAccounts(file, all);
  return all[v];
}

export function listAccounts(file: string, vendor: string): ProviderAccount[] {
  return loadAccounts(file)[vendor.trim()] ?? [];
}

export function forgetAccount(file: string, vendor: string, apiKey: string): ProviderAccount[] {
  const v = vendor.trim();
  const key = apiKey.trim();
  const all = loadAccounts(file);
  all[v] = (all[v] ?? []).filter(a => a.apiKey !== key);
  if (!all[v].length) delete all[v];
  saveAccounts(file, all);
  return all[v] ?? [];
}
