import type { z } from "zod";

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface Msg {
  role: Role;
  content: string;
  /** assistant 消息发起的工具调用 */
  toolCalls?: ToolCall[];
  /** tool 消息对应的调用 id */
  toolCallId?: string;
  /** user 消息附带的图片（本机文件绝对路径；发给模型时才读成 base64，所以对话记录 / trace 里不会塞大段图片数据） */
  images?: string[];
  /**
   * 思考链原文（OpenAI 兼容的 reasoning_content / reasoning，或 Anthropic thinking 文本）。
   * 多轮时要回传；界面优先展示 content，content 为空时才会用它顶上。
   */
  reasoning?: string;
  /**
   * 需原样回传的厂商内容块（如 Anthropic thinking + signature / redacted_thinking）。
   * 工具调用多轮时缺了会报错或丢推理连续性。
   */
  contentBlocks?: unknown[];
}

export interface Usage {
  input: number;
  output: number;
  total: number;
  /** 命中提示词缓存（前缀复用）的输入 token 数；上游不报就没有 */
  cached?: number;
}

export interface ModelReply {
  message: Msg;
  toolCalls?: ToolCall[];
  usage?: Usage;
}

/** 给模型看的工具描述 */
export interface ToolSpec {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  /** 外部来源（MCP）自带的 JSON Schema：优先于 schema 发给模型；schema 只做宽松校验 */
  jsonSchema?: Record<string, unknown>;
}

/** 风险等级：护栏按它决定放行 / 审批 / 拒绝 */
export type Risk = "read" | "write" | "exec" | "network";

/** AI 运行中向操作人提的一个问题：给几个选项，也允许自己写 */
export interface AskQuestion {
  id: string;
  question: string;
  options?: string[];
  /** 可以多选（默认单选） */
  multiple?: boolean;
  /** 除了选项，是否允许自己写回答（默认允许） */
  allowText?: boolean;
}

export interface AskAnswer {
  id: string;
  question: string;
  /** 选中的选项 */
  picked: string[];
  /** 自己写的回答 */
  text?: string;
}

/** 向操作人提问并等回答；返回 null = 操作人跳过 / 没法回答 */
export type Asker = (questions: AskQuestion[], signal: AbortSignal) => Promise<AskAnswer[] | null>;

export interface ToolCtx {
  signal: AbortSignal;
  /** 沙箱根目录：文件类工具只能访问它之内 */
  root: string;
  /** 额外可写根（任务多仓隔离工作区，主根之外的仓）：绝对路径落在任一根内即可，相对路径仍以主根为基 */
  extraRoots?: string[];
  /** 向操作人提问（只有桌面端的对话提供；没有就不能问） */
  ask?: Asker;
  /** 把新工具挂进这一轮的可用工具里（模型自己调 load_tools 挂插件 / MCP 工具后，下一步就能直接调） */
  addTools?: (tools: Tool[]) => void;
}

export interface Tool extends ToolSpec {
  risk: Risk;
  run(args: any, ctx: ToolCtx): Promise<string>;
}

/** 由 harness 自己驱动 loop 的"裸模型"适配器：OpenAI 兼容 / Anthropic */
export interface ModelAdapter {
  id: string;
  /**
   * @param onProgress 流式增量（thinking / text）；非流式适配器可忽略
   */
  chat(
    messages: Msg[],
    tools: ToolSpec[],
    signal: AbortSignal,
    onProgress?: (line: string, kind?: ProgressKind) => void,
  ): Promise<ModelReply>;
}

/** 宿主（桌面端）给外部 Agent 挂的自定义工具：和 ask_user 一样在本进程里执行、不用审批 */
export interface HostTool {
  description: string;
  /** JSON Schema */
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>): Promise<string>;
}

export interface DelegateInput {
  prompt: string;
  /**
   * 会话标识（同一个任务 / 对话用同一个）。支持续接的后端（Cursor SDK）据此复用上一轮的 Agent：
   * 它记得读过的文件和做过的事，不用每一步都从头探索。没有就每次新开。
   */
  sessionKey?: string;
  /** 续接上一轮的 Agent 时改用这份更短的提示（不再重复系统要求和此前对话）；没续接成功就用 prompt */
  resumePrompt?: string;
  /** 这一轮要开全新上下文：丢掉 sessionKey 对应的旧 Agent */
  freshSession?: boolean;
  /** 用户附带的图片（本机文件绝对路径）；prompt 里已经列出了路径，支持图片输入的后端可以直接带上图片本身 */
  images?: string[];
  cwd: string;
  signal: AbortSignal;
  /** 向操作人提问的通道（只有桌面端的对话有）：支持自定义工具的后端（Cursor SDK）据此给 Agent 挂 ask_user，让它遇到要用户拍板的事先问、不要自己挑一个做 */
  ask?: Asker;
  /** 桌面端额外给 Agent 挂的自定义工具（如 advance_next）；不支持自定义工具的后端忽略 */
  hostTools?: Record<string, HostTool>;
  /** 外部 agent 的过程输出（工具调用、思考等），用于写 trace / 展示；kind 不传按 text 处理 */
  onProgress?: (line: string, kind?: ProgressKind) => void;
}

/** 外部 Agent 过程输出的类别：思考 / 回复文字 / 工具调用 / 状态（创建、排队、启动…）/ 错误 */
export type ProgressKind = "thinking" | "text" | "tool" | "status" | "error";

/** 自带 agent loop 的外部 Agent（Cursor SDK / Codex CLI / Claude Code CLI …）：harness 只做委托 + 观测 */
export interface AgentBackend {
  id: string;
  /** 后端自己已经会重连/重试（如 Cursor SDK 的断线重连）：外层 loop 不再叠一轮自动重试 */
  selfRetrying?: boolean;
  run(input: DelegateInput): Promise<{ text: string; usage?: Usage }>;
}

/**
 * 一个供给方能被软件驱动到什么程度（能力声明，2026-12-18 收口）。
 * 软件自身能力（工具循环、护栏、技能、MCP、插件、提问、进度…）只实现一套：
 * - driven（裸模型）：软件按 messages+tools 驱动，能力全量可用；
 * - 外部 Agent：按声明决定软件工具能不能注入（hostTools）、能不能提问（ask）、
 *   图片内联还是只列路径（imagesInline）、能不能续接旧会话（resume）。
 * 声明缺失时按 kind 推导默认（见 providerCaps），手写假 Provider 不受影响。
 */
export interface ProviderCaps {
  /** 接受 hostTools 注入（插件 / MCP / git / 自定义工具） */
  hostTools?: boolean;
  /** 有提问通道：运行时把 ask_user 挂给它；没声明就不要在提示里让它用 ask_user */
  ask?: boolean;
  /** 图片内联进请求体（缺省：model 类为 true——适配器自己读图；agent 类为 false，只在 prompt 里列路径） */
  imagesInline?: boolean;
  /** 支持 sessionKey 续接上一轮 Agent（服务端记得上下文） */
  resume?: boolean;
}

/** 归一后的能力（driven 由 kind 决定，其余按声明、缺省 false，model 类图片缺省 true） */
export function providerCaps(p: Provider): Required<ProviderCaps> & { driven: boolean } {
  const c = p.caps ?? {};
  return {
    driven: p.kind === "model",
    hostTools: !!c.hostTools,
    ask: !!c.ask,
    imagesInline: c.imagesInline ?? p.kind === "model",
    resume: !!c.resume,
  };
}

/** providerCaps() 的归一结果（运行时组件之间传递这份，不再重复推导） */
export type ResolvedProviderCaps = ReturnType<typeof providerCaps>;

export type Provider =
  | { kind: "model"; id: string; adapter: ModelAdapter; caps?: ProviderCaps }
  | { kind: "agent"; id: string; backend: AgentBackend; caps?: ProviderCaps };

export type HarnessEvent =
  | { type: "run_start"; runId: string; provider: string; input: string }
  | { type: "model_call"; step: number; messages: Msg[] }
  | { type: "model_reply"; step: number; reply: ModelReply; ms: number; tokens: number }
  // id：这次工具调用的 id（同一步里同名的多个调用靠它配对结果，比如并行读两个文件）
  | { type: "tool_call"; step: number; name: string; args: unknown; id?: string }
  | { type: "tool_blocked"; step: number; name: string; reason: string }
  | { type: "approval"; step: number; name: string; args: unknown; approved: boolean }
  | { type: "tool_result"; step: number; name: string; output: string; ms: number; id?: string }
  | { type: "agent_progress"; line: string; kind?: ProgressKind }
  | { type: "context_trim"; before: number; after: number; dropped: number }
  | { type: "done"; reason: DoneReason; text?: string; error?: string; retries?: number };

export type DoneReason = "final" | "max_steps" | "aborted" | "error";

export type Emit = (e: HarnessEvent) => void;

export interface RunResult {
  reason: DoneReason;
  text: string;
  steps: number;
  tokens: number;
  /** 本次运行结束时的完整会话，可作为下一轮的 history */
  messages: Msg[];
  error?: string;
  /** 失败前自动重试的次数（试满时为上限 3）；没重试或重试后成功为实际重试次数，未重试时不给 */
  retries?: number;
}
