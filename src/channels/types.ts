import type { CardMeta, StreamHandle } from "./stream";
import type { ApprovalCardIO } from "./group-task";
import type { AskCardIO } from "./ask-gate";

export interface IncomingMessage {
  channel: string;
  /** 会话标识：同一个群 / 单聊共享一份上下文 */
  conversationId: string;
  userId: string;
  /** 发言人的显示名（拿得到才有；群里用来标出「谁问的」） */
  userName?: string;
  text: string;
  reply: (text: string) => Promise<void>;
  /** 群 id（oc_ 开头）；单聊也有，是和机器人的单聊会话 id */
  chatId?: string;
  /** 来自群聊 */
  isGroup?: boolean;
  /** 访客：不在「允许的用户」里、但在群里 @ 了机器人的人。查询全部放开（查代码/库/日志、只读接口），不能执行写操作（改文件、建 MR、发消息、写命令一律拒），也不能用管理类指令 */
  guest?: boolean;
  /** 等结果命中：之前机器人在群里 @ 过发这条消息的机器人请它处理事，现在它的回复到了——按续处理走（带任务节选），不是普通访客提问 */
  expect?: { task: string; targetName: string; fromId?: string; fromName?: string };
  /** 发送者是别的机器人（交接/@ 进来的）：群绑了任务时也派发进任务答（用任务模型/上下文），接不了才在通道层答 */
  fromBot?: boolean;
  /** 群里发来的图片（已下载到本机的绝对路径），发给能看图的模型 / Agent */
  images?: string[];
  /** 群里这条提问之前的聊天记录（已整理成给 AI 的一段数据）；只给 AI 看，不显示在卡片 / 对话记录里。没读到或没开就没有 */
  context?: string;
  /** 需要主人确认的动作用「带按钮的卡片」发（点按钮或回复文字都行）；不支持卡片的通道不提供 */
  approvalCard?: ApprovalCardIO;
  /** AI 向主人提问（ask_user）时用「带选项按钮的卡片」发；不支持卡片的通道不提供（退回文字提问） */
  askCard?: AskCardIO;
  /** 流式回复：先发一条「处理中」，过程中编辑它，做完改成最终答案；不支持（或发不出）时返回 undefined，调用方退回整条发送 */
  stream?: (meta?: CardMeta) => Promise<StreamHandle | undefined>;
  /** 把本机一张图片作为图片消息回到这条消息下（Agent 生成的截图等）；不支持的通道不提供 */
  sendImage?: (file: string) => Promise<boolean>;
  /** 给这条消息点表情回应：收到 = Get（收到了、正在处理），做完 = DONE；不支持的通道不提供 */
  react?: (emoji: "Get" | "DONE") => Promise<void>;
}

export interface RouteRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  url: URL;
}

export interface RouteResponse {
  status: number;
  body: unknown;
}

export interface Channel {
  name: string;
  /** 挂在 HTTP 服务上的回调路径 */
  path: string;
  handle(req: RouteRequest, onMessage: (m: IncomingMessage) => void): Promise<RouteResponse>;
}

export function header(h: RouteRequest["headers"], name: string): string {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] ?? "" : v ?? "";
}

/** 按字符数分段，避免超出各 OA 单条消息长度限制 */
export function chunkText(text: string, size = 3000): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) out.push(rest);
  return out;
}
