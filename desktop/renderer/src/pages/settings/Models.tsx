import { useEffect, useMemo, useRef, useState } from "react";
import type { AppState, KeyProbeDTO, ProviderAccountDTO } from "../../../../shared/api";
import { api } from "../../api";
import { Icon } from "../../components/Icon";
import { Req, useRequired } from "../../components/Required";
import { SearchSelect } from "../../components/SearchSelect";
import { envVarFor, useConfigEditor, type Cfg } from "../../lib/configEdit";
import { normalizeEndpoint } from "../../../../shared/endpoint";
import { accountLabel } from "../../../../../src/tools/provider-account-meta";
import { PRICE_TAG_LABEL, type ModelPriceTag } from "../../../../../src/models/model-pricing";

const TYPE_LABEL: Record<string, string> = {
  "openai-compat": "OpenAI 兼容",
  anthropic: "Anthropic",
  google: "Google Gemini",
  "google-antigravity": "Google Antigravity",
  "cursor-sdk": "Cursor SDK",
  cli: "命令行 Agent",
};
const PRESETS = ["codex", "cursor-cli", "claude-code", "antigravity"];
/** 预设名 → 实际命令名（与后端 CLI_PRESETS 对齐，仅文案展示用，让用户看清留空时跑的是哪个命令） */
const PRESET_COMMAND: Record<string, string> = { codex: "codex", "cursor-cli": "cursor-agent", "claude-code": "claude", antigravity: "agy" };
const HAS_KEY = new Set(["openai-compat", "anthropic", "cursor-sdk"]);
/** Google 两类走本机 ACP CLI，不需要 API Key */
const ACP_CLI = new Set(["google", "google-antigravity"]);
interface Draft {
  apiKey: string;
  baseURL: string;
  model: string;
  preset: string;
  command: string;
  /** Cursor：思考强度（空 = 模型默认） */
  effort: string;
  /** Cursor：快速模式（空 = 模型默认，"1" 开，"0" 关） */
  fast: string;
  /** Google Antigravity：单次任务 token 上限（空 = 不限制；ACP 模式下已忽略） */
  maxTotalTokens: string;
}

const fastOf = (v: unknown) => (v === true ? "1" : v === false ? "0" : "");

export function Field({ label, hint, required, children }: { label: string; hint?: React.ReactNode; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="field">
      <div className="field-label">
        {label}
        {required && <Req />}
      </div>
      {hint && <div className="field-hint">{hint}</div>}
      {children}
    </div>
  );
}

export function KeyInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="inputrow">
      <input className="input mono" type={show ? "text" : "password"} value={value} placeholder={placeholder ?? "粘贴 API Key"} autoComplete="off" spellCheck={false} onChange={e => onChange(e.target.value)} />
      <button className="btn icon" type="button" onClick={() => setShow(!show)} title={show ? "隐藏" : "显示"}>
        <Icon name={show ? "eyeOff" : "eye"} size={16} />
      </button>
    </div>
  );
}

/** 该厂商下登录成功过的账号：下拉切换；校验成功后自动记入 */
function KeyAccounts({
  type,
  baseURL,
  apiKey,
  onPick,
  probe,
}: {
  type: string;
  baseURL: string;
  apiKey: string;
  onPick: (key: string) => void;
  probe: ReturnType<typeof useKeyProbe>;
}) {
  const [list, setList] = useState<ProviderAccountDTO[]>([]);
  const load = () => void api.listProviderAccounts(type, baseURL || undefined).then(setList).catch(() => setList([]));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, baseURL]);
  // 仅在「当前 Key 的校验结果刚变为 ok」时记入；不能把 apiKey 放进依赖——
  // 下拉换 Key 后首帧父组件 probe 仍是上一把的 ok，会把新 Key 记成旧账号的姓名。
  useEffect(() => {
    if (probe.status !== "ok" || !probe.res?.ok || apiKey.trim().length < 8) return;
    const u = probe.res.user ?? {};
    void api
      .rememberProviderAccount({
        type,
        baseURL: baseURL || undefined,
        apiKey,
        ...(u.name ? { name: u.name } : {}),
        ...(u.email ? { email: u.email } : {}),
        ...(u.keyName ? { keyName: u.keyName } : {}),
      })
      .then(setList)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 见上：只跟 probe 结果走
  }, [probe.status, probe.res]);

  if (!list.length) return null;
  const options = list.map(a => ({ value: a.apiKey, label: accountLabel(a), hint: a.email && a.name ? a.email : undefined }));
  const known = list.some(a => a.apiKey === apiKey);
  return (
    <div className="key-accounts" data-testid="key-accounts">
      <SearchSelect
        value={known ? apiKey : ""}
        onChange={v => onPick(v)}
        options={options}
        placeholder="选择已登录过的账号"
        searchPlaceholder="搜索姓名 / 邮箱 / 密钥名"
        testid="key-account-pick"
        allowCustom={false}
      />
      {known && (
        <button
          className="btn icon"
          type="button"
          title="从已记列表里去掉这个账号（不影响当前输入框和 .env）"
          data-testid="key-account-forget"
          onClick={() => void api.forgetProviderAccount({ type, baseURL: baseURL || undefined, apiKey }).then(setList)}
        >
          <Icon name="trash" size={14} />
        </button>
      )}
    </div>
  );
}

interface ProbeState {
  status: "idle" | "loading" | "ok" | "bad";
  res?: KeyProbeDTO;
}

/** Key / Base URL / ACP 命令一变化就自动校验并拉模型列表（防抖 0.6 秒，旧请求结果会被丢弃） */
function useKeyProbe(type: string, baseURL: string, apiKey: string, command = "") {
  const [st, setSt] = useState<ProbeState>({ status: "idle" });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const delay = useRef(600);
  useEffect(() => {
    const key = apiKey.trim();
    const url = baseURL.trim();
    const cmd = command.trim();
    const readyAcp = ACP_CLI.has(type);
    const readyKey = HAS_KEY.has(type) && key.length >= 8 && (type !== "openai-compat" || /^https?:\/\//i.test(url));
    const my = ++seq.current;
    if (!readyAcp && !readyKey) {
      setSt({ status: "idle" });
      return;
    }
    setSt(s => ({ status: "loading", res: s.res }));
    const wait = delay.current;
    delay.current = 600;
    const t = setTimeout(async () => {
      const r = await api.listModels(
        readyAcp ? { type, ...(cmd ? { command: cmd } : {}), ...(type === "google" && key ? { apiKey: key } : {}) } : { type, baseURL: url, apiKey: key },
      );
      if (my === seq.current) setSt({ status: r.ok ? "ok" : "bad", res: r });
    }, wait);
    return () => clearTimeout(t);
  }, [type, baseURL, apiKey, command, tick]);
  return {
    ...st,
    models: st.res?.models ?? [],
    labels: st.res?.labels ?? {},
    pricing: st.res?.pricing ?? ({} as Record<string, ModelPriceTag>),
    refresh: () => {
      delay.current = 0;
      setTick(n => n + 1);
    },
  };
}

export function fmtDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Key 下方的账号信息框：姓名 / 邮箱 / 密钥名 / 创建日期，或校验状态 */
function KeyInfo({ probe, acp }: { probe: ReturnType<typeof useKeyProbe>; acp?: boolean }) {
  if (probe.status === "idle") return null;
  if (probe.status === "loading" && !probe.res?.ok)
    return (
      <div className="keyinfo loading" data-testid="key-info">
        <Icon name="refresh" size={15} />
        <div>正在检测并加载模型…</div>
      </div>
    );
  if (probe.status === "bad" || !probe.res?.ok)
    return (
      <div className="keyinfo bad" data-testid="key-info">
        <Icon name="alert" size={15} />
        <div>{probe.res?.error ?? "验证失败"}</div>
      </div>
    );
  const u = probe.res.user ?? {};
  return (
    <div className="keyinfo" data-testid="key-info">
      <Icon name="user" size={15} />
      <div>
        {(u.name || u.email) && (
          <div>
            {u.name && <span className="ki-name">{u.name}</span>}
            {u.email && <span className="ki-sub">{u.email}</span>}
          </div>
        )}
        {(u.keyName || u.createdAt) && (
          <div>
            {u.keyName && <>密钥「{u.keyName}」</>}
            {u.keyName && u.createdAt && "· "}
            {u.createdAt && <>创建于 {fmtDate(u.createdAt)}</>}
          </div>
        )}
        {u.note && <div className="ki-sub">{u.note}</div>}
        {acp ? <div className="ki-sub">固定目录 {probe.models.length} 个模型（能不能用以 CLI 登录的账号为准）</div> : <div className="ki-sub">已加载 {probe.models.length} 个可用模型</div>}
      </div>
    </div>
  );
}

/** 默认模型：拿到列表后是下拉框；没有列表时退回手填 */
function ModelPicker({
  value,
  onChange,
  probe,
  placeholder,
  listId,
  reqKey,
  invalid,
}: {
  value: string;
  onChange: (v: string) => void;
  probe: ReturnType<typeof useKeyProbe>;
  placeholder?: string;
  listId: string;
  reqKey?: string;
  invalid?: boolean;
}) {
  const { models, labels, pricing } = probe;
  const options = useMemo(
    () => [
      ...(value && !models.includes(value) ? [{ value, label: value, hint: "当前，不在列表中" }] : []),
      ...models.map(m => ({ value: m, label: labels[m] ?? m, hint: labels[m] ? m : undefined, tag: pricing[m] ? PRICE_TAG_LABEL[pricing[m]] : undefined, tagKind: pricing[m] })),
    ],
    [models, labels, pricing, value],
  );
  return (
    <div className="inputrow">
      {models.length > 0 ? (
        <SearchSelect mono allowCustom value={value} onChange={onChange} options={options} placeholder="请选择模型" searchPlaceholder="搜索模型名称或 id" invalid={invalid} reqKey={reqKey} testid={`model-pick-${listId}`} />
      ) : (
        <input className={invalid ? "input mono invalid" : "input mono"} data-req={reqKey} value={value} placeholder={placeholder ?? "模型名称"} onChange={e => onChange(e.target.value)} />
      )}
      <button className="btn" type="button" onClick={probe.refresh} disabled={probe.status === "loading" || probe.status === "idle"} title="重新验证并获取模型列表">
        <Icon name="refresh" size={14} /> 刷新
      </button>
    </div>
  );
}

/** 内置提供方（默认配置里自带的）；其余都算自定义 */
export const BUILTIN = new Set(["deepseek", "openai", "claude", "codex", "cursor", "opencode"]);

export function ProviderCard({
  name,
  conf,
  info,
  cfgSetters,
  isDefault,
  onRemoved,
}: {
  name: string;
  conf: Cfg;
  info?: AppState["providers"][number];
  cfgSetters: ReturnType<typeof useConfigEditor> & { onChanged: () => void };
  isDefault: boolean;
  onRemoved: () => void;
}) {
  const type: string = conf.type;
  const envVar = envVarFor(name, conf.apiKey);
  // Google Gemini 的可选 API Key 不走 apiKey 字段、走 env 透传给 gemini 子进程；变量名优先认配置里已写的那一个
  const googleKeyVar = (/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/.exec(typeof conf.env?.GEMINI_API_KEY === "string" ? conf.env.GEMINI_API_KEY : "")?.[1]) || envVar;
  const initial: Draft = {
    apiKey: "",
    baseURL: conf.baseURL ?? "",
    model: conf.model ?? "",
    preset: conf.preset ?? "",
    command: conf.command ?? "",
    effort: conf.effort ?? "",
    fast: fastOf(conf.fast),
    maxTotalTokens: conf.maxTotalTokens ? String(conf.maxTotalTokens) : "",
  };
  const [orig, setOrig] = useState<Draft>(initial);
  const [d, setD] = useState<Draft>(initial);
  const isGoogle = ACP_CLI.has(type);
  const probe = useKeyProbe(type, d.baseURL, d.apiKey, d.command);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // 读出已保存的 Key（来自 .env）；Google Gemini 的可选 API Key 同样读，只是变量名走 env 透传的那个
  useEffect(() => {
    if (!HAS_KEY.has(type) && type !== "google") return;
    const literal = typeof conf.apiKey === "string" && conf.apiKey && !/^\$\{/.test(conf.apiKey) ? conf.apiKey : null;
    if (literal !== null && HAS_KEY.has(type)) {
      // 配置里直接写了明文 Key：原样显示；改动并保存后会迁移到 .env
      setOrig(o => ({ ...o, apiKey: literal }));
      setD(x => ({ ...x, apiKey: literal }));
      return;
    }
    void api.getSecret(type === "google" ? googleKeyVar : envVar).then(v => {
      setOrig(o => ({ ...o, apiKey: v }));
      setD(x => ({ ...x, apiKey: v }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, envVar, conf.apiKey]);

  // 外部配置变化（如在「配置文件」里手改）时同步
  const sig = JSON.stringify([conf.baseURL, conf.model, conf.preset, conf.command, conf.effort, conf.fast, conf.maxTotalTokens]);
  useEffect(() => {
    const synced = {
      baseURL: conf.baseURL ?? "",
      model: conf.model ?? "",
      preset: conf.preset ?? "",
      command: conf.command ?? "",
      effort: conf.effort ?? "",
      fast: fastOf(conf.fast),
      maxTotalTokens: conf.maxTotalTokens ? String(conf.maxTotalTokens) : "",
    };
    setOrig(o => ({ ...o, ...synced }));
    setD(x => ({ ...x, ...synced }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  const dirty = (Object.keys(d) as Array<keyof Draft>).some(k => d[k] !== orig[k]);
  const set = (k: keyof Draft, v: string) => {
    setD({ ...d, [k]: v });
    setMsg(null);
    req.clear(k);
  };

  const req = useRequired();
  const modelRequired = type === "openai-compat" || type === "anthropic" || type === "google" || type === "google-antigravity";
  // 类型和地址对不上（选了 OpenAI 兼容却填了 …/anthropic）：运行时按地址判断协议，这里显示真实协议，保存时一并纠正
  const real = type === "openai-compat" || type === "anthropic" ? normalizeEndpoint(type, d.baseURL) : { type, baseURL: d.baseURL, notes: [] as string[] };
  // 徽章要反映真实可用性：Gemini 配了 Key 就走 Key 登录（不再是「未验登录」），Antigravity 探到已登录就亮「已登录」
  const googleKeyReady = type === "google" && d.apiKey.trim().length > 0;
  const agyLoggedIn = type === "google-antigravity" && (probe.res?.user?.note ?? "").startsWith("已登录");
  const [testing, setTesting] = useState(false);
  const [agyBusy, setAgyBusy] = useState(false);
  /** 一键登录 agy：浏览器授权期间按钮转等待态；成功后自动跑一次检测刷新登录状态，失败把原因原样显示 */
  const doAgyLogin = async () => {
    setAgyBusy(true);
    setMsg({ ok: true, text: "正在打开浏览器，请在浏览器里用 Google 账号完成 agy 授权…" });
    try {
      const r = await api.integrationLogin("agy");
      if (!r.ok) setMsg({ ok: false, text: r.message || "登录未完成（已取消或被拒绝）" });
      else await test();
    } catch (e: any) {
      setMsg({ ok: false, text: `登录失败：${e?.message ?? e}` });
    } finally {
      setAgyBusy(false);
    }
  };
  const [geminiBusy, setGeminiBusy] = useState(false);
  /** 登录 gemini：它没法脚本化抓授权链接，只能拉起真实终端让用户在界面里选 Login with Google；打开后不自动复检（人还没登完），回卡片点「检测 CLI」刷新 */
  const doGeminiLogin = async () => {
    setGeminiBusy(true);
    setMsg({ ok: true, text: "正在打开终端，请在终端里的 gemini 界面选择 Login with Google，用浏览器完成登录…" });
    try {
      const r = await api.integrationLogin("gemini");
      setMsg(r.ok ? { ok: true, text: r.message || "已打开终端，请在里面完成 Login with Google" } : { ok: false, text: r.message || "打开终端失败" });
    } catch (e: any) {
      setMsg({ ok: false, text: `登录失败：${e?.message ?? e}` });
    } finally {
      setGeminiBusy(false);
    }
  };
  const test = async () => {
    setTesting(true);
    setMsg(null);
    const r = await api.testModel({
      type,
      ...(isGoogle
        ? { model: d.model, ...(d.command.trim() ? { command: d.command.trim() } : {}), ...(type === "google" && d.apiKey.trim() ? { apiKey: d.apiKey } : {}) }
        : { baseURL: d.baseURL, apiKey: d.apiKey, model: d.model, ...(type === "openai-compat" && d.effort ? { effort: d.effort } : {}) }),
    });
    setTesting(false);
    setMsg(r.ok ? { ok: true, text: `${isGoogle ? `CLI 可启动（${r.ms} ms）` : `测试成功（${r.ms} ms）`}${r.notes?.length ? "；" + r.notes.join("；") : ""}` } : { ok: false, text: `测试没通过：${r.error}` });
  };
  const save = async () => {
    const miss = req.check([
      ...(type === "openai-compat" ? [{ key: "baseURL", label: "Base URL", ok: !!d.baseURL.trim() }] : []),
      ...(modelRequired ? [{ key: "model", label: "默认模型", ok: !!d.model.trim() }] : []),
      ...(type === "cli" && !d.preset ? [{ key: "command", label: "命令", ok: !!d.command.trim() }] : []),
    ]);
    if (miss) return setMsg({ ok: false, text: miss });
    setBusy(true);
    const keyChanged = HAS_KEY.has(type) && d.apiKey !== orig.apiKey;
    const googleKeyChanged = type === "google" && d.apiKey !== orig.apiKey;
    if (keyChanged || googleKeyChanged) {
      const s = await api.setSecret(type === "google" ? googleKeyVar : envVar, d.apiKey);
      if (!s.ok) {
        setBusy(false);
        return setMsg({ ok: false, text: s.error ?? "保存 Key 失败" });
      }
    }
    const r = await cfgSetters.update(c => {
      c.defaultProvider = name; // 保存即设为全局使用的 Agent
      const p = c.providers[name];
      if (keyChanged) p.apiKey = "${" + envVar + "}";
      if (type === "openai-compat" || type === "anthropic") {
        const n = normalizeEndpoint(type, d.baseURL);
        p.type = n.type;
        if (n.baseURL) p.baseURL = n.baseURL;
        else if (n.type === "anthropic") delete p.baseURL;
      }
      if (isGoogle) {
        delete p.baseURL;
        delete p.apiKey;
        delete p.maxTotalTokens;
        if (d.command.trim()) p.command = d.command.trim();
        else delete p.command;
        if (type === "google") {
          // API Key 走 env 透传给 gemini 子进程（免终端登录）；清空则摘掉这个 env，其余 env 原样保留
          if (d.apiKey.trim()) p.env = { ...(p.env ?? {}), GEMINI_API_KEY: "${" + googleKeyVar + "}" };
          else if (p.env) {
            delete p.env.GEMINI_API_KEY;
            if (!Object.keys(p.env).length) delete p.env;
          }
        }
      }
      if (type !== "cli") {
        if (d.model) p.model = d.model;
        else if (type === "cursor-sdk") delete p.model;
      }
      if (type === "cursor-sdk") {
        if (d.fast) p.fast = d.fast === "1";
        else delete p.fast;
      }
      if (type === "openai-compat" || type === "cursor-sdk") {
        // 思考强度（Thinking）：openai-compat 走 reasoning_effort；不填 = 模型默认
        if (d.effort) p.effort = d.effort;
        else delete p.effort;
      }
      if (type === "cli") {
        if (d.preset) p.preset = d.preset;
        else delete p.preset;
        if (d.command) p.command = d.command;
        else delete p.command;
      }
    });
    setBusy(false);
    if (r.ok) {
      setOrig(d);
      setMsg({ ok: true, text: "已保存，并设为全局使用的 Agent（新对话默认使用它）" });
    } else setMsg({ ok: false, text: r.error ?? "保存失败" });
  };

  const remove = async () => {
    if (!confirm(`删除提供方「${name}」？（.env 里的 Key 不会被删除）`)) return;
    const r = await cfgSetters.update(c => {
      delete c.providers[name];
      if (c.defaultProvider === name) c.defaultProvider = Object.keys(c.providers)[0] ?? "";
    });
    if (!r.ok) setMsg({ ok: false, text: r.error ?? "删除失败" });
    else onRemoved();
  };

  return (
    <div className="pcard" data-testid={`provider-card-${name}`}>
      <div className="pcard-head">
        <div className="pcard-name">{name}</div>
        <span className="tag">{TYPE_LABEL[real.type] ?? TYPE_LABEL[type] ?? type}</span>
        {info?.problem ? (
          <span className="chip bad">{info.problem}</span>
        ) : isGoogle && (googleKeyReady || agyLoggedIn) ? (
          <span className="chip ok" title={googleKeyReady ? "已配置 API Key，走 Key 登录（免终端登录）；仍需本机安装 gemini CLI" : "已登录（agy login --status 确认）"}>
            {googleKeyReady ? "API Key已配置" : "已登录"}
          </span>
        ) : isGoogle ? (
          <span
            className="chip warn"
            title={
              type === "google-antigravity"
                ? "只确认本机 agy 可启动，未验证登录状态；未登录时对话会失败。登录：在终端运行 agy login，用 Google 账号在浏览器授权一次（agy login --status 查状态）"
                : "只确认本机 gemini 可启动，未验证登录状态；未登录时对话会失败。登录：点下方「登录 gemini」在终端里选 Login with Google，或填 API Key 走 Key 登录（免终端登录）"
            }
          >
            未验登录
          </span>
        ) : (
          <span className="chip ok">可用</span>
        )}
        {isDefault && <span className="chip run">全局使用中</span>}
        <span className="spacer" />
        {!BUILTIN.has(name) && (
          <button className="icon-btn sm" onClick={remove} title="删除该提供方">
            <Icon name="trash" size={14} />
          </button>
        )}
      </div>

      {HAS_KEY.has(type) && (
        <Field label="API Key" hint={<>保存在 <code>.env</code>（{envVar}），下拉可切换已记住的账号</>}>
          <KeyAccounts type={type} baseURL={d.baseURL} apiKey={d.apiKey} probe={probe} onPick={v => set("apiKey", v)} />
          <KeyInput value={d.apiKey} onChange={v => set("apiKey", v)} />
          <KeyInfo probe={probe} />
        </Field>
      )}

      {type === "google" && (
        <Field
          label="API Key（可选）"
          hint={<>填了就走 Key 登录，不用在终端里登录 Gemini；保存在 <code>.env</code>（{googleKeyVar}），在 Google AI Studio 创建的 Key。不填则用下方「登录 gemini」走账号登录，二选一</>}
        >
          <KeyInput value={d.apiKey} onChange={v => set("apiKey", v)} />
        </Field>
      )}

      {isGoogle && (
        <Field
          label="CLI 命令"
          hint={
            type === "google-antigravity"
              ? "留空默认 agy（ACP 读本机工作区），常见安装位置会自动查找（不用改 PATH），找不到时才填绝对路径。登录：终端运行 agy login，浏览器里用 Google 账号授权一次"
              : "留空默认 gemini（ACP 读本机工作区），常见安装位置会自动查找（不用改 PATH），找不到时才填绝对路径。登录：点下方「登录 gemini」在终端里选 Login with Google，或填上方 API Key 走 Key 登录"
          }
        >
          <input
            className="input mono"
            data-testid={`acp-cmd-${name}`}
            value={d.command}
            placeholder={type === "google-antigravity" ? "agy" : "gemini"}
            onChange={e => set("command", e.target.value)}
          />
          <KeyInfo probe={probe} acp />
        </Field>
      )}

      {(type === "openai-compat" || type === "anthropic") && (
        <Field
          label="Base URL"
          required={type === "openai-compat"}
          hint={
            type === "anthropic"
              ? "留空使用官方地址"
              : "OpenCode 按量用 Zen、Go 套餐用 Go 地址，两者不能混用（混了会 402/429）；官方推理地址会自动规整"
          }
        >
          <input
            className={req.cls("baseURL", "input mono")}
            data-req="baseURL"
            value={d.baseURL}
            placeholder={type === "anthropic" ? "https://api.anthropic.com" : "https://opencode.ai/zen/v1"}
            onChange={e => set("baseURL", e.target.value)}
          />
        </Field>
      )}

      {type !== "cli" && (
        <Field label="默认模型" required={modelRequired}>
          <ModelPicker
            value={d.model}
            onChange={v => set("model", v)}
            probe={probe}
            placeholder={type === "cursor-sdk" ? "composer-2.5" : type === "google-antigravity" ? "gemini-4-hydrogen" : "模型名称"}
            listId={name}
            reqKey="model"
            invalid={req.bad.includes("model")}
          />
        </Field>
      )}

      {type === "openai-compat" && (
        <Field label="Thinking（思考强度）" hint="不填 = 模型默认；级别越高想得越久、越慢（仅支持的模型有效）">
          <select className="input" data-testid={`oai-effort-${name}`} value={d.effort} onChange={e => set("effort", e.target.value)}>
            <option value="">默认（模型自己定）</option>
            <option value="low">low（想得最少、最快）</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="max">max（想得最多、最慢）</option>
          </select>
        </Field>
      )}

      {type === "cursor-sdk" && (
        <>
          <Field label="思考强度" hint="越低越快、越高越慢（仅支持的模型有效）">
            <select className="input" data-testid={`cursor-effort-${name}`} value={d.effort} onChange={e => set("effort", e.target.value)}>
              <option value="">模型默认（Grok 4.7 是「高」）</option>
              <option value="low">低（最快）</option>
              <option value="medium">中</option>
              <option value="high">高</option>
              <option value="xhigh">超高（最慢）</option>
            </select>
          </Field>
          <Field label="快速模式" hint="出字更快、用量更高（仅支持的模型有效）">
            <select className="input" data-testid={`cursor-fast-${name}`} value={d.fast} onChange={e => set("fast", e.target.value)}>
              <option value="">模型默认</option>
              <option value="1">开</option>
              <option value="0">关</option>
            </select>
          </Field>
        </>
      )}

      {type === "cli" && (
        <>
          <Field
            label="预设"
            hint={
              d.preset === "antigravity"
                ? "先装 agy 并在终端 agy login 登录一次（浏览器授权）；无头模式：agy -p"
                : undefined
            }
          >
            <select className="input" value={d.preset} onChange={e => set("preset", e.target.value)}>
              <option value="">自定义命令</option>
              {PRESETS.map(p => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="命令"
            required={!d.preset}
            hint={d.preset ? `留空使用预设命令 ${PRESET_COMMAND[d.preset] ?? d.preset}；填了则覆盖（找不到时才填绝对路径（常见安装位置会自动查找））` : "没选预设时必填：可执行文件名或绝对路径"}
          >
            <input className={req.cls("command", "input mono")} data-req="command" value={d.command} placeholder={d.preset ? PRESET_COMMAND[d.preset] ?? d.preset : "如 codex"} onChange={e => set("command", e.target.value)} />
          </Field>
        </>
      )}

      {real.notes.length > 0 && !msg && <div className="field-hint">{real.notes.join("；")}（保存时会一并纠正）</div>}
      {msg && <div className={msg.ok ? "inline-ok" : "inline-warn"}>{msg.text}</div>}
      <div className="pcard-actions">
        {(HAS_KEY.has(type) && type !== "cursor-sdk") || isGoogle ? (
          <button
            className="btn sm"
            data-testid={`provider-test-${name}`}
            disabled={testing || busy || (isGoogle ? !d.model : !d.apiKey || !d.model)}
            onClick={test}
            title={isGoogle ? "检测本机 CLI 是否可启动（不跑完整 ACP 会话）" : "真发一次很小的对话请求，验证地址、Key、模型名都对得上"}
          >
            {testing ? "测试中…" : isGoogle ? "检测 CLI" : "测试调用"}
          </button>
        ) : null}
        {type === "google-antigravity" && (
          <button
            className="btn sm"
            data-testid={`provider-agy-login-${name}`}
            disabled={agyBusy || busy}
            onClick={doAgyLogin}
            title="在浏览器里用 Google 账号完成一次 agy 登录授权，完成后自动刷新登录状态"
          >
            {agyBusy ? "等待浏览器授权…" : "登录 agy"}
          </button>
        )}
        {type === "google" && (
          <button
            className="btn sm"
            data-testid={`provider-gemini-login-${name}`}
            disabled={geminiBusy || busy}
            onClick={doGeminiLogin}
            title="打开终端运行 gemini，在界面里选 Login with Google 完成一次登录；或直接在上方填 API Key 保存，免终端登录"
          >
            {geminiBusy ? "已打开终端…" : "登录 gemini"}
          </button>
        )}
        <button className="btn primary sm" data-testid={`provider-save-${name}`} disabled={(!dirty && isDefault) || busy} onClick={save}>
          {isDefault ? "保存" : "保存并设为全局使用"}
        </button>
        {dirty && (
          <button className="btn sm" onClick={() => (setD(orig), setMsg(null))}>
            还原
          </button>
        )}
      </div>
    </div>
  );
}

export function AddProvider({
  names,
  update,
  onDone,
  onAdded,
}: {
  names: string[];
  update: ReturnType<typeof useConfigEditor>["update"];
  onDone: () => void;
  onAdded: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState("openai-compat");
  const [baseURL, setBaseURL] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [command, setCommand] = useState("");
  const [err, setErr] = useState("");
  /** 测试调用没通过：给出原因，再点一次「仍然添加」才会保存 */
  const [force, setForce] = useState(false);
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState("");
  const isGoogle = ACP_CLI.has(type);
  const probe = useKeyProbe(type, baseURL, key, command);
  const req = useRequired();
  // Key / 模型 / 类型一改，上一次的测试结论作废
  useEffect(() => setForce(false), [key, model, type, command]);

  /** 地址一填就按地址判断协议：…/anthropic 结尾的是 Anthropic 兼容地址，类型自动切过去 */
  const onBase = (v: string) => {
    setBaseURL(v);
    req.clear("baseURL");
    setErr("");
    setForce(false);
    if (type === "cli" || isGoogle) return;
    const n = normalizeEndpoint(type, v);
    if (n.type !== type) {
      setType(n.type);
      setNote(n.notes.join("；"));
    } else setNote("");
  };

  const add = async () => {
    const miss = req.check([
      { key: "name", label: "名称", ok: !!name.trim() },
      ...(type === "openai-compat" ? [{ key: "baseURL", label: "Base URL", ok: !!baseURL.trim() }] : []),
      ...(type !== "cli" ? [{ key: "model", label: "默认模型", ok: !!model.trim() }] : []),
    ]);
    if (miss) return setErr(miss);
    if (!/^[\p{L}\p{N}_.-]+$/u.test(name)) return setErr("名称只能包含文字、数字、下划线、点和短横线（不能有空格）");
    if (names.includes(name)) return setErr("已存在同名提供方");
    if (type !== "cli" && !model) return setErr("请填写默认模型");
    if (type === "openai-compat" && !baseURL) return setErr("请填写 Base URL");
    // 按地址纠正类型、去掉粘贴时多带的接口路径（仅 OpenAI 兼容 / Anthropic）
    const ep = type === "openai-compat" || type === "anthropic" ? normalizeEndpoint(type, baseURL) : null;
    const realType = ep ? ep.type : type;
    const realBase = (ep ? ep.baseURL : baseURL).trim();
    if ((HAS_KEY.has(type) && key.trim() && !force) || (isGoogle && !force)) {
      setTesting(true);
      setErr("");
      const t = await api.testModel(
        isGoogle
          ? { type: realType, model, ...(command.trim() ? { command: command.trim() } : {}), ...(type === "google" && key.trim() ? { apiKey: key.trim() } : {}) }
          : { type: realType, baseURL: realBase, apiKey: key.trim(), model },
      );
      setTesting(false);
      if (!t.ok) {
        setForce(true);
        return setErr(`测试没通过：${t.error}。改好后再点「添加」；确定没问题也可以点「仍然添加」。`);
      }
    }
    const envVar = envVarFor(name, "");
    if ((HAS_KEY.has(type) || type === "google") && key) {
      const s = await api.setSecret(envVar, key);
      if (!s.ok) return setErr(s.error ?? "保存 Key 失败");
    }
    const r = await update(c => {
      c.providers ??= {};
      if (type === "cli") c.providers[name] = { type, preset: "codex", timeoutSec: 900 };
      else if (isGoogle) {
        c.providers[name] = {
          type: realType,
          model,
          ...(command.trim() ? { command: command.trim() } : {}),
          ...(type === "google" && key.trim() ? { env: { GEMINI_API_KEY: "${" + envVar + "}" } } : {}),
        };
      } else if (realType === "anthropic") c.providers[name] = { type: "anthropic", apiKey: "${" + envVar + "}", model, ...(realBase ? { baseURL: realBase } : {}) };
      else {
        c.providers[name] = {
          type: realType,
          apiKey: "${" + envVar + "}",
          ...(realBase ? { baseURL: realBase } : {}),
          model,
        };
      }
    });
    if (!r.ok) return setErr(r.error ?? "添加失败");
    onAdded(name);
  };

  return (
    <div className="pcard add">
      <div className="pcard-head">
        <div className="pcard-name">新增自定义提供方</div>
      </div>
      <div className="grid2">
        <Field label="名称" required>
          <input className={req.cls("name")} data-req="name" value={name} placeholder="如 qwen、my-gpt" onChange={e => (setName(e.target.value), req.clear("name"), setErr(""))} />
        </Field>
        <Field label="类型">
          <select
            className="input"
            value={type}
            onChange={e => {
              const t = e.target.value;
              setType(t);
              setNote("");
              setForce(false);
              if (t === "google-antigravity" && !model) setModel("gemini-4-hydrogen");
              if (t === "google" && !model) setModel("gemini-3.5-flash-lite");
            }}
          >
            <option value="openai-compat">OpenAI 兼容（DeepSeek、Qwen、Kimi、vLLM 等）</option>
            <option value="anthropic">Anthropic</option>
            <option value="google">Google Gemini（本机 gemini --acp）</option>
            <option value="google-antigravity">Google Antigravity（本机 agy acp）</option>
            <option value="cli">命令行 Agent（Codex / Claude Code / Cursor CLI / Antigravity CLI）</option>
          </select>
        </Field>
      </div>
      {(type === "openai-compat" || type === "anthropic") && (
        <Field
          label="Base URL"
          required={type === "openai-compat"}
          hint={
            type === "anthropic"
              ? "留空使用官方地址"
              : "OpenCode 按量用 Zen、Go 套餐用 Go 地址，两者不能混用"
          }
        >
          <input
            className={req.cls("baseURL", "input mono")}
            data-req="baseURL"
            value={baseURL}
            placeholder={type === "anthropic" ? "https://api.anthropic.com" : "https://opencode.ai/zen/v1"}
            onChange={e => onBase(e.target.value)}
          />
          {note && <div className="field-hint">{note}，类型已自动切换</div>}
        </Field>
      )}
      {isGoogle && (
        <Field
          label="CLI 命令"
          hint={
            type === "google-antigravity"
              ? "留空默认 agy，常见安装位置会自动查找（不用改 PATH），找不到时才填绝对路径。登录：终端运行 agy login 浏览器授权一次"
              : "留空默认 gemini，常见安装位置会自动查找（不用改 PATH），找不到时才填绝对路径。登录：添加后在卡片上点「登录 gemini」，或填上方 API Key 走 Key 登录"
          }
        >
          <input
            className="input mono"
            value={command}
            placeholder={type === "google-antigravity" ? "agy" : "gemini"}
            onChange={e => setCommand(e.target.value)}
          />
          <KeyInfo probe={probe} acp />
        </Field>
      )}
      {type !== "cli" && !isGoogle && (
        <Field label="API Key">
          <KeyInput value={key} onChange={setKey} />
          <KeyInfo probe={probe} />
        </Field>
      )}
      {type === "google" && (
        <Field
          label="API Key（可选）"
          hint="填了就走 Key 登录，不用在终端里登录 Gemini（需本机装 gemini CLI）；不填则添加后在卡片上点「登录 gemini」走账号登录"
        >
          <KeyInput value={key} onChange={setKey} />
        </Field>
      )}
      {type !== "cli" && (
        <Field label="默认模型" required>
          <ModelPicker value={model} onChange={v => (setModel(v), req.clear("model"), setErr(""))} probe={probe} listId="add" reqKey="model" invalid={req.bad.includes("model")} />
        </Field>
      )}
      {err && <div className="inline-warn">{err}</div>}
      <div className="pcard-actions">
        <button className="btn primary sm" data-testid="provider-add-confirm" disabled={testing} onClick={add}>
          {testing ? "正在检测…" : force ? "仍然添加" : "添加"}
        </button>
        <button className="btn sm" onClick={onDone}>
          取消
        </button>
      </div>
    </div>
  );
}

