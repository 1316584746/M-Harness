import fs from "node:fs";
import { backupCorruptFile, writeFileAtomicSync } from "../core/atomic-file";
import { type ProviderAccount } from "./provider-account-meta";

export type { ProviderAccount } from "./provider-account-meta";
export { accountLabel, vendorKey } from "./provider-account-meta";

/**
 * 按厂商记住登录成功过的 API Key：校验通过后记下 Key + 用户名，设置页下拉可选。
 * 存在数据目录的 provider-accounts.json（和 .env 同级，不进配置文件）。
 */

export type AccountsFile = Record<string, ProviderAccount[]>;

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
    const bak = backupCorruptFile(file);
    console.error(`[provider-accounts] 账号文件损坏${bak ? `，已备份到 ${bak}` : ""}，按空处理（此前记下的 Key 需要重新登录记一次）`);
    return {};
  }
}

export function saveAccounts(file: string, data: AccountsFile): void {
  writeFileAtomicSync(file, JSON.stringify(data, null, 2) + "\n");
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
