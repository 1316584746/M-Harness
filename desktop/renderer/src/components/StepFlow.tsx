/** 任务页页眉的流程条：每一步一个圆点，状态四色——完成绿✓、当前步黄●（正在跑转圈）、未开始灰序号、失败红✕（点开重新推进这一步）。已完成/当前步单击只看产物，圆点旁的 ↻ 小标才是重新推进这一步的入口（防误点覆盖已完成产物） */
export type StepFlowState = "done" | "current" | "running" | "todo" | "failed";

export interface StepFlowItem {
  id: string;
  name: string;
  state: StepFlowState;
  /** 这一步跑过几次（界面上不展示次数，只留最新一次的状态）；同一步重跑只留最新一次 */
  count: number;
  /** 左侧产物当前正在看这一步 */
  on: boolean;
  /** 还做不了的原因（如未关联仓库时联调） */
  blockedReason?: string;
  /** 点开时左侧产物定位到的步骤名：这一步最近一次跑法（通用/自定义）的名字，没跑过则用 name */
  pickName?: string;
  /** 流程末尾的终点节点「任务完成」：不是动作步骤，永远排在全部步骤（含设置里新增的自定义动作）之后；点它标记完成 / 重新打开，走 onFinish 而不是 onPick/onTodo */
  terminal?: boolean;
}

const SUB: Record<StepFlowState, string> = {
  done: "已完成",
  current: "当前步",
  running: "进行中…",
  todo: "未开始",
  failed: "失败，点开重新推进",
};

export function StepFlow({ items, onPick, onTodo, onFinish }: { items: StepFlowItem[]; onPick: (it: StepFlowItem) => void; onTodo: (it: StepFlowItem) => void; onFinish?: (it: StepFlowItem) => void }) {
  if (!items.length) return null;
  return (
    <div className="step-flow" data-testid="step-flow" role="list" aria-label="任务流程">
      {items.map((it, i) => {
        const title = it.terminal
          ? it.state === "done"
            ? "任务已完成，点这里重新打开"
            : "点这里把任务标记为完成（重新打开也点这里）"
          : it.state === "todo"
            ? it.blockedReason ?? "还没跑过，点开「推进任务」从这一步开始"
            : it.state === "running"
              ? "正在执行这一步"
              : it.state === "failed"
                ? "这一步最新一次失败，点开重新推进"
                : it.state === "done"
                  ? "已完成，点开看这一步产物，点圆点旁的 ↻ 重新推进这一步"
                  : "当前步，点开看产物，点圆点旁的 ↻ 重新推进这一步";
        const aria = it.terminal ? (it.state === "done" ? `${it.name}，已完成，点这里重新打开` : `${it.name}，还没完成，点这里标记完成`) : `${it.name}，${SUB[it.state]}`;
        return (
          <button
            key={it.id}
            type="button"
            role="listitem"
            className={`sf-step ${it.state}${it.on ? " on" : ""}${it.terminal ? " terminal" : ""}`}
            data-testid="sf-step"
            data-step={it.id}
            data-state={it.state}
            data-terminal={it.terminal ? "1" : undefined}
            title={title}
            aria-label={aria}
            onClick={() => (it.terminal ? onFinish?.(it) : it.state === "todo" || it.state === "failed" ? onTodo(it) : onPick(it))}
          >
            <span className="sf-dot">
              {it.terminal ? "✓" : it.state === "done" ? "✓" : it.state === "running" ? <span className="spinner" /> : it.state === "failed" ? "✕" : it.state === "current" ? "●" : i + 1}
            </span>
            <span className="sf-name">{it.name}</span>
            {!it.terminal && (it.state === "done" || it.state === "current") && (
              <span
                className="sf-rerun"
                role="button"
                tabIndex={0}
                title={`重新推进「${it.name}」`}
                aria-label={`重新推进${it.name}`}
                onClick={e => {
                  e.stopPropagation();
                  onTodo(it);
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    onTodo(it);
                  }
                }}
              >
                ↻
              </span>
            )}
            {/* 状态只用圆点颜色/符号表达（完成绿✓、当前黄●、未开始灰序号、失败红✕），不再单列一行「已完成/未开始」小字——省高度，信息不丢（aria-label 里仍有） */}
          </button>
        );
      })}
    </div>
  );
}
