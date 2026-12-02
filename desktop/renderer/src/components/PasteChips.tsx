import { useEffect, useState } from "react";
import { type PasteRef, pasteMeta } from "../lib/pasteCore";
import { Icon } from "./Icon";

/** 一张粘贴文本的卡片：蓝色文件图标 + 第一行当标题。输入框里副标题是「粘贴原文至输入框」，发出去的消息里点一下看全文 */
function Chip({ p, sub, onSub, onRemove }: { p: PasteRef; sub: string; onSub: () => void; onRemove?: (id: string) => void }) {
  return (
    <div className="paste-chip" data-testid="paste-chip">
      <span className="paste-ico">
        <Icon name="file" size={16} />
      </span>
      <div className="paste-text">
        <b className="paste-title" title={p.title}>{p.title}</b>
        <button type="button" className="paste-sub" data-testid="paste-sub" title={pasteMeta(p)} onClick={onSub}>
          {sub}
        </button>
      </div>
      {onRemove && (
        <button type="button" className="paste-x" title="移除这段文本" data-testid="paste-remove" onClick={() => onRemove(p.id)}>
          <Icon name="x" size={11} strokeWidth={2.4} />
        </button>
      )}
    </div>
  );
}

/** 输入框上方待发送的粘贴文本；onBack：把原文放回输入框 */
export function PasteStrip({ pastes, error, onRemove, onBack }: { pastes: PasteRef[]; error?: string; onRemove: (id: string) => void; onBack: (id: string) => void }) {
  if (!pastes.length && !error) return null;
  return (
    <div className="paste-strip" data-testid="paste-strip">
      {pastes.map(p => (
        <Chip key={p.id} p={p} sub="↙ 粘贴原文至输入框" onSub={() => onBack(p.id)} onRemove={onRemove} />
      ))}
      {error && <span className="img-err" data-testid="paste-error">{error}</span>}
    </div>
  );
}

/** 发出去的消息里的粘贴文本：点副标题看全文 */
export function MsgPastes({ pastes }: { pastes?: PasteRef[] }) {
  const [open, setOpen] = useState<PasteRef | null>(null);
  if (!pastes?.length) return null;
  return (
    <div className="msg-pastes" data-testid="msg-pastes">
      {pastes.map(p => (
        <Chip key={p.id} p={p} sub={`${pasteMeta(p)} · 查看全文`} onSub={() => setOpen(p)} />
      ))}
      {open && <PasteViewer p={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const VIEW_MAX = 200_000;

function PasteViewer({ p, onClose }: { p: PasteRef; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="paste-viewer" data-testid="paste-viewer" onClick={onClose}>
      <div className="paste-viewer-box" onClick={e => e.stopPropagation()}>
        <div className="paste-viewer-head">
          <b>{p.title}</b>
          <em>{pasteMeta(p)}</em>
          <span className="spacer" />
          <button type="button" className="icon-btn sm" title="关闭" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </div>
        <pre className="paste-viewer-body">{p.text.length > VIEW_MAX ? p.text.slice(0, VIEW_MAX) + "\n…（太长，这里只显示前面一部分；完整内容已发给 AI）" : p.text}</pre>
      </div>
    </div>
  );
}
