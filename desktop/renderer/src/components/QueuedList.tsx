import { useEffect, useRef, useState } from "react";
import type { QueuedMsg } from "../lib/chatStore";
import { Icon } from "./Icon";

/**
 * AI 还在运行时按回车排队的消息：这一轮结束后自动按顺序发出。
 * 发出前可以改（点文字或铅笔：回车保存、Esc 放弃、点到别处也保存）、可以取消。
 */
export function QueuedList({ items, onCancel, onEdit }: { items: QueuedMsg[]; onCancel: (i: number) => void; onEdit?: (i: number, text: string) => void }) {
  const [editing, setEditing] = useState<number | null>(null);
  // 正在改的那一条被发出 / 取消后，列表变短：别让编辑状态停在别的条上
  useEffect(() => {
    if (editing !== null && editing >= items.length) setEditing(null);
  }, [items.length, editing]);
  if (!items.length) return null;
  return (
    <div className="queued-list" data-testid="queued-list">
      {items.map((m, i) => (
        <div className="queued-item" key={i} data-testid="queued-item">
          <span className="queued-tag">排队中</span>
          {editing === i && onEdit ? (
            <QueuedEdit
              text={m.text}
              onDone={t => {
                if (t !== undefined) onEdit(i, t);
                setEditing(null);
              }}
            />
          ) : (
            <span className={`queued-text${onEdit ? " editable" : ""}`} title={onEdit ? `${m.text}\n（点一下可以修改）` : m.text} data-testid="queued-text" onClick={() => onEdit && setEditing(i)}>
              {m.text}
            </span>
          )}
          {!!m.images?.length && <span className="queued-tag">{m.images.length} 张图</span>}
          {!!m.pastes?.length && <span className="queued-tag">{m.pastes.length} 段文本</span>}
          {onEdit && editing !== i && (
            <button className="icon-btn sm" title="修改这条" data-testid="queued-edit" onClick={() => setEditing(i)}>
              <Icon name="edit" size={13} />
            </button>
          )}
          <button className="icon-btn sm" title="取消这条" data-testid="queued-cancel" onClick={() => onCancel(i)}>
            <Icon name="x" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

function QueuedEdit({ text, onDone }: { text: string; onDone: (t?: string) => void }) {
  const [v, setV] = useState(text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const finish = (t?: string) => {
    if (done.current) return;
    done.current = true;
    onDone(t);
  };
  // 打开就聚焦、光标在末尾，高度跟着内容走
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  }, [v]);
  return (
    <textarea
      ref={ref}
      className="queued-edit"
      data-testid="queued-edit-input"
      rows={1}
      value={v}
      onChange={e => setV(e.target.value)}
      onBlur={() => finish(v.trim() ? v : undefined)}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(v.trim() ? v : undefined);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish();
        }
      }}
    />
  );
}
