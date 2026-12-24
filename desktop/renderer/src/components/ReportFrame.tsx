import { useEffect, useState } from "react";
import { api } from "../api";
import { fileUrlToPath } from "../lib/fileLink";

/**
 * 产物栏内嵌展示本地 HTML 交付物（CR 报告等）：主进程读文件（只允许数据目录内的
 * html、限大小），iframe 沙箱放（sandbox 为空 = 禁脚本，报告里的导航锚点照常跳）。
 * 打印 / 存 PDF 走对话里的链接（系统浏览器打开）。
 */
export function ReportFrame({ url }: { url: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [fail, setFail] = useState(false);

  useEffect(() => {
    let alive = true;
    setHtml(null);
    setFail(false);
    const p = fileUrlToPath(url);
    if (!p) {
      setFail(true);
      return;
    }
    void api
      .readTextFile(p)
      .then(t => {
        if (!alive) return;
        if (t) setHtml(t);
        else setFail(true);
      })
      .catch(() => alive && setFail(true));
    return () => {
      alive = false;
    };
  }, [url]);

  if (fail) return <div className="out-empty">报告文件打不开，点对话里的报告链接用浏览器打开。</div>;
  if (!html) return <div className="out-empty">报告加载中…</div>;
  return <iframe className="report-frame" title="报告" sandbox="" srcDoc={html} />;
}
