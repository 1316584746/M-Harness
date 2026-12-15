import type { ReactNode } from "react";
import { Icon } from "./Icon";
import { MsgImages } from "./ImageStrip";
import { MsgPastes } from "./PasteChips";
import type { PasteRef } from "../lib/pasteText";

/**
 * 对话区的「时间线」样式（对齐 Flowship 的对话区）：
 * 一条消息 = 头像 + 名字 / 时间 + 内容；用户消息是浅色气泡，AI 回复是平铺正文，
 * 中间的思考 / 工具调用 / 工具结果收在下面可折叠的「查看过程（N 步）」里。
 */

export const hhmm = (t?: number) =>
  t ? new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }) : "";

/** 用户消息：头像 + 名字（我 / 群·某某 / 步骤名）+ 时间 + 气泡 */
export function ConvoUser({
  who = "我",
  at,
  tag,
  title,
  onClick,
  children,
  images,
  pastes,
  actions,
}: {
  who?: string;
  at?: number;
  /** 名字后面的小标签（如推进的步骤名） */
  tag?: string;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
  images?: string[];
  pastes?: PasteRef[];
  actions?: ReactNode;
}) {
  const initial = who.startsWith("群") ? "群" : who.slice(0, 1);
  return (
    <div className={`cv-msg user${onClick ? " clickable" : ""}`} onClick={onClick} title={title}>
      <span className="cv-avatar" aria-hidden>
        {initial}
      </span>
      <div className="cv-body">
        <div className="cv-head">
          <span className="cv-name">{who}</span>
          {tag && <span className="cv-tag">{tag}</span>}
          {at ? <span className="cv-at">{hhmm(at)}</span> : null}
          {actions}
        </div>
        <div className="cv-bubble">
          <MsgImages images={images} />
          <MsgPastes pastes={pastes} />
          {children}
        </div>
      </div>
    </div>
  );
}

/** AI 消息：机器人头像 + 名字 + 状态 + 正文（正文由调用方给：流式 / 最终 Markdown / 过程折叠） */
export function ConvoAi({
  name,
  at,
  status,
  children,
  footer,
}: {
  name: string;
  at?: number;
  status?: { text: string; tone?: "run" | "ok" | "bad" };
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="cv-msg ai">
      <span className="cv-avatar" aria-hidden>
        <Icon name="spark" size={14} />
      </span>
      <div className="cv-body">
        <div className="cv-head">
          <span className="cv-name">{name}</span>
          {status && (
            <span className={`chip ${status.tone ?? "run"}`}>
              {status.tone === "run" && <span className="spinner" />}
              {status.text}
            </span>
          )}
          {at ? <span className="cv-at">{hhmm(at)}</span> : null}
        </div>
        {children}
        {footer}
      </div>
    </div>
  );
}
