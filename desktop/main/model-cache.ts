import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { writeFileAtomic } from "./atomic";
import { pricingForModels } from "../../src/models/model-pricing";
import type { ProbeRequest, ProbeResult } from "../../src/models/probe";
import type { KeyProbeDTO } from "../shared/api";

/**
 * 模型列表缓存——从 backend.ts 渐进拆出的第三块（M6）。
 * 只管「provider 可选模型」的内存+磁盘缓存与并发去重：配置怎么读、探测怎么做都在外面（Deps 注入），
 * 本类不碰 Backend 的其它状态。行为口径与拆出前一致：缓存键含类型/地址/命令/Key 指纹（Key 变了自动失效）、
 * TTL 10 分钟、cacheOnly 只读缓存不联网、联网失败但有旧列表时继续给旧的、成功结果才落盘。
 */
export interface ModelCacheDeps {
  /** 缓存落盘文件（如 <home>/models-cache.json） */
  cacheFile: () => string;
  /** 按名取当前配置里的 provider 定义（配置重载后取到新值，故用回调） */
  providerOf: (name: string) => { type?: string; baseURL?: string; apiKey?: string; command?: string } | undefined;
  /** 真探测：拉模型列表（skipUser 由本类置 true，只要列表） */
  probe: (req: ProbeRequest) => Promise<ProbeResult>;
}

/** 缓存新鲜期：超过这个时长要重新联网拉（除非 cacheOnly） */
const MODEL_TTL_MS = 10 * 60_000;

type CacheEntry = { at: number; res: KeyProbeDTO };

export class ModelCache {
  private cache?: Record<string, CacheEntry>;
  private inflight = new Map<string, Promise<KeyProbeDTO>>();

  constructor(private deps: ModelCacheDeps) {}

  /** 首次访问时从磁盘读缓存；文件缺失/损坏就当空缓存（不抛，下次成功会覆写） */
  private load(): Record<string, CacheEntry> {
    if (!this.cache) {
      try {
        this.cache = JSON.parse(fs.readFileSync(this.deps.cacheFile(), "utf8"));
      } catch {
        this.cache = {};
      }
    }
    return this.cache!;
  }

  /**
   * 某个 provider 的可选模型：先看缓存（Key 变了自动失效），过期或 refresh 才联网；
   * 同一 provider 的并发请求合并成一次；只取模型，不查账号信息。
   * @param name provider 名；不存在时返回明确错误（不抛）
   * @param opts.refresh 强制重新联网；opts.cacheOnly 只读缓存、永不联网
   */
  list(name: string, opts: { refresh?: boolean; cacheOnly?: boolean } = {}): Promise<KeyProbeDTO> {
    const c = this.deps.providerOf(name);
    if (!c) return Promise.resolve({ ok: false, error: `未知 provider：${name}` });
    // 版本段（v3）：Google 改 ACP 后列表口径变了，旧缓存自动失效
    const key = [
      name,
      c.type,
      "v3",
      c.baseURL ?? "",
      c.command ?? "",
      createHash("sha1")
        .update(String(c.apiKey ?? ""))
        .digest("hex")
        .slice(0, 12),
    ].join("|");
    const cache = this.load();
    const hit = cache[key];
    const withPricing = (res: KeyProbeDTO): KeyProbeDTO => (res.models?.length ? { ...res, pricing: pricingForModels(c.type, res.models) } : res);
    if (opts.cacheOnly) return Promise.resolve(hit ? { ...withPricing(hit.res), cached: true, at: hit.at } : { ok: false, cached: true });
    if (hit && !opts.refresh && Date.now() - hit.at < MODEL_TTL_MS) return Promise.resolve({ ...withPricing(hit.res), cached: true, at: hit.at });
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.deps
      .probe({ type: c.type, baseURL: c.baseURL, apiKey: c.apiKey, command: c.command, skipUser: true })
      .then((r): KeyProbeDTO => {
        const at = Date.now();
        if (r.ok && r.models?.length) {
          cache[key] = { at, res: { ok: true, models: r.models, labels: r.labels, ...(r.pricing ? { pricing: r.pricing } : {}) } };
          try {
            writeFileAtomic(this.deps.cacheFile(), JSON.stringify(cache));
          } catch {
            /* 缓存写不进去不影响使用 */
          }
          return { ...r, at };
        }
        // 联网失败但手上有旧列表：继续给旧的（标明是缓存），比报错有用
        return hit ? { ...withPricing(hit.res), cached: true, at: hit.at } : r;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}
