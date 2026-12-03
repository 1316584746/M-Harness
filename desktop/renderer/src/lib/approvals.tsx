import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ApprovalRequest } from "../../../shared/api";
import { api } from "../api";

interface Ctx {
  list: ApprovalRequest[];
  claimed: Record<string, number>;
  /** 某条确认被对话里的卡片接管（正在对话里显示）后，就不再弹窗 */
  claim(id: string): () => void;
  answer(id: string, ok: boolean, remember: boolean): Promise<void>;
}

const Noop: Ctx = { list: [], claimed: {}, claim: () => () => {}, answer: async () => {} };
const ApprovalsContext = createContext<Ctx>(Noop);

/**
 * AI 要做写入 / 执行 / 网络请求时的「需要你确认」：
 * 优先显示在发起它的那段对话里（和 AI 的提问一样，嵌在事件流末尾）；
 * 对话当前不在界面上（切到了别的页面、自动化 / 飞书触发的运行）才退回弹窗，保证不会没人看见而一直卡着。
 */
export function ApprovalsProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<ApprovalRequest[]>([]);
  const [claimed, setClaimed] = useState<Record<string, number>>({});
  useLayoutEffect(() => api.onApproval(r => setList(a => [...a, r])), []);
  useLayoutEffect(() => api.onApprovalGone(id => setList(a => a.filter(x => x.id !== id))), []);

  const claim = useCallback((id: string) => {
    setClaimed(c => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
    return () => setClaimed(c => ({ ...c, [id]: Math.max(0, (c[id] ?? 1) - 1) }));
  }, []);
  const answer = useCallback(async (id: string, ok: boolean, remember: boolean) => {
    await api.respondApproval(id, ok, remember);
    setList(a => a.filter(x => x.id !== id));
  }, []);

  const value = useMemo(() => ({ list, claimed, claim, answer }), [list, claimed, claim, answer]);
  return <ApprovalsContext.Provider value={value}>{children}</ApprovalsContext.Provider>;
}

/** 没被任何对话接管的确认（要弹窗的）；第一条 + 后面还排着几条 */
export function useModalApprovals(): { req?: ApprovalRequest; queued: number } {
  const { list, claimed } = useApprovals();
  const open = list.filter(r => !claimed[r.id]);
  return { req: open[0], queued: Math.max(0, open.length - 1) };
}

export const useApprovals = () => useContext(ApprovalsContext);

/** 这一轮对话（runKey）正在等的确认；显示它的组件挂载期间会把它「认领」下来，不再弹窗 */
export function useApprovalFor(runKey: string | undefined): { req?: ApprovalRequest; queued: number; answer: Ctx["answer"] } {
  const { list, claim, answer } = useApprovals();
  const mine = runKey ? list.filter(r => r.runKey === runKey) : [];
  const ids = mine.map(r => r.id).join("|");
  useLayoutEffect(() => {
    const undo = ids ? ids.split("|").map(claim) : [];
    return () => undo.forEach(f => f());
  }, [ids, claim]);
  return { req: mine[0], queued: Math.max(0, mine.length - 1), answer };
}
