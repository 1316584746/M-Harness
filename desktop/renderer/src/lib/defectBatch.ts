import type { DefectTransitions } from "../../../shared/defects";

/** 批量流转的一个目标状态：哪些缺陷能流转过去、各自用哪个流转 id（不同状态的缺陷，同一个目标的流转 id 可能不一样） */
export interface BatchOption {
  name: string;
  /** 缺陷 key → 流转 id */
  ids: Record<string, string>;
}

/**
 * 选中的几个缺陷各自可以流转到哪些状态 → 按「目标状态名」合并成一份选项。
 * - 需要填表单的流转不算（本软件填不了）；
 * - 取不到可流转状态的缺陷放进 failed（会被跳过，界面上说明）；
 * - 能覆盖的缺陷多的排前面。
 */
export function batchOptions(keys: string[], trs: Record<string, DefectTransitions | undefined>): { options: BatchOption[]; failed: string[] } {
  const byName = new Map<string, BatchOption>();
  const failed: string[] = [];
  for (const k of keys) {
    const t = trs[k];
    if (!t || !t.ok) {
      failed.push(k);
      continue;
    }
    for (const it of t.items) {
      if (it.needsForm) continue;
      const o = byName.get(it.name) ?? { name: it.name, ids: {} };
      o.ids[k] = it.id;
      byName.set(it.name, o);
    }
  }
  const options = [...byName.values()].sort((a, b) => Object.keys(b.ids).length - Object.keys(a.ids).length);
  return { options, failed };
}

export interface BatchResult {
  ok: string[];
  failed: Array<{ key: string; error: string }>;
}

/** 一个一个流转（飞书项目有频率限制，不并发）；某一个失败不影响后面的；onProgress 每做完一个调用一次 */
export async function runBatch(
  option: BatchOption,
  transition: (key: string, transitionId: string) => Promise<{ ok: boolean; error?: string }>,
  onProgress?: (done: number, total: number) => void,
): Promise<BatchResult> {
  const keys = Object.keys(option.ids);
  const out: BatchResult = { ok: [], failed: [] };
  let n = 0;
  for (const key of keys) {
    try {
      const r = await transition(key, option.ids[key]);
      if (r.ok) out.ok.push(key);
      else out.failed.push({ key, error: r.error ?? "流转失败" });
    } catch (e: any) {
      out.failed.push({ key, error: e?.message ?? String(e) });
    }
    onProgress?.(++n, keys.length);
  }
  return out;
}

/** 批量结果的一句话：成功几个、失败几个（失败的列出标题和原因，最多 3 个） */
export function batchSummary(name: string, r: BatchResult, titleOf: (key: string) => string, skipped = 0): { ok: boolean; text: string } {
  const head = `已把 ${r.ok.length} 个流转到「${name}」`;
  const skip = skipped > 0 ? `；${skipped} 个当前状态不能流转到它，已跳过` : "";
  if (!r.failed.length) return { ok: true, text: head + skip };
  const detail = r.failed
    .slice(0, 3)
    .map(f => `「${titleOf(f.key).slice(0, 24)}」${f.error}`)
    .join("；");
  return { ok: false, text: `${head}，${r.failed.length} 个失败：${detail}${r.failed.length > 3 ? "…" : ""}${skip}` };
}
