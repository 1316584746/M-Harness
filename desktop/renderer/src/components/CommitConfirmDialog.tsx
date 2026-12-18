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

/** 疑似密钥 / 本地配置 / IDE 目录：弹框里默认不勾选（项目提示词情况 B 的同一口径），确认无误用户再手动勾上 */
function looksSuspicious(p: string): boolean {
  const s = p.replace(/\\/g, "/");
  return (
    /(^|\/)\.env(\.|$)/.test(s) ||
    /(-local|_local|\.local)(\.|$)/.test(s) ||
    /(^|\/)\.idea\//.test(s) ||
    /(^|[\/_-])(password|passwd|secret|token|credential)/i.test(s)
  );
}

/**
 * 联调 / 提测开始前的「先提交」确认框：工作区还有没提交的改动时，先把要提交的文件和提交说明给用户看一遍，
 * 点确认后由应用直接 commit（不靠 AI 弹卡片），再启动这一步（推分支 / 合流 / 建 MR）。
 * 文件可逐个取消勾选（疑似密钥/本地配置默认不勾）；整仓都不勾则该仓跳过、不提交。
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
  const [picked, setPicked] = useState<Record<string, ReadonlySet<string>>>(() =>
    Object.fromEntries(repos.map(r => [r.dir, new Set(r.files.filter(f => !looksSuspicious(f.path)).map(f => f.path))])),
  );
  const toggleFile = (dir: string, path: string, on: boolean) =>
    setPicked(p => {
      const next = new Set(p[dir] ?? []);
      if (on) next.add(path);
      else next.delete(path);
      return { ...p, [dir]: next };
    });
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onCancel, busy]);

  const chosen = repos.filter(r => (picked[r.dir]?.size ?? 0) > 0);
  const ready = chosen.length > 0 && chosen.every(r => (msgs[r.dir] ?? "").trim().length > 0);
  const total = repos.reduce((n, r) => n + r.files.length, 0);
  const totalPicked = repos.reduce((n, r) => n + (picked[r.dir]?.size ?? 0), 0);

  return (
    <div className="modal-mask" data-testid="commit-confirm-dialog" onMouseDown={e => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="modal cx-modal" role="dialog" aria-label={`先提交未提交的改动`}>
        <div className="cx-head">
          <div>
            <h3>先提交这些改动，再{stepName}</h3>
            <div className="cx-sub">
              工作区还有 {total} 个文件没提交，默认勾选 {totalPicked} 个（疑似密钥 / 本地配置默认不勾）。确认后应用会先按下面的说明提交勾选的文件，然后才开始「{stepName}」；点取消则什么都不做。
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
              {r.files.map(f => (
                <li key={f.path}>
                  <label className="cc-file">
                    <input
                      type="checkbox"
                      checked={picked[r.dir]?.has(f.path) ?? false}
                      disabled={busy}
                      onChange={e => toggleFile(r.dir, f.path, e.target.checked)}
                    />
                    <code className="cc-status">{f.status}</code>
                    <span className="cc-path">{f.path}</span>
                    {looksSuspicious(f.path) && <span className="cc-susp">疑似密钥/本地配置</span>}
                  </label>
                </li>
              ))}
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
            onClick={() => onConfirm(chosen.map(r => ({ dir: r.dir, message: (msgs[r.dir] ?? "").trim(), files: [...(picked[r.dir] ?? [])] })))}
          >
            {busy ? "正在提交…" : "提交并继续 →"}
          </button>
        </div>
      </div>
    </div>
  );
}
