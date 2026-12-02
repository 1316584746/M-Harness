import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_PASTES, type PasteRef, isBigText, makePaste } from "./pasteCore";

export { type PasteRef, pasteBlock, pasteMeta } from "./pasteCore";

let seq = 0;

/**
 * 输入框的大文本粘贴：粘贴的文字很长时拦下来，输入框里只出现一张卡片。
 * 普通长度的粘贴不管，照常进输入框。
 */
export function usePasteText() {
  const [pastes, setPastes] = useState<PasteRef[]>([]);
  const [error, setError] = useState("");
  const ref = useRef(pastes);
  ref.current = pastes;

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(""), 5000);
    return () => clearTimeout(t);
  }, [error]);

  const onPaste = useCallback((e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text || !isBigText(text)) return;
    e.preventDefault();
    if (ref.current.length >= MAX_PASTES) return setError(`一条消息最多带 ${MAX_PASTES} 段粘贴文本，多的没有加`);
    setPastes(a => [...a, makePaste(text, `p${Date.now().toString(36)}${++seq}`)]);
  }, []);

  const remove = useCallback((id: string) => setPastes(a => a.filter(x => x.id !== id)), []);
  /** 取出这段原文（卡片同时移除），用来「粘贴原文至输入框」 */
  const take = useCallback((id: string) => {
    const p = ref.current.find(x => x.id === id);
    if (p) setPastes(a => a.filter(x => x.id !== id));
    return p?.text;
  }, []);
  const clear = useCallback(() => setPastes([]), []);
  return { pastes, error, onPaste, remove, take, clear };
}
