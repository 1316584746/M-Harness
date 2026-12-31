import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { api } from "../api";
import type { McpServerDTO, SkillDTO } from "../../../shared/api";
import { buildSlashItems, filterSlash, applySlash, fillSlashPick, KIND_TEXT, slashQuery, type SlashItem, type SlashPick, type SlashSources } from "../lib/slash";
import { Icon, type IconName } from "./Icon";

const ICON: Record<SlashItem["kind"], IconName> = { action: "list", skill: "spark", mcp: "plug", tool: "plug" };

/**
 * 输入框里输入「/」弹出的菜单（参考 Flowship）：动作、技能、MCP 服务和工具放在一起，按关键词筛，
 * ↑↓ 选择、Enter / Tab 确认、Esc 关闭；选中后输入框上方挂一颗「/名称」芯片，正文只写你的指令，发送时再拼成完整提示词。
 * 用法：const slash = useSlashMenu(...)；textarea 的 onKeyDown 先给 slash.onKeyDown；slash.chip / slash.menu 放在 .composer 里；发送前 slash.resolve(input)。
 */
export function useSlashMenu({
  input,
  setInput,
  area,
  actions,
}: {
  input: string;
  setInput: (v: string) => void;
  area: RefObject<HTMLTextAreaElement | null>;
  actions: SlashSources["actions"];
}): {
  menu: ReactNode;
  chip: ReactNode;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** 发送前：有芯片就把模板和指令拼成全文，并清掉芯片；动作芯片额外带回 step，便于限预算 / 关插件 */
  resolve: (text: string) => { text: string; action?: { id: string; name: string } };
  clear: () => void;
  hasPick: boolean;
} {
  const slash = slashQuery(input);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [pick, setPick] = useState<SlashPick | null>(null);
  const open = !!slash && input !== dismissed;
  const [skills, setSkills] = useState<SkillDTO[]>([]);
  const [mcp, setMcp] = useState<McpServerDTO[]>([]);
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  // 每次打开都重新读一遍：技能和 MCP 的状态可能在设置里改过
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.listSkills().then(s => alive && setSkills(s)).catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    void api.mcpStatus().then(s => alive && setMcp(s)).catch(() => {}); // 失败不阻塞界面：显示空态/旧数据，下次刷新重试
    return () => void (alive = false);
  }, [open]);

  const items = useMemo(() => (open ? filterSlash(buildSlashItems({ actions, skills, mcp }, slash!.query), slash!.query) : []), [open, actions, skills, mcp, slash?.query]);
  useEffect(() => setSel(0), [slash?.query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel, items.length]);

  const choose = (it: SlashItem) => {
    const r = applySlash(input, slash!.start, it);
    setPick(r.pick);
    setInput(r.text);
    setDismissed(null);
    setTimeout(() => {
      area.current?.focus();
      area.current?.setSelectionRange(r.caret, r.caret);
    }, 0);
  };

  const clear = () => setPick(null);

  const resolve = (text: string) => {
    if (!pick) return { text };
    const action =
      pick.kind === "action" && pick.key.startsWith("a:")
        ? { id: pick.key.slice(2), name: pick.name }
        : undefined;
    const out = fillSlashPick(pick, text);
    setPick(null);
    return { text: out, ...(action ? { action } : {}) };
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
      choose(items[sel] ?? items[0]);
      return true;
    }
    return false;
  };

  const chip = pick ? (
    <div className="slash-chip-row" data-testid="slash-chip">
      <span className="slash-chip" title={`${KIND_TEXT[pick.kind]}：发送时按对应提示词执行`}>
        <Icon name={ICON[pick.kind]} size={13} />
        <b>
          {pick.kind === "mcp" || pick.kind === "tool" ? "" : "/"}
          {pick.name}
        </b>
        <button type="button" className="slash-chip-x" title="取消" data-testid="slash-chip-clear" onClick={() => setPick(null)}>
          <Icon name="x" size={11} strokeWidth={2.4} />
        </button>
      </span>
    </div>
  ) : null;

  const menu = open ? (
    <div className="menu slash-menu" data-testid="slash-menu">
      <div className="slash-list" ref={list}>
        {items.length === 0 && (
          <div className="menu-empty" data-testid="slash-empty">
            没有匹配「{slash!.query}」的动作、技能或 MCP。
          </div>
        )}
        {items.map((it, i) => (
          <button key={it.key} type="button" data-idx={i} data-testid={`slash-item-${it.key}`} className={`menu-item ${i === sel ? "active" : ""}`} style={it.note ? { opacity: 0.75 } : undefined} onMouseEnter={() => setSel(i)} onMouseDown={e => (e.preventDefault(), choose(it))}>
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

  return { menu, chip, onKeyDown, resolve, clear, hasPick: !!pick };
}
