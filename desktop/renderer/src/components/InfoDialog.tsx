import { useEffect, useState } from "react";
import type { RepoInfo } from "../../../shared/api";
import { docKind, prdUrlError, taskUrl, type Task, type TaskDoc } from "../lib/taskStore";
import { Icon, type IconName } from "./Icon";

const DOC_KIND: Record<ReturnType<typeof docKind>, { label: string; icon: IconName }> = {
  url: { label: "URL", icon: "link" },
  path: { label: "路径", icon: "folder" },
  text: { label: "文本", icon: "file" },
};

export interface InfoDialogProps {
  task: Task;
  repos: RepoInfo[];
  /** 来源名（飞书项目 / 钉钉待办） */
  sourceText: string;
  /** 排期的文字 */
  schedule: string;
  onClose: () => void;
  onSave: (patch: Partial<Task>) => void;
  /** 改关联仓库（会自动切分支并拉最新代码） */
  onRepos: (names: string[]) => void;
}

/** 任务基本信息：改标题、补 REQ-ID、换目标仓库；来源链接创建后不可改 */
export function InfoDialog({ task, repos, sourceText, schedule, onClose, onSave, onRepos }: InfoDialogProps) {
  const url = taskUrl(task);
  const [title, setTitle] = useState(task.title);
  const [reqId, setReqId] = useState(task.reqId ?? "");
  const [prd, setPrd] = useState(task.prdUrl ?? "");
  const prdErr = prdUrlError(prd);
  // 任务文档（原来「上下文」弹窗里的第二个标签页，已并进这里）：清单发给 AI 前一起带上，增删立即保存（与原来一致，不等底部「保存」）
  const docs = task.docs ?? [];
  const [docTitle, setDocTitle] = useState("");
  const [docContent, setDocContent] = useState("");
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const addDoc = () => {
    const c = docContent.trim();
    if (!c) return;
    const t = docTitle.trim() || c.replace(/\s+/g, " ").slice(0, 24);
    onSave({ docs: [...docs, { id: `d${Date.now().toString(36)}`, title: t, content: c, added: Date.now() }] });
    setDocTitle("");
    setDocContent("");
  };
  const delDoc = (id: string) => onSave({ docs: docs.filter(d => d.id !== id) });
  const DocRow = ({ d }: { d: TaskDoc }) => {
    const k = DOC_KIND[docKind(d.content)];
    const isOpen = openDoc === d.id;
    return (
      <div className={`cx-item${isOpen ? " open" : ""}`} data-testid="ctx-doc">
        <button className="cx-item-head" onClick={() => setOpenDoc(isOpen ? null : d.id)} aria-expanded={isOpen}>
          <Icon name={k.icon} size={14} />
          <b>{d.title}</b>
          <span className="cx-preview">{d.content.replace(/\s+/g, " ")}</span>
          <span className="cx-tag">{k.label}</span>
        </button>
        <button className="cx-del" onClick={() => delDoc(d.id)} title="删除" aria-label="删除">
          <Icon name="trash" size={14} />
        </button>
        {isOpen && (k.label === "URL" ? <a className="cx-full cx-linkfull" href={d.content.trim()} target="_blank" rel="noreferrer">{d.content.trim()}</a> : <pre className="cx-full">{d.content}</pre>)}
      </div>
    );
  };
  const current = task.repos[0] ?? "";
  const [repo, setRepo] = useState(current);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const ok = title.trim().length > 0 && !prdErr;
  const save = () => {
    if (!ok) return;
    onSave({ title: title.trim(), reqId: reqId.trim() || undefined, prdUrl: prd.trim() || undefined });
    // 选了另一个仓库：它排到第一位（其余已关联的保留）
    if (repo !== current) onRepos(repo ? [repo, ...task.repos.filter(n => n !== repo)] : task.repos.filter(n => n !== current));
    onClose();
  };
  const meta: Array<[string, string]> = [
    ["来源", sourceText],
    ...(task.source === "manual" ? [] : ([["工作项 ID", task.itemId]] as Array<[string, string]>)),
    ...(task.node ? ([["节点", task.node]] as Array<[string, string]>) : []),
    ["排期", schedule],
    ...(task.sub ? ([["备注", task.sub]] as Array<[string, string]>) : []),
    ["创建于", new Date(task.created).toLocaleString("zh-CN")],
  ];
  const known = repos.some(r => r.name === repo);

  return (
    <div className="modal-mask" data-testid="info-dialog" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal cx-modal" role="dialog" aria-label="任务基本信息">
        <div className="cx-head">
          <h3>任务基本信息</h3>
          <button className="cx-x" onClick={onClose} aria-label="关闭">
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="if-field">
          <label className="cx-label" htmlFor="if-title">
            任务标题 <i className="req">*</i>
          </label>
          <input id="if-title" className="cx-input" autoFocus value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => e.key === "Enter" && save()} data-testid="info-title" />
        </div>

        {url && (
          <div className="if-field">
            <label className="cx-label" htmlFor="if-url">
              {sourceText}链接
            </label>
            <input id="if-url" className="cx-input" value={url} readOnly disabled data-testid="info-url" />
            <span className="if-hint">需求身份创建后不可改，需要请新建任务</span>
          </div>
        )}

        <div className="if-field">
          <label className="cx-label" htmlFor="if-req">
            REQ-ID
          </label>
          <input id="if-req" className="cx-input" value={reqId} onChange={e => setReqId(e.target.value)} placeholder="暂无 REQ-ID，可后补" data-testid="info-reqid" />
        </div>

        <div className="if-field">
          <label className="cx-label" htmlFor="if-prd">
            PRD 链接 <span className="adv-opt">（选填）</span>
          </label>
          <input id="if-prd" className="cx-input" value={prd} onChange={e => setPrd(e.target.value)} placeholder="https://xxx.feishu.cn/wiki/…" spellCheck={false} data-testid="info-prd" />
          {prdErr ? <span className="if-hint" style={{ color: "var(--bad)" }}>{prdErr}</span> : <span className="if-hint">会随任务说明发给 AI，方案设计会写进「PRD 链接」；更多文档在下面的「任务文档」里加</span>}
        </div>

        <div className="if-field" data-testid="info-docs">
          <span className="cx-label">
            任务文档 <span className="num" data-testid="info-docs-num">{docs.length + (task.context.trim() ? 1 : 0)}</span>
          </span>
          <span className="if-hint">每次发给 AI 前都会带上这些清单；链接和本机文件由 AI 按需读取（点条目看全文）</span>
          {task.context.trim() && (
            <div className="cx-item" data-testid="ctx-legacy">
              <button className="cx-item-head" onClick={() => setOpenDoc(openDoc === "legacy" ? null : "legacy")} aria-expanded={openDoc === "legacy"}>
                <Icon name="file" size={14} />
                <b>补充说明</b>
                <span className="cx-preview">{task.context.replace(/\s+/g, " ")}</span>
                <span className="cx-tag">文本</span>
              </button>
              <button className="cx-del" onClick={() => onSave({ context: "" })} title="删除" aria-label="删除">
                <Icon name="trash" size={14} />
              </button>
              {openDoc === "legacy" && <pre className="cx-full">{task.context}</pre>}
            </div>
          )}
          {docs.map(d => (
            <DocRow key={d.id} d={d} />
          ))}
          <div className="cx-form-title">
            <Icon name="plus" size={14} /> 添加新文档
          </div>
          <label className="cx-label" htmlFor="if-doc-title">
            标题
          </label>
          <input id="if-doc-title" className="cx-input" value={docTitle} onChange={e => setDocTitle(e.target.value)} placeholder="如：后端技术方案 / 设计稿 / 开发补充" data-testid="ctx-title" />
          <label className="cx-label" htmlFor="if-doc-content">
            内容
          </label>
          <textarea
            id="if-doc-content"
            className="cx-input cx-area"
            value={docContent}
            onChange={e => setDocContent(e.target.value)}
            onKeyDown={e => e.key === "Enter" && (e.ctrlKey || e.metaKey) && addDoc()}
            placeholder="贴 URL / 给绝对路径 / 直接写文本"
            data-testid="ctx-content"
          />
          <div className="cx-form-foot">
            <span className="cx-hint">Ctrl+Enter 添加</span>
            <button className="cx-add" onClick={addDoc} disabled={!docContent.trim()} data-testid="ctx-add">
              添加
            </button>
          </div>
        </div>

        <div className="if-field">
          <label className="cx-label" htmlFor="if-repo">
            目标仓库
          </label>
          <div className="if-select">
            <select id="if-repo" className="cx-input" value={repo} onChange={e => setRepo(e.target.value)} data-testid="info-repo">
              <option value="">未关联</option>
              {!known && repo && <option value={repo}>{repo}（已不在配置里）</option>}
              {repos.map(r => (
                <option key={r.name} value={r.name}>
                  {r.name}　{r.path}
                </option>
              ))}
            </select>
            <Icon name="down" size={14} />
          </div>
          {task.repos.length > 1 && <span className="if-hint">还关联了 {task.repos.length - 1} 个其他仓库，可在「关联仓库」里调整</span>}
        </div>

        <dl className="if-meta">
          {meta.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className={k === "工作项 ID" ? "mono" : ""}>{v}</dd>
            </div>
          ))}
        </dl>

        <div className="if-foot">
          <button className="if-btn" onClick={onClose}>
            取消
          </button>
          <button className="if-btn primary" onClick={save} disabled={!ok} data-testid="info-save">
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
