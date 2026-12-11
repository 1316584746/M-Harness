import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { api } from "../api";
import type { McpServerDTO, SkillDTO } from "../../../shared/api";
import { buildSlashItems, filterSlash, applySlash, KIND_TEXT, slashQuery, type SlashItem, type SlashSources } from "../lib/slash";
import { Icon, type IconName } from "./Icon";

const ICON: Record<SlashItem["kind"], IconName> = { action: "list", skill: "spark", mcp: "plug", tool: "plug" };

/**
 * 输入框里输入「/」弹出的菜单（参考 Flowship）：动作、技能、MCP 服务和工具放在一起，按关键词筛，
 * ↑↓ 选择、Enter / Tab 确认、Esc 关闭；选中后把对应的话填进输入框，光标停在要你补充指令的位置。
 * 用法：const slash = useSlashMenu(...)；textarea 的 onKeyDown 先给 slash.onKeyDown，返回 true 就是菜单吃掉了这个键；slash.menu 放在 .composer 里。
 */
export function useSlashMenu({ input, setInput, area, actions }: { input: string; setInput: (v: string) => void; area: RefObject<HTMLTextAreaElement | null>; actions: SlashSources["actions"] }): { menu: ReactNode; onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean } {
  const slash = slashQuery(input);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const open = !!slash && input !== dismissed;
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [mcp, setMcp] = useState<McpServerDTO[]>([]);
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  // 每次打开都重新读一遍：技能和 MCP 的状态可能在设置里改过
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.listSkills().then(s => alive && setSkills(s)).catch(() => {});
    void api.mcpStatus().then(s => alive && setMcp(s)).catch(() => {});
    return () => void (alive = false);
  }, [open]);

  const items = useMemo(() => (open ? filterSlash(buildSlashItems({ actions, skills, mcp }, slash!.query), slash!.query) : []), [open, actions, skills, mcp, slash?.query]);
  useEffect(() => setSel(0), [slash?.query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel, items.length]);

  const pick = (it: SlashItem) => {
    const r = applySlash(input, slash!.start, it);
    setInput(r.text);
    setDismissed(null);
    setTimeout(() => {
      area.current?.focus();
      area.current?.setSelectionRange(r.caret, r.caret);
    }, 0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") {
      setDismissed(input);
      return true;
    }
    if (!items.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSel(s => (s + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
      return true;
    }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      e.preventDefault();
      pick(items[sel] ?? items[0]);
      return true;
    }
    return false;
  };

  const menu = open ? (
    <div className="menu slash-menu" data-testid="slash-menu">
      <div className="slash-list" ref={list}>
        {items.length === 0 && (
          <div className="menu-empty" data-testid="slash-empty">
            没有匹配「{slash!.query}」的动作、技能或 MCP。
          </div>
        )}
        {items.map((it, i) => (
          <button key={it.key} type="button" data-idx={i} data-testid={`slash-item-${it.key}`} className={`menu-item ${i === sel ? "active" : ""}`} style={it.note ? { opacity: 0.75 } : undefined} onMouseEnter={() => setSel(i)} onMouseDown={e => (e.preventDefault(), pick(it))}>
            <Icon name={ICON[it.kind]} size={15} />
            <span className="menu-main">
              <span className="menu-name">
                {it.kind === "action" ? "/" : ""}
                {it.name}
                <span className="tag">{KIND_TEXT[it.kind]}</span>
              </span>
              <span className="menu-desc">{it.desc}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="slash-foot">↑↓ 选择 · Enter 确认 · Esc 关闭</div>
    </div>
  ) : null;

  return { menu, onKeyDown };
}
