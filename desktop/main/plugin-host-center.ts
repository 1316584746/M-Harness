import * as fs from "node:fs";
import * as path from "node:path";
import { PluginHost } from "./pluginhost";
import { PluginAi, type AiHost } from "./plugin-ai";
import type { DbEngine } from "./db-engine";
import type { DshPlugins } from "./dsh-host";
import { isForeignId } from "../shared/plugins";
import { TODO_PLUGIN_ID, pickTodayTodos, type HomeTodosDTO } from "../shared/todos";
import type { Tool } from "../../src/core/types";
import type { UiPlugin } from "../shared/pluginhost";
import type { PluginReply } from "../shared/pluginhost";

/**
 * 插件运行时与 AI 注入——从 backend.ts 渐进拆出的第十二块（M6 插件分区最后一块，M6 收尾）。
 * 管 PluginHost（界面文件服务 + 后台程序管理）与 PluginAi（让 AI 使用插件工具）的懒建与分流：
 * DBX 插件走 PluginHost、DSH 插件走 DshPlugins，按 id 前缀分流。数据库、连接、剪贴板与事件推送都用
 * Dep 注入；DBX/DSH 桥本体仍在 PluginCenter，本类只按需取它们的 AI 入口。
 */
export interface PluginHostCenterDeps {
  /** 数据 home（插件目录/数据根/同意与授权文件都在这下面） */
  home: () => string;
  /** 数据库引擎（插件的数据库访问） */
  db: () => DbEngine;
  /** 系统剪贴板能力（host 注入的原生实现，每次建宿主时现取） */
  clipboard: () => unknown;
  /** 插件事件推给界面 */
  sendEvent: (id: string, method: string, params: unknown) => void;
  /** 插件二进制帧推给界面 */
  sendBinary: (id: string, channel: string, data: unknown) => void;
  /** 按类型列连接（插件宿主的 connections.list） */
  listConnections: (kind: string) => unknown[];
  /** 按 id 取连接 + 秘密（插件宿主的 connections.get） */
  getConnection: (id: string) => { conn: unknown; secrets: Record<string, string> } | undefined;
  /** 全部连接列表（交给 Runtime 的连接清单映射用） */
  allConnections: () => Array<{ name: string; kind: string; env?: string; machine?: string; enabled: boolean; note?: string }>;
  /** SLS 的 AI 工具清单（交给 Runtime 的 pluginAiExtra.readTools） */
  slsTools: () => Tool[];
  /** DSH 桥（AI 分流与信任判定用） */
  dsh: () => DshPlugins;
}

export class PluginHostCenter {
  private _pluginHost?: PluginHost;
  private _pluginAi?: PluginAi;

  constructor(private deps: PluginHostCenterDeps) {}

  /** 插件运行时：界面文件服务 + 后台程序管理（懒建） */
  host(): PluginHost {
    return (this._pluginHost ??= new PluginHost({
      localDir: process.env.HARNESS_PLUGINS_DIR || path.join(this.deps.home(), "plugins"),
      dataRoot: path.join(this.deps.home(), "plugin-data"),
      consentFile: path.join(this.deps.home(), "plugin-consent.json"),
      grantsFile: path.join(this.deps.home(), "plugin-db-grants.json"),
      scopeSource: () => {
        let config: unknown = {};
        try {
          config = JSON.parse(fs.readFileSync(path.join(this.deps.home(), "harness.config.json"), "utf8").replace(/^\uFEFF/, ""));
        } catch {
          /* 没有配置文件就按默认 */
        }
        const td = (config as { traceDir?: unknown } | null)?.traceDir;
        return { traceDir: path.resolve(this.deps.home(), typeof td === "string" && td ? td : ".traces"), config };
      },
      db: this.deps.db(),
      clipboard: this.deps.clipboard() as never,
      // 仅自动化测试用：让后台程序可以是一段脚本（正式插件都是原生程序）
      launch: process.env.HARNESS_PLUGIN_SCRIPT_HOST ? exe => ({ command: process.execPath, args: [exe], env: { ELECTRON_RUN_AS_NODE: "1" } }) : undefined,
      onEvent: (id, method, params) => this.deps.sendEvent(id, method, params),
      onBinary: (id, channel, data) => this.deps.sendBinary(id, channel, data),
      connections: {
        list: kind => this.deps.listConnections(kind) as never,
        get: id => this.deps.getConnection(id) as never,
      },
    }));
  }

  /** 已建过才返回（停机/踢缓存用：没建过就别为了停先把宿主建出来） */
  hostIfCreated(): PluginHost | undefined {
    return this._pluginHost;
  }

  /** 让 AI 使用已装插件的工具（开关记在 plugin-ai.json，懒建） */
  ai(): PluginAi {
    return (this._pluginAi ??= new PluginAi(() => this.aiHost, path.join(this.deps.home(), "plugin-ai.json")));
  }

  /** AI 能用的插件来自两处：DBX 插件（PluginHost）和 DSH 插件（DshPlugins），按 id 前缀分流 */
  private aiHost: AiHost = {
    aiPlugins: () => [...this.host().aiPlugins(), ...this.deps.dsh().aiPlugins()],
    aiTools: id => (id.startsWith("dsh:") ? this.deps.dsh().aiTools(id) : this.host().aiTools(id)),
    aiCall: (id, tool, args, conn, timeoutMs) => (id.startsWith("dsh:") ? this.deps.dsh().aiCall(id, tool, args, conn, timeoutMs) : this.host().aiCall(id, tool, args, conn, timeoutMs)),
  };

  /** 交给 Runtime 的：用到时才建插件运行时，没开 AI 使用时什么都不做 */
  pluginAiExtra() {
    return {
      tools: () => this.ai().tools(),
      prepare: () => this.ai().prepare(),
      readTools: () => this.deps.slsTools(),
      connections: () => this.deps.allConnections(),
    };
  }

  /** AI 可用插件的开关列表 */
  aiList(): Promise<import("../shared/pluginhost").PluginAiInfo[]> {
    return this.ai().list();
  }

  /** 开/关某个插件的 AI 使用 */
  aiSetEnabled(id: string, on: boolean): void {
    this.ai().setEnabled(String(id), !!on);
  }

  /** 连接类插件可选的连接 */
  connectionsFor(id: string): import("../shared/pluginhost").PluginConn[] {
    return this.host().connectionsFor(id);
  }

  /** 界面插件列表（设置/商店展示用） */
  uiList(): UiPlugin[] {
    return this.host().list();
  }

  /** 首页「今日待办」：读「待办 Todo」插件的数据（用它自己的后台程序，和打开插件看到的是同一份） */
  async homeTodos(): Promise<HomeTodosDTO> {
    const p = this.host().list().find(x => x.id.toLowerCase() === TODO_PLUGIN_ID);
    if (!p) return { state: "none", items: [] };
    if (!p.trusted) return { state: "untrusted", items: [] };
    const r = await this.host().request(p.id, "backend.invoke", { method: "todos/load", params: {}, timeoutMs: 15_000 });
    if (!r.ok) return { state: "error", items: [], error: r.error };
    return { state: "ok", items: pickTodayTodos((r.result as { data?: unknown } | null)?.data) };
  }

  /** 信任一个插件（DSH 的走 DSH 桥，其余走宿主；grants 是数据库授权范围） */
  trust(id: string, grants?: string[]): boolean {
    if (isForeignId(id)) return this.deps.dsh().trust(id);
    return this.host().trust(id, Array.isArray(grants) ? grants.map(String) : undefined);
  }

  /** 数据库类插件：能选的数据库连接，和已授权的 */
  dbAccess(id: string): import("../shared/pluginhost").PluginDbAccess {
    return this.host().dbAccess(id);
  }

  /** 设置数据库类插件的授权范围 */
  setGrants(id: string, ids: string[]): void {
    this.host().setGrants(id, Array.isArray(ids) ? ids.map(String) : []);
  }

  /** 界面调用插件入口（异常由宿主内部兜成回复形态） */
  request(id: string, method: string, params: unknown, scope?: unknown): Promise<PluginReply> {
    return this.host().request(id, method, params, scope);
  }

  /** 忘记某个插件在 AI 侧的启用状态（卸载/重装时用） */
  forgetAi(id: string, forgetRegistry = false): void {
    this._pluginAi?.forget(id, forgetRegistry);
  }
}
