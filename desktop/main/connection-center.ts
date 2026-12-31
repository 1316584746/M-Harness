import type { ConnectionStore } from "./connections";
import type { TestDeps } from "./conn-test";
import type { SlsService } from "./sls-service";
import { DEFAULTS, type ConnTestResult, type Connection, type ConnectionInput } from "../shared/connections";
import type { SlsQueryReq } from "../shared/sls";

/**
 * 连接的增删改查与测试——从 backend.ts 渐进拆出的第五块（M6）。
 * 只管连接本身的口径：存/删/启停后踢掉旧缓存（插件宿主的连接缓存、数据库引擎的连接池）、
 * 通知界面刷新、从代码托管设置一键建 GitLab 连接、测试时补上已保存的秘密。
 * 存储在 ConnectionStore、探测在 conn-test/DbEngine、SLS 查询在 SlsService，本类只做编排；
 * 它碰的外部事实（配置、秘密、宿主回调）都用 Dep 注入（惰性取当前值），不直接读 Backend 状态。
 */
export interface ConnectionCenterDeps {
  /** 连接存储（加密落盘在数据目录） */
  store: () => ConnectionStore;
  /** 代码托管里的 GitLab 设置：地址、令牌、是否启用（每次取当前配置） */
  gitlab: () => { url: string; token: string; enabled: boolean };
  /** 踢掉某个连接的派生缓存（插件宿主缓存 + 数据库连接池），保存/删除/停用时调用 */
  evict: (id: string) => void;
  /** 通知界面连接列表变了 */
  notifyChanged: () => void;
  /** 数据库真登录探测（测试连接用），返回版本号 */
  dbLogin: (fields: Record<string, string>, secrets: Record<string, string>) => Promise<string>;
  /** 连接测试本体（按类型探测，秘密留空时用已保存的，由本类补） */
  testConnection: (input: ConnectionInput, saved: Record<string, string>, deps: TestDeps) => Promise<ConnTestResult>;
  /** SLS 服务（日志查询按连接取 AccessKey） */
  sls: () => SlsService;
}

const HOSTS_GITLAB_NAME = "GitLab（来自代码托管设置）";

export class ConnectionCenter {
  constructor(private deps: ConnectionCenterDeps) {}

  private get store(): ConnectionStore {
    return this.deps.store();
  }

  /** 「设置 → 代码托管」里配过 GitLab 令牌吗？有的话可以一键建 GitLab 连接（令牌只在主进程里搬，不经过界面） */
  gitlabHostsInfo(): { hasToken: boolean; url: string; exists: boolean } {
    const { url, token, enabled } = this.deps.gitlab();
    return { hasToken: !!token && enabled, url, exists: this.store.list().some(c => c.kind === "gitlab" && c.name === HOSTS_GITLAB_NAME) };
  }

  /** 从代码托管设置一键建/更新 GitLab 连接：已有同名连接时保留它的字段与环境，只换地址和令牌 */
  connectionFromHosts(): { ok: boolean; conn?: Connection; error?: string } {
    const info = this.gitlabHostsInfo();
    if (!info.hasToken) return { ok: false, error: "「设置 → 代码托管」里还没有填 GitLab 令牌" };
    const exist = this.store.list().find(c => c.kind === "gitlab" && c.name === HOSTS_GITLAB_NAME);
    return this.save({
      id: exist?.id,
      kind: "gitlab",
      name: HOSTS_GITLAB_NAME,
      env: exist?.env ?? "生产",
      machine: exist?.machine ?? "",
      fields: { ...DEFAULTS.gitlab, ...(exist?.fields ?? {}), url: info.url, authMethod: "token" },
      secrets: { token: this.deps.gitlab().token },
    });
  }

  /** 连接列表（不含秘密） */
  list(): Connection[] {
    return this.store.list();
  }

  /** 打开编辑框时回显已保存的密码（框里默认是圆点，点眼睛才能看见） */
  secrets(id: string): Record<string, string> {
    return this.store.revealSecrets(String(id));
  }

  /** 保存连接：存好后踢掉它在插件宿主/数据库引擎里的旧缓存，并通知界面刷新；失败返回明确错误（不抛） */
  save(input: ConnectionInput): { ok: boolean; conn?: Connection; error?: string } {
    try {
      const conn = this.store.save(input);
      if (input.id) this.deps.evict(input.id);
      this.deps.notifyChanged();
      return { ok: true, conn };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 删除连接：被内嵌终端引用时拒删并说明是谁在用；删掉后踢缓存并通知界面 */
  remove(id: string): { ok: boolean; error?: string } {
    const r = this.store.remove(id);
    if (r.ok) {
      this.deps.evict(id);
      this.deps.notifyChanged();
      return { ok: true };
    }
    return { ok: false, error: r.usedBy ? `还有内嵌终端连接在用它：${r.usedBy.join("、")}，先改掉那边再删` : "这个连接已经不存在了" };
  }

  /** 启停连接：停用时踢掉旧缓存（防界面停了、后台还连着），两种情况都通知界面刷新 */
  setEnabled(id: string, enabled: boolean): { ok: boolean; error?: string } {
    try {
      this.store.setEnabled(id, enabled);
      if (!enabled) this.deps.evict(id);
      this.deps.notifyChanged();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 测试连接：用界面上填的内容，秘密留空时用已保存的；内嵌终端经服务器连接时字段从存储里取 */
  test(input: ConnectionInput): Promise<ConnTestResult> {
    const saved = input.id ? this.store.secretsOf(input.id) : {};
    return this.deps.testConnection(input, saved, {
      serverFields: id => this.store.get(id)?.fields,
      dbLogin: (fields, secrets) => this.deps.dbLogin(fields, secrets),
    });
  }

  /** SLS 项目列表（按所选连接的 AccessKey 查） */
  slsProjects(connId: string) {
    return this.deps.sls().projects(String(connId));
  }

  /** SLS 日志库列表；不给库名则取默认配置的那些 */
  slsLogstores(connId: string, project?: string) {
    return this.deps.sls().logstores(String(connId), project ? String(project) : undefined);
  }

  /** SLS 日志查询（connId 之外的参数原样透传，connId 统一转字符串） */
  slsQuery(req: SlsQueryReq) {
    return this.deps.sls().query({ ...req, connId: String(req.connId) });
  }
}
