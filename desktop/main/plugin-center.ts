import * as fs from "node:fs";
import * as path from "node:path";
import { PluginMarket } from "./plugins";
import { DbxBridge } from "./dbx";
import { DshPlugins } from "./dsh-host";
import { checkRepoUrl } from "./pluginrepos";
import { importGithubRepo, parseGithubUrl } from "./repo-import";
import { fetchReadme, mcpRawFromReadme } from "./recommend";
import { copySkillFiles, PLATFORM_IDS, PLATFORM_NAME, platformFound, scanLocalFolder, scanPlatform, type LocalScan, type PlatformId } from "./local-import";
import { applyInstall, applyUninstall, installedOf, parseMarketplace, partsText, type LocalPluginInfo, type MarketResult, type PlatformInfo, type PluginEntry, type PluginRepo, type ResourceItem, type ResourceScan } from "../shared/plugins";
import type { HarnessConfig } from "../../src/config";

/**
 * 插件市场与资源导入——从 backend.ts 渐进拆出的第十一块（M6 插件分区第二块）。
 * 管：插件商店列表（DBX 目录 + DSH + bundle 本地信息）、.dbxp 包与链接安装、Codex/Claude bundle 拆装、
 * 技能/MCP/规则/动作的扫描（GitHub/直链/本机/平台同步）与添加。存储在 PluginRepos/配置里，
 * 桥接在 DbxBridge/DshPlugins，本类只做编排；配置读写、技能落盘、插件宿主停机都用 Dep 注入。
 * （插件运行时 PluginHost 与 AI 工具注入仍在 Backend，下一块再拆。）
 */
export interface PluginCenterDeps {
  /** 数据 home */
  home: () => string;
  /** 技能目录（<home>/skills） */
  skillsDir: () => string;
  /** 配置文件路径（直接读原文改 bundle 安装记录走这条，不经过解析后的配置对象） */
  configFile: () => string;
  /** 当前完整配置（每次现读） */
  config: () => HarnessConfig;
  /** 保存配置文本（原子写在 Backend 那层） */
  saveConfig: (text: string) => { ok: boolean; error?: string };
  /** 写一份技能的 SKILL.md（落 SkillStore） */
  saveSkill: (req: { name: string; description: string; content: string }) => { ok: boolean; error?: string };
  /** 覆盖安装前先停掉插件后台程序（占着文件会装不进去），没建宿主时无操作 */
  stopPluginHost: () => Promise<void>;
  /** 已启用的插件仓库（建 DbxBridge 时取） */
  reposExtra: () => PluginRepo[];
}

export class PluginCenter {
  private market = new PluginMarket();
  private _dbx?: DbxBridge;
  private _dsh?: DshPlugins;
  private resourceEntries = new Map<string, PluginEntry>();
  private resourceScans = new Map<string, { at: number; entries: PluginEntry[]; skipped: string[] }>();
  /** 本机来源的技能：条目 key → 技能所在的本机文件夹（添加时把附带文件拷过来） */
  private localSkillDirs = new Map<string, string>();

  constructor(private deps: PluginCenterDeps) {}

  /** DBX 桥：目录拉取/安装/卸载/测试（懒建） */
  dbx(): DbxBridge {
    return (this._dbx ??= new DbxBridge(fetch, { repos: () => this.deps.reposExtra(), localDir: process.env.HARNESS_PLUGINS_DIR || path.join(this.deps.home(), "plugins"), catalogUrl: process.env.HARNESS_DBX_CATALOG || undefined, dataDir: process.env.HARNESS_DBX_DIR || undefined, mcp: process.env.HARNESS_DBX_MCP ? { command: process.env.HARNESS_DBX_MCP, args: [] } : undefined }));
  }

  /** DSH 插件：安装和运行（装在 <数据目录>/dsh，懒建） */
  dsh(): DshPlugins {
    return (this._dsh ??= new DshPlugins({ dir: process.env.HARNESS_DSH_DIR || path.join(this.deps.home(), "dsh"), consentFile: path.join(this.deps.home(), "dsh-consent.json") }));
  }

  /** 已建过才停（dispose 用：没建过就别为了停机先把桥建出来） */
  dshIfCreated(): DshPlugins | undefined {
    return this._dsh;
  }

  /** 直接读配置文件原文（bundle 安装记录要改原文对象再原子写回，不能用解析后的配置） */
  private readConfigObj(): Record<string, any> {
    return JSON.parse(fs.readFileSync(this.deps.configFile(), "utf8").replace(/^\uFEFF/, "") || "{}");
  }

  /** 从一个链接读插件包信息（安装前预览用） */
  async fetchUrl(url: string): Promise<{ ok: boolean; entries?: PluginEntry[]; skipped?: string[]; error?: string }> {
    try {
      return { ok: true, ...(await this.market.fetchPackage(url)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 装本地选的 / 拖进来的 .dbxp 包 */
  async installPackage(bytes: Uint8Array): Promise<{ ok: boolean; id?: string; name?: string; version?: string; error?: string }> {
    try {
      await this.deps.stopPluginHost(); // 覆盖安装时后台程序可能正占着文件
      return { ok: true, ...this.dbx().installPackage(Buffer.from(bytes)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 从链接装 .dbxp 包 */
  async installUrl(url: string): Promise<{ ok: boolean; id?: string; name?: string; version?: string; error?: string }> {
    try {
      await this.deps.stopPluginHost();
      return { ok: true, ...(await this.dbx().installUrl(url)) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** DBX 插件的本地目录（界面文件服务根） */
  pluginDir(): string {
    return this.dbx().pluginDir;
  }

  /** 插件商店：已启用的各个仓库里的插件（.dbxp），并带上本机 DBX 的情况。技能 / MCP / 规则 / 动作不是插件，在各自的设置页里管理 */
  async marketList(refresh = false): Promise<MarketResult> {
    const r: MarketResult = { entries: [], errors: [], dbx: this.dbx().info() };
    const rep = await this.dbx().catalogReport(refresh);
    r.entries = rep.entries;
    r.errors.push(...rep.errors);
    // 别家的插件（DSH、Codex、Claude）也放进「已安装」这张表里，界面不用分开处理
    r.dbx!.local = { ...r.dbx!.local, ...this.dsh().localInfo(), ...this.bundleLocalInfo() };
    return r;
  }

  /** 已装的插件包（Codex / Claude）：从配置里的安装记录读 */
  private bundleLocalInfo(): Record<string, LocalPluginInfo> {
    const out: Record<string, LocalPluginInfo> = {};
    let cfg: Record<string, any>;
    try {
      cfg = this.readConfigObj();
    } catch {
      return out;
    }
    const all = installedOf(cfg);
    for (const [id, rec] of Object.entries(all)) {
      if (rec.kind !== "bundle") continue;
      const parts = { skills: 0, mcp: 0, actions: 0, rules: 0 };
      for (const m of rec.members ?? []) {
        const k = all[m]?.kind;
        if (k === "skill") parts.skills++;
        else if (k === "mcp") parts.mcp++;
        else if (k === "action") parts.actions++;
        else if (k === "rule") parts.rules++;
      }
      out[id] = { version: rec.version ?? "", name: rec.name, ecosystem: rec.ecosystem, summary: `已装进本软件：${partsText(parts)}（可到对应的设置页里单独开关或删除）`, ui: false, backend: false, permissions: [], kinds: ["bundle"], tools: 0 };
    }
    return out;
  }

  /** 装一个 Codex / Claude 插件包：把里面的技能、MCP、动作、规则拆开写进本软件的配置 */
  async installBundle(id: string): Promise<{ version?: string; note?: string }> {
    const entry = await this.dbx().findEntry(id);
    if (!entry || entry.install.kind !== "bundle") throw new Error("插件目录里没有这个插件");
    const got = await this.dbx().loadItems(id);
    if (!got?.items.length) throw new Error(`这个插件包里没有本软件能用的内容（技能、MCP、命令、规则）${got?.notes.length ? `：${got.notes.slice(0, 2).join("；")}` : ""}`);
    const items = got.items;
    const cfg = this.readConfigObj();
    const prev = installedOf(cfg)[id];
    const members: string[] = [];
    const notes: string[] = [...got.notes];
    const skills: Array<{ it: PluginEntry }> = [];
    for (const it of items) {
      const ins = it.install;
      if (ins.kind === "dbx" || ins.kind === "dsh" || ins.kind === "bundle") continue;
      if (ins.kind === "skill" && !installedOf(cfg)[it.key] && fs.existsSync(path.join(this.deps.skillsDir(), ins.name))) {
        notes.push(`技能「${ins.name}」本地已有同名的，没覆盖`);
        continue;
      }
      applyInstall(cfg, it);
      members.push(it.key);
      if (ins.kind === "skill") skills.push({ it });
    }
    if (!members.length) throw new Error(notes.join("；") || "没有可以装的内容");
    // 更新：新版本里没有了的旧内容一并清掉
    for (const old of prev?.members ?? []) {
      if (members.includes(old)) continue;
      const r = applyUninstall(cfg, old);
      if (r?.kind === "skill") this.removeSkillDir(r.ref);
    }
    cfg.plugins.installed[id] = { kind: "bundle", name: entry.name, version: entry.version, ref: id, at: Date.now(), members, ecosystem: entry.ecosystem };
    const saved = this.deps.saveConfig(JSON.stringify(cfg, null, 2));
    if (!saved.ok) throw new Error(saved.error ?? "写入配置失败");
    for (const { it } of skills) {
      const ins = it.install as Extract<PluginEntry["install"], { kind: "skill" }>;
      const w = this.deps.saveSkill({ name: ins.name, description: ins.description, content: ins.content });
      if (!w.ok) throw new Error(w.error);
      const failed = await this.downloadSkillFiles(path.join(this.deps.skillsDir(), ins.name), ins.files ?? []);
      if (failed.length) notes.push(`技能「${ins.name}」有 ${failed.length} 个附带文件没下载下来`);
    }
    return { version: entry.version, note: notes.length ? notes.join("；") : undefined };
  }

  /** 删一个技能文件夹（只允许删技能目录之下的，防名字里带穿越把别处删了） */
  private removeSkillDir(name: string): void {
    const root = path.resolve(this.deps.skillsDir());
    const dir = path.resolve(root, name);
    if (dir.startsWith(root + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
  }

  /** 卸一个 Codex / Claude 插件包：把拆开装的每一项都撤回并删掉安装记录 */
  uninstallBundle(id: string): boolean {
    const cfg = this.readConfigObj();
    const rec = installedOf(cfg)[id];
    if (!rec || rec.kind !== "bundle") return false;
    for (const m of rec.members ?? []) {
      const r = applyUninstall(cfg, m);
      if (r?.kind === "skill") this.removeSkillDir(r.ref);
    }
    delete cfg.plugins.installed[id];
    const saved = this.deps.saveConfig(JSON.stringify(cfg, null, 2));
    if (!saved.ok) throw new Error(saved.error ?? "写入配置失败");
    return true;
  }

  /** 这一项现在是不是还在配置里（用户在页面里删掉后，安装记录还在，所以要看实际有没有） */
  private resourcePresent(cfg: Record<string, any>, rec: { kind: string; ref: string }): boolean {
    if (rec.kind === "mcp") return !!cfg.mcpServers?.[rec.ref];
    if (rec.kind === "action") return (cfg.actions ?? []).some((a: any) => a.id === rec.ref);
    if (rec.kind === "rule") return (cfg.rules?.items ?? []).some((r: any) => r.id === rec.ref);
    return fs.existsSync(path.join(this.deps.skillsDir(), rec.ref));
  }

  /** 把扫描到的条目转成界面资源项并登记（key → 条目，供添加时取）；已安装的标 added（以实际配置为准） */
  private toResourceItems(entries: PluginEntry[]): ResourceItem[] {
    const cfg = this.readConfigObj();
    const out: ResourceItem[] = [];
    for (const e of entries) {
      if (e.kind === "dbx" || e.kind === "dsh" || e.kind === "bundle") continue;
      this.resourceEntries.set(e.key, e);
      const rec = installedOf(cfg)[e.key];
      out.push({
        key: e.key,
        kind: e.kind,
        name: e.name,
        description: e.description,
        author: e.author,
        tags: e.tags,
        source: e.source,
        homepage: e.homepage,
        note: e.install.kind === "mcp" ? e.install.note : undefined,
        added: !!rec && this.resourcePresent(cfg, rec),
      });
    }
    return out;
  }

  /** 从 GitHub 仓库（链接或 owner/repo）或资源文件的直链里找技能 / MCP / 动作 / 规则；一次扫描的结果缓存 10 分钟 */
  async resourceScan(input: string, kind?: string): Promise<ResourceScan> {
    try {
      const raw = String(input ?? "").trim();
      if (!raw) return { ok: false, error: "请填 GitHub 仓库链接（或 owner/repo）" };
      const cacheKey = kind === "mcp" ? `${raw}|mcp` : raw;
      const hit = this.resourceScans.get(cacheKey);
      if (hit && Date.now() - hit.at < 10 * 60_000) return { ok: true, items: this.toResourceItems(hit.entries), skipped: hit.skipped };
      const gh = parseGithubUrl(raw);
      let got: { entries: PluginEntry[]; skipped: string[] };
      if (gh) {
        const name = `${gh.owner}/${gh.repo}${gh.dir ? `/${gh.dir}` : ""}`;
        let found: { entries: PluginEntry[]; skipped: string[] } | undefined;
        let failure: unknown;
        try {
          found = await importGithubRepo(fetch, gh, name, () => {
            throw new Error("这是 DBX 插件目录，里面是插件不是技能 / MCP，请到「插件中心 → 设置 → 插件仓库」里添加");
          });
        } catch (e) {
          failure = e;
        }
        // 大多数 MCP 项目没有 .mcp.json，只在 README 里贴一段配置：找 MCP 时再看一眼 README
        if (kind === "mcp" && !gh.dir && !found?.entries.some(e => e.kind === "mcp")) {
          try {
            const md = await fetchReadme(fetch, `${gh.owner}/${gh.repo}`);
            const extra = parseMarketplace(mcpRawFromReadme(gh.owner, gh.repo, md), name).entries;
            if (extra.length) {
              found = { entries: [...(found?.entries ?? []), ...extra], skipped: found?.skipped ?? [] };
              failure = undefined;
            }
          } catch {
            /* README 读不到就按原来的结果走 */
          }
        }
        if (!found) throw failure;
        got = found;
      } else {
        const url = checkRepoUrl(raw);
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (text.length > 2_000_000) throw new Error("文件太大（超过 2MB）");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error("这个地址返回的不是 JSON 文件。请填 GitHub 仓库链接，或资源文件本身的直链");
        }
        const host = new URL(url).host;
        const p = parseMarketplace(json, host);
        got = { entries: p.entries, skipped: p.skipped };
      }
      this.resourceScans.set(cacheKey, { at: Date.now(), ...got });
      return { ok: true, items: this.toResourceItems(got.entries), skipped: got.skipped };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 把一次本机扫描结果转成资源项，并记下每个技能条目对应的本机文件夹（添加时拷附带文件用） */
  private fromLocal(scan: LocalScan, source: string): ResourceScan {
    const p = parseMarketplace(scan.raw, source);
    for (const e of p.entries) {
      const dir = scan.skillDirs.get(e.id);
      if (dir) this.localSkillDirs.set(e.key, dir);
    }
    return { ok: true, items: this.toResourceItems(p.entries), skipped: [...scan.notes, ...p.skipped] };
  }

  /** 「加载」：用户选一个本机文件夹，在里面找技能 / MCP / 动作 / 规则 */
  async resourceScanLocal(dir: string): Promise<ResourceScan> {
    try {
      const d = String(dir ?? "").trim();
      if (!d) return { ok: false, error: "请选择一个文件夹" };
      return this.fromLocal(await scanLocalFolder(d), `本机:${d}`);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 「设置 → 模型」里添加过账号的平台（Cursor / Claude Code / Codex） */
  private configuredPlatforms(): Set<PlatformId> {
    const out = new Set<PlatformId>();
    for (const c of Object.values(this.deps.config().providers) as any[]) {
      if (c?.type === "cursor-sdk") out.add("cursor");
      else if (c?.type === "cli") {
        const cmd = String(c.command ?? "").toLowerCase();
        if (c.preset === "codex" || /codex/.test(cmd)) out.add("codex");
        else if (c.preset === "claude-code" || /claude/.test(cmd)) out.add("claude");
        else if (c.preset === "cursor-cli" || /cursor/.test(cmd)) out.add("cursor");
      }
    }
    return out;
  }

  /** 「同步」能选的平台：哪些添加过账号、本机上有没有它的目录 */
  resourceSyncPlatforms(): PlatformInfo[] {
    const have = this.configuredPlatforms();
    return PLATFORM_IDS.map(id => ({ id, name: PLATFORM_NAME[id], configured: have.has(id), found: platformFound(id) }));
  }

  /** 「同步」：列出这个平台在本机已经有的技能 / MCP / 动作 / 规则，让用户挑着同步过来 */
  async resourceSyncScan(id: string): Promise<ResourceScan> {
    try {
      if (!(PLATFORM_IDS as string[]).includes(id)) return { ok: false, error: "不认识这个平台" };
      return this.fromLocal(await scanPlatform(id as PlatformId), `同步:${PLATFORM_NAME[id as PlatformId]}`);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 添加一项推荐 / 导入的技能、MCP、动作、规则：写进本软件的配置（技能同时写 SKILL.md 与附带文件） */
  async resourceAdd(key: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const entry = this.resourceEntries.get(key);
      if (!entry) return { ok: false, error: "找不到这一项了，请重新扫描一次" };
      if (entry.install.kind === "dbx" || entry.install.kind === "dsh" || entry.install.kind === "bundle") return { ok: false, error: "这是插件，请到插件中心安装" };
      const cfg = this.readConfigObj();
      const ins = entry.install;
      if (ins.kind === "skill" && !installedOf(cfg)[key] && fs.existsSync(path.join(this.deps.skillsDir(), ins.name))) {
        return { ok: false, error: `已经有一个叫「${ins.name}」的技能了，先把它删掉或改名，免得被覆盖` };
      }
      applyInstall(cfg, entry);
      const saved = this.deps.saveConfig(JSON.stringify(cfg, null, 2));
      if (!saved.ok) return { ok: false, error: saved.error ?? "写入配置失败" };
      if (ins.kind === "skill") {
        const w = this.deps.saveSkill({ name: ins.name, description: ins.description, content: ins.content });
        if (!w.ok) return { ok: false, error: w.error };
        const localDir = this.localSkillDirs.get(key);
        const skipped = localDir ? copySkillFiles(localDir, path.join(this.deps.skillsDir(), ins.name)) : await this.downloadSkillFiles(path.join(this.deps.skillsDir(), ins.name), ins.files ?? []);
        if (skipped.length) return { ok: true, error: `技能已添加，但有 ${skipped.length} 个附带文件没${localDir ? "拷" : "下载"}过来：${skipped.slice(0, 3).join("、")}` };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 把技能文件夹里的附带文件（脚本、参考资料）下载到技能目录；返回没下下来的文件。每个最大 1MB，总共最多 8MB */
  private async downloadSkillFiles(dir: string, files: Array<{ path: string; url: string }>): Promise<string[]> {
    const failed: string[] = [];
    let total = 0;
    const root = path.resolve(dir);
    for (const f of files) {
      try {
        const target = path.resolve(root, f.path);
        if (!target.startsWith(root + path.sep)) throw new Error("路径不安全");
        let res = await fetch(f.url, { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
        if (!res?.ok) {
          // raw.githubusercontent.com 连不上时换 jsDelivr 的镜像：raw.../owner/repo/ref/path → cdn.jsdelivr.net/gh/owner/repo@ref/path
          const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(f.url);
          res = m ? await fetch(`https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`, { signal: AbortSignal.timeout(20_000) }) : res;
        }
        if (!res?.ok) throw new Error(`HTTP ${res?.status ?? "连不上"}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1_000_000 || (total += buf.length) > 8_000_000) throw new Error("文件太大");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
      } catch {
        failed.push(f.path);
      }
    }
    return failed;
  }
}
