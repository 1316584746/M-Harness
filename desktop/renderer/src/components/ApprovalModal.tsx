import { useState } from "react";
import type { ApprovalRequest } from "../../../shared/api";
import { useApprovalFor, useApprovals, useModalApprovals } from "../lib/approvals";
import { Icon, type IconName } from "./Icon";

const RISK: Record<string, { label: string; icon: IconName }> = {
  read: { label: "读取", icon: "file" },
  write: { label: "写入文件", icon: "edit" },
  exec: { label: "执行命令", icon: "terminal" },
  network: { label: "网络请求", icon: "globe" },
};

/** 把一次待确认的操作说成人话：标题 + 要执行 / 写入的内容 */
function describe(req: ApprovalRequest): { title: string; body: string } {
  const args = (req.args ?? {}) as Record<string, unknown>;
  if (req.tool === "run_command") return { title: "将要执行命令", body: String(args.command ?? "") };
  if (req.tool === "write_file") return { title: `将要写入 ${String(args.path ?? "")}`, body: String(args.content ?? "").slice(0, 4000) };
  if (req.tool === "http_request") return { title: `将要请求 ${String(args.method ?? "GET")} ${String(args.url ?? "")}`, body: args.body ? String(args.body).slice(0, 4000) : "" };
  // 插件工具：把里面的 command / sql 之类的主要内容直接摆出来，别让人去读一整坨 JSON
  const main = ["command", "cmd", "sql", "script", "query", "path", "url"].find(k => typeof args[k] === "string" && args[k]);
  return { title: req.tool, body: main ? String(args[main]) : JSON.stringify(args, null, 2) };
}

/** 嵌在对话事件流末尾的确认卡片：和 AI 的提问一样，就在它发起这个操作的那段对话里答 */
export function ApprovalInline({ runKey }: { runKey: string | undefined }) {
  const { req, queued, answer } = useApprovalFor(runKey);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!req) return null;
  const risk = RISK[req.risk] ?? { label: req.risk, icon: "shield" as IconName };
  const { title, body } = describe(req);
  const go = async (ok: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await answer(req.id, ok, ok && remember);
    } finally {
      setBusy(false);
      setRemember(false);
    }
  };
  return (
    <div className="approval-card" data-testid="approval-card" role="group" aria-label="需要你确认">
      <div className="approval-card-head">
        <span className={`modal-icon ${req.risk}`}>
          <Icon name={risk.icon} size={16} />
        </span>
        <b>需要你确认</b>
        <span className="muted">
          {risk.label} · {req.tool}
        </span>
        {queued > 0 && <span className="chip warn">还有 {queued} 个待处理</span>}
      </div>
      <div className="approval-card-title">{title}</div>
      {body && <pre className="approval-body">{body}</pre>}
      <label className="check">
        <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
        <span>
          本次打开期间始终允许 <b>{req.tool}</b>
          <span className="muted">（危险命令规则仍会拦截）</span>
        </span>
      </label>
      <div className="approval-card-actions">
        <button className="btn" data-testid="approval-deny" disabled={busy} onClick={() => void go(false)}>
          拒绝
        </button>
        <button className="btn primary" data-testid="approval-allow" disabled={busy} onClick={() => void go(true)}>
          {remember ? "允许并记住" : "允许一次"}
        </button>
      </div>
    </div>
  );
}

/** 放在界面最外层：只在有「没被对话接管」的确认时才出现 */
export function ApprovalModalHost() {
  const { req, queued } = useModalApprovals();
  return req ? <ApprovalModal key={req.id} req={req} queued={queued} /> : null;
}

/** 兜底弹窗：确认对应的对话当前不在界面上（切到了别的页面、自动化 / 飞书触发的运行）时才会出现 */
export function ApprovalModal({ req, queued }: { req: ApprovalRequest; queued: number }) {
  const { answer } = useApprovals();
  const [remember, setRemember] = useState(false);
  const risk = RISK[req.risk] ?? { label: req.risk, icon: "shield" as IconName };
  const { title, body } = describe(req);

  return (
    <div className="modal-mask" data-testid="approval-modal" role="dialog" aria-modal>
      <div className="modal">
        <div className="modal-head">
          <span className={`modal-icon ${req.risk}`}>
            <Icon name={risk.icon} size={20} />
          </span>
          <div>
            <h3>需要你确认</h3>
            <div className="muted">
              {risk.label} · {req.tool}
              {queued > 0 && <span className="chip warn" style={{ marginLeft: 8 }}>还有 {queued} 个待处理</span>}
            </div>
          </div>
        </div>
        <div className="modal-title">{title}</div>
        {body && <pre className="approval-body">{body}</pre>}
        <label className="check">
          <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
          <span>
            本次打开期间始终允许 <b>{req.tool}</b>
            <span className="muted">（危险命令规则仍会拦截）</span>
          </span>
        </label>
        <div className="modal-actions">
          <button className="btn" data-testid="approval-deny" onClick={() => void answer(req.id, false, false)}>
            拒绝
          </button>
          <button className="btn primary" data-testid="approval-allow" onClick={() => void answer(req.id, true, remember)} autoFocus>
            {remember ? "允许并记住" : "允许一次"}
          </button>
        </div>
      </div>
    </div>
  );
}
