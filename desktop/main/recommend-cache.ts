import * as fs from "node:fs";
import { writeFileAtomic } from "./atomic";
import { isRecKind, type RecKind, type RecRepo } from "./recommend";
import type { ResourceItem, ResourceRec } from "../shared/plugins";

/**
 * 推荐仓库的缓存——从 backend.ts 渐进拆出的第四块（M6）。
 * 只管「按类型取星标榜仓库」的内存+磁盘缓存与并发去重：榜单怎么拉（GitHub API）在外面（Deps 注入），
 * 本类不碰 Backend 的其它状态。行为口径与拆出前一致：缓存 12 小时落盘、拉不到时先用旧缓存（标 stale）、
 * 没有缓存才报错、refresh 强制重新拉。
 */
export interface RecommendCacheDeps {
  /** 缓存落盘文件（如 <home>/recommend-cache.json） */
  cacheFile: () => string;
  /** 拉某一类的星标榜仓库（最多若干个，失败抛错） */
  fetchTop: (kind: RecKind) => Promise<RecRepo[]>;
}

/** 缓存新鲜期：超过这个时长要重新拉（除非只读旧缓存时） */
const REC_TTL_MS = 12 * 3600_000;

type RecEntry = { at: number; repos: RecRepo[] };

export class RecommendCache {
  private cache?: Record<string, RecEntry>;
  private inflight = new Map<string, Promise<RecEntry>>();

  constructor(private deps: RecommendCacheDeps) {}

  /** 首次访问时从磁盘读缓存；文件缺失/损坏就当空缓存（不抛，下次成功会覆写） */
  private load(): Record<string, RecEntry> {
    if (!this.cache) {
      try {
        const j = JSON.parse(fs.readFileSync(this.deps.cacheFile(), "utf8"));
        this.cache = j && typeof j === "object" ? j : {};
      } catch {
        this.cache = {};
      }
    }
    return this.cache!;
  }

  /**
   * 推荐：按星标排行取这一类的头部仓库，结果缓存 12 小时（落盘，重启还在）；
   * 拉不到时先用旧缓存（标 stale），没有缓存才报错。refresh = 强制重新拉。
   * 每一项是一个仓库；点「添加」时再去扫描它里面具体有什么（resourceScan），勾选后添加。
   */
  async recommended(kind: string, refresh = false): Promise<ResourceRec> {
    if (!isRecKind(kind)) return { ok: false, items: [], error: `不支持的类型：${kind}` };
    const cache = this.load();
    const hit = cache[kind];
    const toItems = (repos: RecRepo[]): ResourceItem[] =>
      repos.map(r => ({ key: `rec:${r.full}`, kind, name: r.full, description: r.description || "（仓库没有写简介）", author: r.full.split("/")[0], tags: r.topics.slice(0, 4), source: "GitHub 星标榜", homepage: r.url, added: false, stars: r.stars }));
    if (hit && !refresh && Date.now() - hit.at < REC_TTL_MS) return { ok: true, items: toItems(hit.repos), at: hit.at };
    let p = this.inflight.get(kind);
    if (!p) {
      p = this.deps.fetchTop(kind).then(repos => ({ at: Date.now(), repos }));
      this.inflight.set(kind, p);
      void p.finally(() => this.inflight.delete(kind)).catch(() => {}); // 后台/预取失败不打断主流程，下次触发再试
    }
    try {
      const fresh = await p;
      if (fresh.repos.length) {
        cache[kind] = fresh;
        try {
          writeFileAtomic(this.deps.cacheFile(), JSON.stringify(cache));
        } catch {
          /* 缓存写不了不影响使用 */
        }
      }
      return { ok: true, items: toItems(fresh.repos), at: fresh.at };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (hit) return { ok: true, items: toItems(hit.repos), stale: true, error, at: hit.at };
      return { ok: false, items: [], error };
    }
  }
}
