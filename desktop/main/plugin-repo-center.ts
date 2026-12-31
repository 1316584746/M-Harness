import { checkRepoUrl, PluginRepos, seedRepos } from "./pluginrepos";
import type { PluginEntry, PluginRepo } from "../shared/plugins";

/**
 * 插件仓库（官方 + DBX + 用户添加的第三方）——从 backend.ts 渐进拆出的第九块（M6 插件分区第一块）。
 * 存储本身在 PluginRepos（加密落盘在数据目录），本类只管桌面侧编排：首次访问时按当前环境预置种子仓库、
 * 列表/添加/删除/启停的错误口径、测试一个仓库地址（真读一次目录，不保存）。预置与目录 URL 都用回调现取，
 * 测试里可用环境变量关掉预置（不联网），口径和拆出前一致。
 */
export interface PluginRepoCenterDeps {
  /** 存储文件（如 <home>/plugin-repos.json） */
  file: () => string;
  /** DBX 目录种子地址 */
  dbxCatalogUrl: () => string;
  /** 官方仓库种子地址；null = 不预置 */
  officialRepoUrl: () => string | null;
  /** 真读一次某仓库的插件目录（测试连接用），回 entries/skipped */
  testRepo: (repo: PluginRepo) => Promise<{ entries: PluginEntry[]; skipped: string[] }>;
}

export class PluginRepoCenter {
  private repos?: PluginRepos;

  constructor(private deps: PluginRepoCenterDeps) {}

  /** 存储本体（懒建：首次访问时按当前环境预置官方 + DBX 种子仓库，之后和别的仓库一样可停用/删除） */
  store(): PluginRepos {
    return (this.repos ??= new PluginRepos(this.deps.file(), seedRepos(this.deps.dbxCatalogUrl(), this.deps.officialRepoUrl())));
  }

  /** 全部插件仓库列表 */
  list(): PluginRepo[] {
    return this.store().list();
  }

  /** 添加一个仓库源（地址不合法/重复由存储层拒），失败返回明确错误（不抛） */
  add(input: { id?: string; name?: string; url: string }): { ok: boolean; error?: string } {
    try {
      this.store().add(input);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 测试一个仓库地址：真的去读一次它的插件目录（不保存、不进缓存），成功给出插件数和几个名字，失败给原因 */
  async test(input: { name?: string; url: string }): Promise<{ ok: boolean; count?: number; names?: string[]; error?: string }> {
    try {
      const url = checkRepoUrl(String(input.url ?? ""));
      const got = await this.deps.testRepo({ id: "test", name: String(input.name ?? "").trim() || "测试", url, enabled: true });
      return { ok: true, count: got.entries.length, names: got.entries.slice(0, 5).map(e => e.name) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 删除一个仓库源；没有这个 id 返回明确错误 */
  remove(id: string): { ok: boolean; error?: string } {
    try {
      return this.store().remove(id) ? { ok: true } : { ok: false, error: "没有这个仓库" };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 启停一个仓库源（停用后市场不再拉它） */
  setEnabled(id: string, enabled: boolean): { ok: boolean; error?: string } {
    try {
      this.store().setEnabled(id, enabled);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
