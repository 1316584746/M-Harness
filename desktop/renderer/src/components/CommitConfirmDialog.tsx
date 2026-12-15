import { useEffect, useState } from "react";
import { Icon } from "./Icon";

export interface CommitDraft {
  name: string;
  dir: string;
  branch?: string;
  files: Array<{ path: string; status: string }>;
  /** 提交说明（可改） */
  message: string;
}

/**
 * 联调 / 提测开始前的「先提交」确认框：工作区还有没提交的改动时，先把要提交的文件和提交说明给用户看一遍，
 * 点确认后由应用直接 commit（不靠 AI 弹卡片），再启动这一步（推分支 / 合流 / 建 MR）。
 */
export function CommitConfirmDialog({
  stepName,
  repos,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  stepName: string;
  repos: CommitDraft[];
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: (items: Array<{ dir: string; message: string; files: string[] }>) => void;
}) {
  const [msgs, setMsgs] = useState<Record<string, string>>(() => Object.fromEntries(repos.map(r => [r.dir, r.message])));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onCancel, busy]);

  const ready = repos.every(r => (msgs[r.dir] ?? "").trim().length > 0);
  const total = repos.reduce((n, r) => n + r.files.length, 0);

  return (
    <div className="modal-mask" data-testid="commit-confirm-dialog" onMouseDown={e => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="modal cx-modal" role="dialog" aria-label={`先提交未提交的改动`}>
        <div className="cx-head">
          <div>
            <h3>先提交这些改动，再{stepName}</h3>
            <div className="cx-sub">
              工作区还有 {total} 个文件没提交。确认后应用会先按下面的说明直接提交（只提交列出的文件），然后才开始「{stepName}」；点取消则什么都不做。
            </div>
          </div>
          <button className="cx-x" onClick={onCancel} disabled={busy} aria-label="关闭">
            <Icon name="x" size={16} />
          </button>
        </div>

        {repos.map(r => (
          <div className="if-field" key={r.dir} data-testid="commit-repo">
            <label className="cx-label">
              {r.name} <span className="adv-opt">（{r.branch || "未知分支"} · {r.files.length} 个文件）</span>
            </label>
            <ul className="cc-files" data-testid="commit-files">
              {r.files.slice(0, 20).map(f => (
                <li key={f.path}>
                  <code className="cc-status">{f.status}</code> {f.path}
                </li>
              ))}
              {r.files.length > 20 && <li className="adv-opt">… 还有 {r.files.length - 20} 个</li>}
            </ul>
            <textarea
              className="cx-input ad-area"
              rows={2}
              value={msgs[r.dir] ?? ""}
              disabled={busy}
              onChange={e => setMsgs(m => ({ ...m, [r.dir]: e.target.value }))}
              placeholder="提交说明（conventional commit 风格，如 feat(scheduling): …）"
              data-testid="commit-message"
            />
          </div>
        ))}

        {error && <div className="if-hint" style={{ color: "var(--bad)" }} data-testid="commit-error">{error}</div>}

        <div className="if-foot">
          <button className="if-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            className="if-btn primary"
            disabled={busy || !ready}
            data-testid="commit-go"
            onClick={() => onConfirm(repos.map(r => ({ dir: r.dir, message: (msgs[r.dir] ?? "").trim(), files: r.files.map(f => f.path) })))}
          >
            {busy ? "正在提交…" : "提交并继续 →"}
          </button>
        </div>
      </div>
    </div>
  );
}
