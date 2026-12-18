import { useState, type ReactNode } from "react";
import type { AppState } from "../../../../shared/api";
import { ActionDialog } from "../../components/ActionDialog";
import { BuiltinActionDialog } from "../../components/BuiltinActionDialog";
import { Icon } from "../../components/Icon";
import { useResourceTools } from "../../components/ResourceTools";
import { builtinSteps, correspondingStepId, customActions, moveItem, type ActionItem } from "../../lib/actionSteps";
import { useConfigEditor } from "../../lib/configEdit";
import { Switch } from "./Projects";

/** 一组的灰色标题条：名称、数量、折叠（右侧可挂一个动作按钮，如自定义区的「新增」） */
function GroupBar({ title, count, open, onToggle, action }: { title: string; count: number; open: boolean; onToggle: () => void; action?: ReactNode }) {
  return (
    <div className="act-group">
      <button className="act-group-toggle" onClick={onToggle} aria-expanded={open}>
        <Icon name={open ? "down" : "right"} size={13} />
        <span>{title}</span>
      </button>
      {action}
      <span className="act-count">{count}</span>
    </div>
  );
}

function Row({ name, desc, tag, first, last, shown, onMove, onShow, children, extra, switchTitle }: { name: string; desc?: string; tag?: string; first: boolean; last: boolean; shown: boolean; onMove: (d: -1 | 1) => void; onShow: (v: boolean) => void; children?: React.ReactNode; extra?: React.ReactNode; switchTitle?: string }) {
  return (
    <div className={`act-row${shown ? "" : " off"}`} data-testid="action-row">
      <div className="act-main">
        <div className="act-name">
          {name}
          {tag && <span className="act-tag">{tag}</span>}
        </div>
        {desc && <div className="act-desc">{desc}</div>}
      </div>
      <div className="act-ctl">
        <button className="act-ico" title="上移" disabled={first} onClick={() => onMove(-1)}>
          <Icon name="down" size={13} style={{ transform: "rotate(180deg)" }} />
        </button>
        <button className="act-ico" title="下移" disabled={last} onClick={() => onMove(1)}>
          <Icon name="down" size={13} />
        </button>
        {children}
        <Switch on={shown} onChange={onShow} testid="action-switch" title={switchTitle} />
      </div>
      {extra}
    </div>
  );
}

export function Actions({ state, onChanged }: { state: AppState; onChanged: () => void }) {
  const ed = useConfigEditor(state, onChanged);
  const builtins = builtinSteps(ed.cfg);
  const items = customActions(ed.cfg);
  // 哪一步通用正被哪个自定义顶替（开着替换、且没被隐藏的）：通用行打标提示，免得用户对着它拨开关以为没生效
  const replacedBy = new Map(items.filter(i => i.replacing && !i.hidden).flatMap(i => {
    const id = correspondingStepId(i);
    return id ? [[id, i.name] as const] : [];
  }));
  const [err, setErr] = useState("");
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [look, setLook] = useState<string | null>(null);
  const [bdlg, setBdlg] = useState<string | null>(null);
  const [dlg, setDlg] = useState<{ item?: ActionItem; draft?: Partial<Omit<ActionItem, "id">> } | null>(null);
  const tools = useResourceTools("action", onChanged);

  const run = async (fn: (c: Record<string, any>) => void) => {
    setErr("");
    const r = await ed.update(fn);
    if (!r.ok) setErr(r.error ?? "保存失败");
  };
  const runList = (fn: (list: ActionItem[]) => ActionItem[] | void) =>
    run(c => {
      c.actions = fn(c.actions ?? []) ?? c.actions;
    });
  const prefs = (c: Record<string, any>) => (c.actionPrefs ??= { order: [], hidden: [] });
  const toggleShut = (k: string) => setShut(s => (s.has(k) ? new Set([...s].filter(x => x !== k)) : new Set([...s, k])));

  const saveDialog = (v: Omit<ActionItem, "id">) => {
    const cur = dlg?.item;
    if (cur) void runList(l => l.map(x => (x.id === cur.id ? { ...x, ...v } : x)));
    else void runList(l => [...l, { id: `a${Date.now().toString(36)}`, ...v }]);
  };
  return (
    <>
      <div className="card-section">
        <div className="shead">
          <h2>ACTIONS</h2>
          <span className="spacer" />
          {tools.buttons}
          <button className="btn" data-testid="action-add" onClick={() => setDlg({})}>
            <Icon name="plus" size={14} /> 新增
          </button>
        </div>
        <div className="muted" style={{ marginBottom: 10 }}>
          推进动作：内置 + 自定义统一一列表，排序 / 显隐 / 编辑。在对话输入框里输入 <code>/</code> 也能选自定义动作
        </div>
        {tools.panel}
        {err && <div className="inline-warn">{err}</div>}

        <div className="act-list">
          <GroupBar title="通用" count={builtins.length} open={!shut.has("builtin")} onToggle={() => toggleShut("builtin")} />
          {!shut.has("builtin") &&
            builtins.map((b, i) => (
              <Row
                key={b.id}
                name={b.name}
                desc={b.description}
                tag={replacedBy.has(b.id) ? `已被「${replacedBy.get(b.id)}」替换` : b.edited ? "内置 · 已修改" : "内置"}
                first={i === 0}
                last={i === builtins.length - 1}
                shown={!b.hidden}
                onMove={d => void run(c => (prefs(c).order = moveItem(builtins.map(x => x.id), i, d)))}
                switchTitle={b.hidden ? "已隐藏（不在推进任务里出现），点一下显示" : "显示在推进任务里，点一下隐藏（开关只管显隐，不管替换）"}
                onShow={v => void run(c => (prefs(c).hidden = v ? (prefs(c).hidden ?? []).filter((x: string) => x !== b.id) : [...new Set([...(prefs(c).hidden ?? []), b.id])]))}
                extra={look === b.id && <div className="act-look" data-testid="action-look"><div className="act-file">提示词文件：prompts/_shared.md（共享规范）+ prompts/{b.file}。{b.edited ? "已按你的修改生效" : "软件自带"}，点「编辑」可以直接改这一条；{"{{taskTitle}} {{taskId}} {{repoPath}} {{input}}"} 会在发送时替换。</div><pre className="act-pre">{b.prompt}</pre></div>}
              >
                <button className="act-link" onClick={() => setLook(look === b.id ? null : b.id)}>
                  {look === b.id ? "收起" : "查看"}
                </button>
                <button className="act-link" data-testid="action-builtin-edit" title="直接修改这条内置动作的提示词（可恢复默认，也可另存为自定义）" onClick={() => setBdlg(b.id)}>
                  编辑
                </button>
              </Row>
            ))}

          <GroupBar
            title="自定义"
            count={items.length}
            open={!shut.has("custom")}
            onToggle={() => toggleShut("custom")}
            action={
              <button className="btn sm" data-testid="action-add-custom" onClick={() => setDlg({})}>
                <Icon name="plus" size={13} /> 新增
              </button>
            }
          />
          {!shut.has("custom") && !items.length && <div className="act-empty">暂无自定义动作。点「自定义」旁的「新增」，先选对应哪一步通用（或「其他」），再配技能或提示词。</div>}
          {!shut.has("custom") &&
            items.map((it, i) => {
              // 对应流程里通用 Action 的才有「替换」文字按钮（设过对应关系，或老配置与通用步同名）；替换是文字按钮不是开关，右侧开关只管显隐
              const flowId = correspondingStepId(it);
              const flowName = flowId ? builtins.find(b => b.id === flowId)?.name ?? flowId : undefined;
              return (
                <Row
                  key={it.id}
                  name={it.name}
                  desc={it.description || (it.skill ? `技能：${it.skill}` : it.prompt.replace(/\s+/g, " ").slice(0, 60))}
                  tag={flowId ? `${it.replacing ? "替换中" : "对应"}「${flowName}」` : undefined}
                  first={i === 0}
                  last={i === items.length - 1}
                  shown={!it.hidden}
                  switchTitle={it.hidden ? "已隐藏（不在推进任务 / 输入框「/」菜单里出现），点一下显示" : "显示在推进任务 / 输入框「/」菜单里，点一下隐藏（开关只管显隐，不管替换）"}
                  onMove={d => void runList(l => moveItem(l, i, d))}
                  onShow={v => void runList(l => l.map(x => (x.id === it.id ? { ...x, hidden: v ? undefined : true } : x)))}
                >
                  <button className="act-link" data-testid="action-edit" onClick={() => setDlg({ item: it })}>
                    编辑
                  </button>
                  {flowId && (
                    <button
                      className={`act-link${it.replacing ? " on" : ""}`}
                      data-testid="action-replace"
                      title={it.replacing ? `正在替换流程里的「${flowName}」：通用的不再用，只用这个。点一下恢复并列显示` : `替换流程里的「${flowName}」：之后只用这个，通用的不再显示`}
                      onClick={() => void runList(l => l.map(x => (x.id === it.id ? { ...x, replaces: flowId, replacing: !x.replacing } : x)))}
                    >
                      {it.replacing ? "替换中" : "替换"}
                    </button>
                  )}
                  <button className="act-link bad" onClick={() => void runList(l => l.filter(x => x.id !== it.id))}>
                    删除
                  </button>
                </Row>
              );
            })}
        </div>
      </div>
      {bdlg &&
        (() => {
          const b = builtins.find(x => x.id === bdlg);
          if (!b) return null;
          return (
            <BuiltinActionDialog
              key={b.id}
              name={b.name}
              file={b.file}
              body={b.body}
              defaultBody={b.defaultBody}
              edited={b.edited}
              onClose={() => setBdlg(null)}
              onSave={body => {
                void run(c => void ((prefs(c).overrides ??= {})[b.id] = { body }));
                setBdlg(null);
              }}
              onReset={() => {
                void run(c => void delete (prefs(c).overrides ??= {})[b.id]);
                setBdlg(null);
              }}
              onSaveAs={body => {
                setBdlg(null);
                setDlg({ draft: { name: `${b.name}（我的版本）`, description: b.description, prompt: `${b.prompt.slice(0, b.prompt.length - b.body.length)}${body}`, replaces: b.id } });
              }}
            />
          );
        })()}
      {dlg && <ActionDialog item={dlg.item} draft={dlg.draft} builtins={builtins} onClose={() => setDlg(null)} onSave={saveDialog} />}
    </>
  );
}
