/**
 * 全局默认 provider 变化时，已有会话的跟随规则（纯函数，方便单测）：
 * - 没在会话里手动选过 provider/model/effort 的（locked 为空）：换成新默认，模型/思考强度清空（跟随新 provider 自己的默认，跟手动换 provider 时一致）；
 * - 手动锁定过的（locked=true）：保持不动；
 * - 已经是新默认的：不动。
 * 调用时机由调用方把控：全局默认变化时、以及启动加载存档时（旧存档会话没有 locked 字段、按未锁定处理）。
 */
export interface DefaultableSession {
  id: string;
  provider: string;
  model?: string;
  effort?: string;
  /** 用户在该会话里手动选过 provider/model/effort：全局默认变化不再改它 */
  locked?: boolean;
}

/** 把全局默认换成 def 时，未锁定的会话跟随过去；没有任何会话需要变时返回原数组（引用不变，省一轮渲染） */
export function applyDefaultProvider<T extends DefaultableSession>(sessions: T[], def: string): T[] {
  if (!def) return sessions;
  let changed = false;
  const out = sessions.map(s => {
    if (s.locked || s.provider === def) return s;
    changed = true;
    return { ...s, provider: def, model: undefined, effort: undefined };
  });
  return changed ? out : sessions;
}
