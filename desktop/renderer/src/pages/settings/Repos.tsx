import { useCallback, useEffect, useState } from "react";
import type { AppState, RepoInfo } from "../../../../shared/api";
import { api } from "../../api";
import { Icon } from "../../components/Icon";
import { Req, useRequired } from "../../components/Required";
import { useConfigEditor } from "../../lib/configEdit";
import { branchTemplateIssues, DEFAULT_BRANCH_TEMPLATE } from "../../../../../src/tools/branch-template";
import { GitHosts } from "./GitHosts";
import { Switch } from "./Projects";
import { RepoBranches } from "./RepoBranches";

const PLATFORM: Record<string, string> = { github: "GitHub", gitlab: "GitLab", gitee: "Gitee", codeup: "云效 Codeup", other: "远程仓库", local: "本地" };

function repoNameFromUrl(url: string): string {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/i, "").replace(/[^\w.-]/g, "") || "repo";
}

export function Repos({ state, onChanged, onUse }: { state: AppState; onChanged: () => void; onUse: (path: string) => void }) {
  const ed = useConfigEditor(state, onChanged);
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [adding, setAdding] = useState<"" | "clone">("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [dirName, setDirName] = useState("");
  const [manual, setManual] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const req = useRequired();
  // 全局默认的分支命名模板（参考 Flowship）：单仓可在下面各自覆盖
  const savedTpl = String((ed.cfg as any)?.branchTemplate ?? "");
  const [tpl, setTpl] = useState(savedTpl);
  useEffect(() => setTpl(savedTpl), [savedTpl]);
  const tplIssues = tpl.trim() ? branchTemplateIssues(tpl.trim()) : [];
  // 新任务默认使用 worktree（默认开）：写 false 才存进配置
  const isoDefault = (ed.cfg as any)?.isolateWorktreeDefault !== false;
  const toggleIso = async (on: boolean) => {
    const r = await ed.update(c => {
      if (on) delete (c as any).isolateWorktreeDefault;
      else (c as any).isolateWorktreeDefault = false;
    });
    setMsg(r.ok ? { ok: true, text: on ? "已开启：新任务默认用隔离工作区" : "已关闭：新任务默认直接在原仓库当前分支运行" } : { ok: false, text: r.error ?? "保存失败" });
  };
  const saveTpl = async () => {
    if (tplIssues.length) return setMsg({ ok: false, text: `分支模板里有不认识的占位符：${tplIssues.join("、")}。可用：{storyId} {taskTitle} {username} {date:yyyyMMdd}` });
    const r = await ed.update(c => {
      if (tpl.trim()) (c as any).branchTemplate = tpl.trim();
      else delete (c as any).branchTemplate;
    });
    setMsg(r.ok ? { ok: true, text: "已保存分支命名模板" } : { ok: false, text: r.error ?? "保存失败" });
  };

  const refresh = useCallback(() => void api.listRepos().then(setRepos), []);
  const sig = JSON.stringify(ed.cfg?.repos ?? {});
  useEffect(refresh, [refresh, sig]);

  const register = async (root: string, info: { name?: string; url?: string; branch?: string; platform?: string }) => {
    const existing = Object.entries(ed.cfg?.repos ?? {}).find(([, r]) => (r as any).path?.toLowerCase() === root.toLowerCase());
    if (existing) return setMsg({ ok: false, text: `这个仓库已经登记为「${existing[0]}」` });
    let name = (info.name ?? "repo").replace(/[^\w.-]/g, "") || "repo";
    const taken = new Set(Object.keys(ed.cfg?.repos ?? {}));
    for (let i = 2; taken.has(name); i++) name = `${info.name}-${i}`;
    const r = await ed.update(c => {
      c.repos ??= {};
      c.repos[name] = { path: root, ...(info.url ? { url: info.url } : {}), ...(info.platform ? { platform: info.platform } : {}) };
    });
    setMsg(r.ok ? { ok: true, text: `已添加「${name}」` } : { ok: false, text: r.error ?? "保存失败" });
  };

  const addPath = async (dir: string) => {
    setBusy(true);
    const r = await api.inspectRepo(dir);
    if (!r.ok) setMsg({ ok: false, text: r.error ?? "不是 Git 仓库" });
    else {
      await register(r.root!, r);
      setManual(false);
      setManualPath("");
    }
    setBusy(false);
  };

  /** 选一个已经在本机的 Git 仓库文件夹 */
  const addLocal = async () => {
    setMsg(null);
    const dir = await api.pickFolder("选择一个 Git 仓库所在的文件夹");
    if (dir) await addPath(dir);
  };

  /** 只读 / 脚本仓：开关一拨就存 */
  const setFlag = async (name: string, key: "readOnly" | "scriptRepo", on: boolean) => {
    const r = await ed.update(c => {
      const repo = c.repos?.[name];
      if (!repo) return;
      if (on) repo[key] = true;
      else delete repo[key];
    });
    if (!r.ok) setMsg({ ok: false, text: r.error ?? "保存失败" });
  };

  const chooseParent = async () => {
    const d = await api.pickFolder("选择克隆到哪个文件夹下");
    if (d) (setParent(d), req.clear("parent"));
  };

  const clone = async () => {
    setMsg(null);
    const miss = req.check([
      { key: "url", label: "仓库地址", ok: !!url.trim() },
      { key: "parent", label: "克隆到", ok: !!parent },
    ]);
    if (miss) return setMsg({ ok: false, text: miss });
    const name = dirName.trim() || repoNameFromUrl(url);
    setBusy(true);
    setMsg({ ok: true, text: "正在克隆，大仓库可能需要几分钟…" });
    const r = await api.cloneRepo(url.trim(), parent, name);
    if (!r.ok) {
      setMsg({ ok: false, text: r.error ?? "克隆失败" });
    } else {
      const info = await api.inspectRepo(r.path!);
      await register(r.path!, info.ok ? info : { name, url: url.trim() });
      setAdding("");
      setUrl("");
      setDirName("");
    }
    setBusy(false);
  };

  const remove = async (name: string) => {
    if (!confirm(`移除仓库「${name}」？（只是取消登记，不会删除本地文件）`)) return;
    await ed.update(c => void delete c.repos?.[name]);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>代码仓库</h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" data-testid="repo-clone-open" onClick={() => setAdding(adding ? "" : "clone")} disabled={busy}>
            <Icon name="plus" size={14} /> 克隆
          </button>
        </div>
      </div>

      <div className="pcard">
        <div className="pcard-head">
          <div className="pcard-name">默认分支命名模板</div>
        </div>
        <div className="field">
          <div className="field-hint">
            新任务给仓库建开发分支时用；单个仓库可以在下面各自覆盖。可用占位符：{"{storyId}"}（需求工作项 id）、{"{taskTitle}"}（任务名）、{"{username}"}、{"{date:yyyyMMdd}"}；同一需求多仓会用同一个分支名。留空用默认 {DEFAULT_BRANCH_TEMPLATE}
          </div>
          <input className="input mono" data-testid="branch-template-global" value={tpl} placeholder={DEFAULT_BRANCH_TEMPLATE} spellCheck={false} onChange={e => (setTpl(e.target.value), setMsg(null))} />
          {tplIssues.length > 0 && <div className="inline-warn">不认识的占位符：{tplIssues.join("、")}</div>}
        </div>
        <div className="pcard-actions">
          <button className="btn primary sm" data-testid="branch-template-save" disabled={tpl === savedTpl} onClick={saveTpl}>
            保存
          </button>
        </div>
      </div>

      <div className="pcard" data-testid="isolate-worktree-card">
        <div className="pcard-head">
          <div className="pcard-name">新任务默认使用 worktree</div>
          <span className="spacer" />
          <Switch on={isoDefault} onChange={v => void toggleIso(v)} testid="isolate-worktree-default" />
        </div>
        <div className="field">
          <div className="field-hint">
            worktree = 隔离工作区、任务改动不影响原仓库（任务自己的目录 + 开发分支，默认开）；关掉后新任务默认直接在原仓库当前分支运行（和 IDE 打开的是同一份）。已有的任务不受这个开关影响、保持创建时的运行方式；需要改单个任务时，在任务页仓库行点「隔离工作区 / 原仓共用」切换。
          </div>
        </div>
      </div>

      {adding === "clone" && (
        <div className="pcard add">
          <div className="pcard-head">
            <div className="pcard-name">克隆仓库</div>
          </div>
          <div className="field">
            <div className="field-label">
              仓库地址
              <Req />
            </div>
            <div className="field-hint">https://… 或 git@host:group/name.git</div>
            <input className={req.cls("url", "input mono")} data-req="url" value={url} placeholder="https://github.com/org/repo.git" onChange={e => (setUrl(e.target.value), req.clear("url"))} />
          </div>
          <div className="grid2">
            <div className="field">
              <div className="field-label">
                克隆到
                <Req />
              </div>
              <div className="inputrow">
                <input className={req.cls("parent", "input mono")} data-req="parent" readOnly value={parent} placeholder="选择文件夹" onClick={chooseParent} />
                <button className="btn" onClick={chooseParent}>
                  选择
                </button>
              </div>
            </div>
            <div className="field">
              <div className="field-label">目录名</div>
              <input className="input mono" value={dirName} placeholder={url ? repoNameFromUrl(url) : "默认取仓库名"} onChange={e => setDirName(e.target.value)} />
            </div>
          </div>
          <div className="pcard-actions">
            <button className="btn primary sm" data-testid="repo-clone-run" onClick={clone} disabled={busy}>
              {busy ? "克隆中…" : "开始克隆"}
            </button>
            <button className="btn sm" onClick={() => setAdding("")} disabled={busy}>
              取消
            </button>
          </div>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <GitHosts state={state} onChanged={onChanged} />
      </div>

      {msg && <div className={msg.ok ? "inline-ok" : "inline-warn"} style={{ marginTop: 12 }}>{msg.text}</div>}

      <div className="pcard repos-card" data-testid="repo-list">
        <div className="pcard-head">
          <div className="pcard-name">仓库</div>
        </div>

        {repos && !repos.length && <div className="repo-empty">还没有登记仓库。选一个本机已有的仓库文件夹，或点右上角「克隆」把远程仓库拉到本地。</div>}

        {repos?.map(r => (
          <div key={r.name} className="repo-box" data-testid={`repo-card-${r.name}`}>
            <div className="repo-top">
              <input className="input repo-name" value={r.name} readOnly title="名字用来关联任务，不能改" />
              <code className="path repo-path" title={r.path}>
                {r.path}
              </code>
              <span className="spacer" />
              <label className="repo-sw" title="只读：AI 不会用 git_write 改这个仓库">
                只读
                <Switch on={!!ed.cfg?.repos?.[r.name]?.readOnly} onChange={v => void setFlag(r.name, "readOnly", v)} testid={`repo-readonly-${r.name}`} />
              </label>
              <label className="repo-sw" title="脚本仓：只放脚本 / 工具，不是业务代码仓库">
                脚本仓
                <Switch on={!!ed.cfg?.repos?.[r.name]?.scriptRepo} onChange={v => void setFlag(r.name, "scriptRepo", v)} testid={`repo-script-${r.name}`} />
              </label>
              <button className="icon-btn sm" onClick={() => void remove(r.name)} title="移除">
                <Icon name="trash" size={14} />
              </button>
            </div>
            <RepoBranches name={r.name} dir={r.path} saved={ed.cfg?.repos?.[r.name]} update={ed.update} />
            <div className="repo-status">
              {r.platform && <span className="tag">{PLATFORM[r.platform] ?? r.platform}</span>}
              {r.status.error ? (
                <span className="chip bad">{r.status.error}</span>
              ) : (
                <>
                  <span className="chip">
                    <Icon name="spark" size={11} /> {r.status.branch ?? "游离 HEAD"}
                  </span>
                  {r.status.changed > 0 ? <span className="chip warn">{r.status.changed} 处未提交</span> : <span className="chip ok">干净</span>}
                  {(r.status.ahead > 0 || r.status.behind > 0) && (
                    <span className="chip">
                      ↑{r.status.ahead} ↓{r.status.behind}
                    </span>
                  )}
                </>
              )}
              <span className="spacer" />
              <button className="btn sm" data-testid={`repo-use-${r.name}`} disabled={!!r.status.error} onClick={() => onUse(r.path)}>
                <Icon name="chat" size={13} /> 在新对话中使用
              </button>
            </div>
            {(r.url || r.status.last) && (
              <div className="muted repo-last" title={[r.url, r.status.last && `最近提交：${r.status.last}`].filter(Boolean).join("\n")}>
                {[r.url, r.status.last && `最近提交：${r.status.last}`].filter(Boolean).join("　·　")}
              </div>
            )}
          </div>
        ))}

        {manual && (
          <div className="repo-manual">
            <input className="input mono" data-testid="repo-manual-path" autoFocus value={manualPath} placeholder="仓库所在的完整路径，如 D:\code\my-repo" spellCheck={false} onChange={e => setManualPath(e.target.value)} onKeyDown={e => e.key === "Enter" && manualPath.trim() && void addPath(manualPath.trim())} />
            <button className="btn primary sm" data-testid="repo-manual-add" disabled={busy || !manualPath.trim()} onClick={() => void addPath(manualPath.trim())}>
              添加
            </button>
            <button className="btn sm" onClick={() => (setManual(false), setManualPath(""))}>
              取消
            </button>
          </div>
        )}

        <div className="repo-adds">
          <button className="btn" data-testid="repo-add-local" onClick={addLocal} disabled={busy}>
            <Icon name="folder" size={14} /> 选择文件夹
          </button>
          <button className="btn ghost" data-testid="repo-add-manual" onClick={() => setManual(m => !m)} disabled={busy}>
            <Icon name="plus" size={14} /> 手填路径
          </button>
        </div>
      </div>
    </div>
  );
}
