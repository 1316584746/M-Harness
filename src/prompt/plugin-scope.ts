import type { Tool } from "../core/types";

/**
 * 插件工具按需挂载（模型 API tools 与外部 Agent hostTools 共用）。
 * 每个插件工具的名字、说明和参数结构都要塞进模型的上下文，十几二十个工具加起来很长；
 * 模型每一步还要在里面挑，「该用哪个、要不要用」本身就是思考时间。所以只把这句话用得上的插件挂给它，
 * 其余的这一轮不挂（一句话里没提到服务器 / GitLab / 定时任务 / 监控，就不用把它们的工具都摆出来）。
 */

/** 插件 → 触发词（正则源码）。key 匹配工具名里的插件段（plugin__<插件id>__<工具名> 的中间那段） */
const TRIGGERS: Array<[RegExp, string]> = [
  [/ssh/i, "服务器|日志|ssh|部署|进程|端口|重启|启动|宕机|挂了|线上|生产|测试环境|dev ?环境|test ?环境|预发|机器|磁盘|内存|cpu|systemctl|tail|journal|nginx|docker|k8s|war\\b|jar\\b|curl|登录|远程"],
  [/gitlab/i, "gitlab|\\bmr\\b|merge ?request|合并请求|流水线|pipeline|\\bci\\b|分支|提交|commit|merge|代码仓|仓库|issue|评审|code ?review|部署包"],
  [/xxl/i, "xxl|定时任务|调度|执行器|cron|任务执行|任务日志"],
  [/grafana/i, "grafana|监控|指标|大盘|告警|dashboard|qps|\\brt\\b|延迟|prometheus|cpu|内存|jvm|gc\\b|负载"],
  [/nacos/i, "nacos|配置中心|配置|命名空间|服务注册|注册中心"],
  [/skywalking/i, "skywalking|链路|调用链|trace|慢接口|慢调用|拓扑"],
  [/service-?health/i, "健康|health|存活|服务状态|挂了|宕机|起不来|不可用|探活"],
  [/memsearch/i, "记忆|之前|上次|历史|回忆|以前|memory|聊过"],
  [/modsearch/i, "模块|module|依赖|调用关系|哪个服务|哪个仓|入口"],
  [/context-?insight/i, "上下文|token|context|洞察"],
  [/todo/i, "待办|todo|任务清单|提醒"],
  [/mysql|postgres|database|(^|_)sql(_|$)/i, "数据库|sql|表结构|查询|mysql|postgres|select |建表|索引|慢查询|数据量|数据清洗|清洗|备份|导出|行数|样本"],
];

/** 插件段名里没有区分度的词，不拿来当触发词 */
const NOISE = new Set(["io", "dbx", "github", "com", "org", "cn", "console", "plugin", "plugins", "mcp", "tool", "tools", "nixing178", "lwai"]);

/** 工具名 plugin__<seg>__<tool> 的插件段；不是插件工具返回 undefined */
export const pluginSeg = (name: string): string | undefined => (name.startsWith("plugin__") ? name.split("__")[1] : undefined);

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 从插件自己的工具名里派生触发词（通用来源，不维护词表）：如 create_job → create / job */
function toolWordsFor(tools: Tool[], seg: string): string[] {
  const words = new Set<string>();
  for (const t of tools) {
    if (pluginSeg(t.name) !== seg) continue;
    const suffix = t.name.split("__").slice(2).join("__");
    for (const w of suffix.split(/[^a-zA-Z0-9]+/).map(s => s.toLowerCase())) if (w.length >= 3 && !NOISE.has(w) && !/^\d+$/.test(w)) words.add(w);
  }
  return [...words];
}

function triggerFor(seg: string, toolWords: string[] = []): RegExp | undefined {
  const parts: string[] = [];
  for (const [key, terms] of TRIGGERS) if (key.test(seg)) parts.push(terms);
  // 没登记过的插件：用插件名本身 + 它工具名里的词当触发词（比如 acme_weather 的 get_forecast，用户提到 forecast 就挂）
  for (const w of seg.split(/[^a-zA-Z0-9]+/).map(s => s.toLowerCase())) if (w.length >= 3 && !NOISE.has(w) && !/^\d+$/.test(w)) parts.push(escRe(w));
  for (const w of toolWords) parts.push(escRe(w));
  return parts.length ? new RegExp(parts.join("|"), "i") : undefined;
}

export interface PluginScope {
  /** 这一轮要挂的工具 */
  keep: Tool[];
  /** 挂上的插件段 / 没挂的插件段 */
  kept: string[];
  dropped: string[];
  /** 命中的插件段按得分从高到低（点名的 +100 自然排最前）：工具总量封顶时按这个顺序先保谁 */
  ranked: string[];
  /** 话里被点名的插件段（名字里的词出现在了用户的话里） */
  named: string[];
}

/** 一次最多挂几个插件：长文本（群聊上下文 / 任务提示）几乎能命中所有触发词，全挂就是几十个工具、几万 token 的工具定义，每步都重发一遍 */
export const MAX_PLUGINS_PER_TURN = 2;

/** 插件名本身被点名：名字里够长且有区分度的词出现在了话里 */
function isNamed(seg: string, text: string): boolean {
  return seg
    .split(/[^a-zA-Z0-9]+/)
    .filter(w => w.length >= 4 && !NOISE.has(w.toLowerCase()))
    .some(w => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(text));
}

/** 命中的触发词个数（去重）+ 插件名本身被点名 */
function scorePlugin(seg: string, text: string, toolWords: string[] = []): number {
  const re = triggerFor(seg, toolWords);
  if (!re || !re.test(text)) return 0;
  const matches = text.match(new RegExp(re.source, "gi")) ?? [];
  const distinct = new Set(matches.map(m => m.toLowerCase()));
  return distinct.size + (isNamed(seg, text) ? 100 : 0);
}

/**
 * 按这一轮的话（加上前面几条用户消息，让「继续」「再看看」这类接话也能沿用）挑出要挂的插件工具。
 * 非插件工具原样保留；一个插件都没提到时，一个插件工具都不挂；命中的插件太多时只挂最相关的几个。
 */
export function scopePluginTools(tools: Tool[], texts: string[], maxPlugins = MAX_PLUGINS_PER_TURN): PluginScope {
  const text = texts.filter(Boolean).join("\n");
  const segs = [...new Set(tools.map(t => pluginSeg(t.name)).filter((s): s is string => !!s))];
  const scored = segs.map(s => ({ s, score: scorePlugin(s, text, toolWordsFor(tools, s)) })).filter(x => x.score > 0);
  const byScore = scored.slice().sort((a, b) => b.score - a.score);
  const top = new Set(byScore.slice(0, Math.max(1, maxPlugins)).map(x => x.s));
  // 输出保持原顺序，调用方 / 测试拿到的 kept 稳定
  const kept = segs.filter(s => top.has(s));
  const keepSet = new Set(kept);
  return {
    keep: tools.filter(t => {
      const s = pluginSeg(t.name);
      return s === undefined || keepSet.has(s);
    }),
    kept,
    dropped: segs.filter(s => !keepSet.has(s)),
    ranked: byScore.map(x => x.s),
    named: scored.filter(x => isNamed(x.s, text)).map(x => x.s),
  };
}
