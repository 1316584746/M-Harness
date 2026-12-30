import { useCallback, useEffect, useRef, useState } from "react";
import type { BranchInfoDTO } from "../../../shared/api";
import { api } from "../api";
import { Icon } from "./Icon";

/** 界面侧超时兜底：后台调用迟迟不回（主进程/网络卡住）时不要让按钮永远转圈——到时按失败处理并告诉用户 */
const timeoutNull = <T,>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), ms))]);

/**
 * 聊天输入框里的分支选择：工作区是 Git 仓库时显示当前分支，点开可以切到别的分支（git switch）。
 * 不是仓库就不显示；切换失败（比如未提交的改动和目标分支冲突）把 git 的原因原样显示出来，不会强切。
 * refreshKey 变化时重新读（一轮对话结束后，AI 可能自己切过分支）。
 */
export function BranchPicker({ dir, disabled, refreshKey, compact, down, initial, onSwitched }: { dir: string; disabled?: boolean; refreshKey?: unknown; /** compact 时，信息读到之前先显示的分支名 */ initial?: string; /** 做成小标签的样子（放在仓库标签里） */ compact?: boolean; /** 菜单向下展开（放在页面上方时用） */ down?: boolean; /** 切换成功后通知外面刷新 */ onSwitched?: (branch: string) => void }) {
  const [info, setInfo] = useState<BranchInfoDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await timeoutNull(api.branchInfo(dir).catch(() => null), 20_000);
    setInfo(r);
  }, [dir]);

  useEffect(() => setInfo(null), [dir]); // 换了仓库才清空；只是刷新时保留旧信息，免得标签闪一下
  useEffect(() => {
    setOpen(false);
    setErr("");
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!open) return;
    void load(); // 打开时再读一遍，命令行里新建 / 切换的分支马上能看到
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open, load]);

  // 还没读到信息时，小标签先用外面给的分支名占位，免得标签里的分支名晚一拍才冒出来
  if (!info && compact && initial) return <span className="repo-branch-btn static" data-testid="task-repo-branch"><span>{initial}</span></span>;
  if (!info?.isRepo) return null;

  const pick = async (b: string) => {
    // 同一分支不能同时检出到两个目录（参照 Flowship）：已经别的工作区 / 原仓检出的置灰并说明去处
    const elsewhere = info.checkedOut?.[b];
    if (elsewhere) return setErr(`分支 ${b} 已在另一个工作区检出（${elsewhere}），同一分支不能同时检出到两个目录。请先在那个目录里切走，或直接在那个目录里工作。`);
    if (b === info.current) return setOpen(false);
    setBusy(true);
    setErr("");
    const r = (await timeoutNull(api.switchBranch(dir, b).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }) as { ok: boolean; error?: string }), 90_000)) ?? { ok: false, error: "切换超时：后台长时间没响应（可能 git 卡住），请稍后重试；反复出现请重启应用" };
    setBusy(false);
    if (!r.ok) {
      const e = r.error ?? "切换失败";
      return setErr(e.includes("already") || e.includes("checked out") ? `${e}（可能这个分支已经在别的工作区检出了）` : e);
    }
    setOpen(false);
    setQ("");
    await load();
    onSwitched?.(b);
  };

  const fetchLatest = async () => {
    setFetching(true);
    setErr("");
    const r = (await timeoutNull(api.fetchRepo(dir).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) })), 150_000)) ?? { ok: false, error: "拉取超时：后台长时间没响应，请稍后重试" };
    setFetching(false);
    if (!r.ok) return setErr(`拉取最新分支失败：${r.error ?? "未知原因"}`);
    await load();
  };

  const k = q.trim().toLowerCase();
  const match = (b: string) => !k || b.toLowerCase().includes(k);
  const local = info.local.filter(match);
  const remote = info.remote.filter(match);

  return (
    <div className="picker" ref={box}>
      <button
        type="button"
        className={compact ? `repo-branch-btn${open ? " on" : ""}` : `chipbtn ${open ? "on" : ""}`}
        data-testid={compact ? "task-repo-branch" : "branch-trigger"}
        disabled={disabled || busy}
        onClick={() => (setOpen(!open), setErr(""))}
        title={disabled ? "agent 运行中、停下才能切分支" : `当前分支${info.dirty ? "（有未提交的改动）" : ""}；点开切换分支`}
      >
        {!compact && <Icon name="branch" size={14} />}
        <span>{info.current ?? "游离 HEAD"}</span>
        {info.dirty && !compact && <span className="branch-dirty" title="有未提交的改动" />}
        <Icon name="down" size={compact ? 10 : 13} />
      </button>
      {open && (
        <div className={`menu branch-menu${down ? " down" : ""}`} data-testid="branch-menu">
          <input className="input branch-search" autoFocus placeholder="搜索分支…" value={q} onChange={e => setQ(e.target.value)} data-testid="branch-search" />
          {err && (
            <div className="inline-warn branch-err" data-testid="branch-error">
              {err}
            </div>
          )}
          <div className="branch-list">
            {local.length > 0 && <div className="menu-title">本地分支</div>}
            {local.map(b => {
              const elsewhere = info.checkedOut?.[b];
              return (
                <button
                  key={b}
                  type="button"
                  className={`menu-item ${b === info.current ? "sel" : ""}`}
                  data-testid={`branch-${b}`}
                  disabled={busy || !!elsewhere}
                  title={elsewhere ? `分支 ${b} 已在另一个工作树检出（${elsewhere}），同一分支不能同时检出到两个目录。请先在那个目录里切走，或直接在那个目录里工作。` : undefined}
                  onClick={() => void pick(b)}
                >
                  <Icon name="branch" size={15} />
                  <span className="menu-main">
                    <span className="menu-name">{b}</span>
                    {elsewhere && <span className="menu-desc">已在 {elsewhere} 检出（同一分支不能同时检出到两处）</span>}
                  </span>
                  {b === info.current && <Icon name="check" size={15} />}
                </button>
              );
            })}
            {remote.length > 0 && <div className="menu-title">远端分支（切换时自动建本地分支）</div>}
            {remote.map(b => (
              <button key={`r:${b}`} type="button" className="menu-item" data-testid={`branch-remote-${b}`} disabled={busy} onClick={() => void pick(b)}>
                <Icon name="branch" size={15} />
                <span className="menu-main">
                  <span className="menu-name">{b}</span>
                </span>
              </button>
            ))}
            {local.length + remote.length === 0 && <div className="menu-title">没有匹配的分支</div>}
          </div>
          <div className="branch-foot">
            <button type="button" className="btn sm" data-testid="branch-fetch" disabled={fetching || busy} onClick={() => void fetchLatest()} title="git fetch --prune origin，把远端新分支 / 新提交拉下来">
              {fetching ? "正在拉取…" : "拉取最新分支"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
