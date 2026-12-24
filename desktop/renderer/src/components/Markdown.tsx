import { createContext, memo, useContext, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "./Icon";
import { MermaidBlock } from "./MermaidBlock";
import { highlight, parseFence } from "../lib/highlight";
import { api } from "../api";
import { fileUrlToPath } from "../lib/fileLink";

/** 本机文件链接：点开交给主进程（白名单校验在主进程），不走浏览器导航 */
function FileAnchor({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      onClick={e => {
        e.preventDefault();
        const fp = fileUrlToPath(href);
        if (fp) void api.openFilePath(fp);
      }}
    >
      {children}
    </a>
  );
}

const SQL_LANGS = new Set(["sql", "mysql", "pgsql", "postgresql", "postgres", "plpgsql"]);

function CodeBlock({ lang, code, onRunSql }: { lang: string; code: string; onRunSql?: (sql: string) => void }) {
  const [copied, setCopied] = useState(false);
  // 信息串可能是 java，也可能是「74:85:src/Foo.java」这种代码引用：后者表头显示文件和行号，语言按扩展名认
  const fence = useMemo(() => parseFence(lang), [lang]);
  const toks = useMemo(() => highlight(code, fence.lang), [code, fence.lang]);
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span title={fence.path} className="codeblock-name">
          {fence.path ? `${fence.range}  ${fence.path}` : lang || "text"}
        </span>
        {onRunSql && SQL_LANGS.has(lang.toLowerCase()) && (
          <button className="icon-btn sm codeblock-run" data-testid="codeblock-run" title="新开一个查询页，带上这段 SQL 直接运行" style={{ marginLeft: "auto" }} onClick={() => onRunSql(code)}>
            <Icon name="play" size={12} />
            <span>运行</span>
          </button>
        )}
        <button
          className="icon-btn sm"
          title="复制"
          onClick={() => {
            void navigator.clipboard?.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          <Icon name={copied ? "check" : "copy"} size={14} />
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre>
        <code>
          {toks.map((t, i) => (t.c ? <span key={i} className={`tk-${t.c}`}>{t.s}</span> : t.s))}
        </code>
      </pre>
    </div>
  );
}

/** 渲染助手回复的 Markdown。不渲染原始 HTML（react-markdown 默认行为），外链交给主进程打开。 */
/**
 * 「运行 SQL」回调通过 context 传给代码块，而不是闭包进 components：
 * components 里的函数必须是模块级的、引用固定的——否则每次渲染 React 都当成新组件，
 * 把整段回答里的代码块 / 表格 / 流程图全部卸载再重建（AI 每来一个事件就闪一下、高度跳动、滚动条跟着乱滑）。
 */
const RunSqlCtx = createContext<((sql: string) => void) | undefined>(undefined);

function MdCode({ className, children }: { className?: string; children?: ReactNode }) {
  const onRunSql = useContext(RunSqlCtx);
  const code = String(children ?? "").replace(/\n$/, "");
  const lang = /language-(\S+)/.exec(className ?? "")?.[1];
  if (!lang && !code.includes("\n")) {
    // 行内代码里写的网址 / 本机文件链接也要能点开
    if (/^file:\/\/\S+$/i.test(code))
      return (
        <FileAnchor href={code}>
          <code className="inline">{code}</code>
        </FileAnchor>
      );
    return /^https?:\/\/\S+$/i.test(code) ? (
      <a href={code} target="_blank" rel="noreferrer noopener">
        <code className="inline">{code}</code>
      </a>
    ) : (
      <code className="inline">{code}</code>
    );
  }
  if (lang?.toLowerCase() === "mermaid" && code.trim()) return <MermaidBlock code={code} fallback={<CodeBlock lang="mermaid" code={code} />} />;
  return <CodeBlock lang={lang ?? ""} code={code} onRunSql={onRunSql} />;
}

const MD_COMPONENTS: Components = {
  pre: ({ children }) => <>{children}</>,
  code: MdCode,
  a: ({ href, children }) =>
    href && fileUrlToPath(href) ? (
      <FileAnchor href={href}>{children}</FileAnchor>
    ) : (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    ),
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};
const MD_PLUGINS = [remarkGfm];

/** 文本没变就不重渲染：历史回答不会因为后面的事件到来而重新解析、重新排版 */
export const Markdown = memo(function Markdown({ text, onRunSql }: { text: string; onRunSql?: (sql: string) => void }) {
  return (
    <div className="md">
      <RunSqlCtx.Provider value={onRunSql}>
        <ReactMarkdown remarkPlugins={MD_PLUGINS} components={MD_COMPONENTS}>
          {text}
        </ReactMarkdown>
      </RunSqlCtx.Provider>
    </div>
  );
});
