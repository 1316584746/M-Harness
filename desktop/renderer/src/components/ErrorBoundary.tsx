import { Component, type ErrorInfo, type ReactNode } from "react";

/** 界面渲染出错时的兜底：不让整个窗口变成白屏，给出原因和「重新加载」；对话记录在本地存着，重新加载不会丢 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("界面渲染出错：", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ padding: 32, color: "var(--fg, #ddd)", fontSize: 14, lineHeight: 1.7, maxWidth: 720 }}>
        <h3 style={{ margin: "0 0 8px" }}>界面出错了</h3>
        <div style={{ opacity: 0.8, marginBottom: 12 }}>这一屏渲染时出了错，对话和任务数据都在本地，没有丢。点「重新加载」一般就能恢复。</div>
        <pre style={{ whiteSpace: "pre-wrap", opacity: 0.7, fontSize: 12, maxHeight: 200, overflow: "auto" }}>{String(error.stack ?? error.message).slice(0, 1500)}</pre>
        <button onClick={() => location.reload()} style={{ marginTop: 12, padding: "6px 16px", cursor: "pointer" }}>
          重新加载
        </button>
      </div>
    );
  }
}
