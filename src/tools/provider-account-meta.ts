/**
 * 厂商账号展示 / 分组键（无 Node API）：设置页渲染进程可直接引用。
 * 落盘读写在 provider-accounts.ts。
 */

export interface ProviderAccount {
  apiKey: string;
  /** 显示名（如公司名 / 人名） */
  name?: string;
  email?: string;
  keyName?: string;
  savedAt: number;
}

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
