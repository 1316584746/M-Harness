import { useEffect, useState, type ReactNode } from "react";
import { svgToDataUrl } from "../lib/svgImage";

let seq = 0;
let ready = false;
/** 源码 → 已画好的图（data URL）。重复出现的同一段源码不再重画 */
const DONE = new Map<string, string>();

/** 把 Mermaid 源码画成 SVG 文本。mermaid 比较大，用到才加载；失败（语法错）抛错 */
export async function renderMermaid(code: string): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  if (!ready) {
    // strict：不允许图里带脚本 / 点击事件；不用 HTML 标签文字（foreignObject），这样整张图是纯 SVG，能当图片显示
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", htmlLabels: false, flowchart: { htmlLabels: false }, suppressErrorRendering: true } as never);
    ready = true;
  }
  const { svg } = await mermaid.render(`mmd-${++seq}`, code);
  return svg;
}

/**
 * ```mermaid 代码块：画成图。AI 还在流式输出时源码是半截的、会画失败，所以停笔约半秒后才画；
 * 画不出来（语法错）就退回显示源码（fallback）。
 */
export function MermaidBlock({ code, fallback }: { code: string; fallback: ReactNode }) {
  const [src, setSrc] = useState<string | undefined>(() => DONE.get(code));
  const [failed, setFailed] = useState(false);
  const [showCode, setShowCode] = useState(false);

  useEffect(() => {
    // 同一段源码画过就直接用：组件被重建 / 滚回来时不再先退回「生成中」再重画（会闪、会撑高又缩回）
    const hit = DONE.get(code);
    if (hit) {
      setSrc(hit);
      setFailed(false);
      return;
    }
    let alive = true;
    setFailed(false);
    const t = setTimeout(() => {
      renderMermaid(code)
        .then(svg => {
          const url = svgToDataUrl(svg);
          DONE.set(code, url);
          if (DONE.size > 60) DONE.delete(DONE.keys().next().value as string);
          if (alive) setSrc(url);
        })
        .catch(() => alive && (setSrc(undefined), setFailed(true)));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [code]);

  if (failed || showCode || !src) {
    return (
      <div className="mermaid-wrap" data-testid="mermaid-fallback" data-state={failed ? "failed" : src ? "code" : "loading"}>
        {failed && <div className="mermaid-hint">流程图语法有误，先显示源码</div>}
        {!failed && !src && <div className="mermaid-hint">流程图生成中…</div>}
        {fallback}
        {showCode && src && (
          <button className="ask-later" onClick={() => setShowCode(false)}>
            看图
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="mermaid-wrap" data-testid="mermaid-diagram">
      <img className="mermaid-img" src={src} alt="流程图" />
      <button className="ask-later mermaid-src" onClick={() => setShowCode(true)}>
        看源码
      </button>
    </div>
  );
}
