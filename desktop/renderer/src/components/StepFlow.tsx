/** 任务页页眉的流程条：每一步一个圆点，状态四色——完成绿✓、当前步黄●（正在跑转圈）、未开始灰序号、失败红✕ */
export type StepFlowState = "done" | "current" | "running" | "todo" | "failed";

export interface StepFlowItem {
  id: string;
  name: string;
  state: StepFlowState;
  /** 这一步跑过几次（同一步重跑只留最新一次，角标 ×N） */
  count: number;
  /** 左侧产物当前正在看这一步 */
  on: boolean;
  /** 还做不了的原因（如未关联仓库时联调） */
  blockedReason?: string;
  /** 点开时左侧产物定位到的步骤名：这一步最近一次跑法（通用/自定义）的名字，没跑过则用 name */
  pickName?: string;
}

const SUB: Record<StepFlowState, string> = {
  done: "已完成",
  current: "当前步",
  running: "进行中…",
  todo: "未开始",
  failed: "失败，点看详情",
};

export function StepFlow({ items, onPick, onTodo }: { items: StepFlowItem[]; onPick: (it: StepFlowItem) => void; onTodo: (it: StepFlowItem) => void }) {
  if (!items.length) return null;
  return (
    <div className="step-flow" data-testid="step-flow" role="list" aria-label="任务流程">
      {items.map((it, i) => {
        const title =
          it.state === "todo"
            ? it.blockedReason ?? "还没跑过，点开「推进任务」从这一步开始"
            : it.state === "running"
              ? "正在执行这一步"
              : it.count > 1
                ? `跑了 ${it.count} 次，这里是最新一次`
                : undefined;
        return (
          <button
            key={it.id}
            type="button"
            role="listitem"
            className={`sf-step ${it.state}${it.on ? " on" : ""}`}
            data-testid="sf-step"
            data-step={it.id}
            data-state={it.state}
            title={title}
            aria-label={`${it.name}，${SUB[it.state]}`}
            onClick={() => (it.state === "todo" ? onTodo(it) : onPick(it))}
          >
            <span className="sf-dot">
              {it.state === "done" ? "✓" : it.state === "running" ? <span className="spinner" /> : it.state === "failed" ? "✕" : it.state === "current" ? "●" : i + 1}
            </span>
            <span className="sf-name">
              {it.name}
              {it.count > 1 && <em>×{it.count}</em>}
            </span>
            {/* 状态只用圆点颜色/符号表达（完成绿✓、当前黄●、未开始灰序号、失败红✕），不再单列一行「已完成/未开始」小字——省高度，信息不丢（aria-label 里仍有） */}
          </button>
        );
      })}
    </div>
  );
}
