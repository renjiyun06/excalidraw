import type { Operation } from "./scene";

export type SessionGroup = {
  id: string;
  name: string;
  project: boolean;
};

export type Session = {
  id: string;
  name: string;
  nodeId?: string;
  nodeName?: string;
  // Display-only ancestors, from the host down. Legacy servers omit this.
  trail?: SessionGroup[];
  online: boolean;
  busy: boolean;
  paused: boolean;
};
export type Result = {
  id: string;
  status: string;
  phase?:
    | "uploading"
    | "transcribing"
    | "responding"
    | "presenting"
    | "executing";
  completed?: number;
  presentation?: { id: string; operation: Operation; playable?: boolean };
  operation?: Operation;
  playable?: boolean;
};
const labels: Record<string, string> = {
  "invalid-task": "本轮提交信息无效，请刷新画板后重试",
  "stale-presentation": "这段讲解已失效，不能继续执行",
  "invalid-voice": "录音无效或上传不完整，请重新录制",
  "transcription-failed": "语音转写失败，请检查录音后重新提交",
  "voice-busy": "语音请求较多，请稍后重试",
  "voice-https": "语音输入需要通过 HTTPS 或本机地址访问",
  "no-playback": "这条回复还没有讲解，请提交一轮新的问题",
  "speech-failed": "暂时无法合成语音，请稍后重试",
  "bad-step": "未找到这个讲解步骤",
  unavailable: "会话正忙、已暂停或已离线，请重新选择",
  "board-busy": "这张画布还有一轮未结束",
  forbidden: "当前设备没有画布访问权限",
  cancelled: "本轮已取消",
  expired: "等待超时，已恢复编辑",
  "not-found": "未找到本轮或会话，已恢复编辑",
  "too-large": "画面超过本版传输上限，请精简后再提交",
  rate: "操作过于频繁，请稍后重试",
  "invalid-response": "会话未返回有效的画布操作",
  "invalid-scene": "无法读取画面，请调整后再试",
  failed: "会话执行失败，原画已保留",
  disconnected: "暂时无法连接 Rewire",
};
export const explain = (code: string) =>
  labels[code] || "画布请求失败，请稍后重试";
export class CanvasRequestError extends Error {
  constructor(readonly code: string) {
    super(explain(code));
  }
}
export function randomHex(win: Window, size: number) {
  return Array.from(win.crypto.getRandomValues(new Uint8Array(size)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
const defaults = { "X-Rewire-Canvas": "1", "Content-Type": "application/json" };
export async function request<T>(
  win: Window,
  route: string,
  board: string,
  data?: unknown,
) {
  const abort = new AbortController();
  const timer = win.setTimeout(
    () => abort.abort(),
    route.includes("/voice/") ? 90000 : 15000,
  );
  try {
    const response = await win
      .fetch(`/api/canvas/${route}`, {
        method: data ? "POST" : "GET",
        headers: { ...defaults, "X-Canvas-Board": board },
        body: data ? JSON.stringify(data) : undefined,
        signal: abort.signal,
        cache: "no-store",
      })
      .catch(() => {
        throw new Error(explain("disconnected"));
      });
    const value = await response.json().catch(() => {
      throw new Error(explain("disconnected"));
    });
    if (!response.ok) {
      throw new CanvasRequestError(value.error);
    }
    return value as T;
  } finally {
    win.clearTimeout(timer);
  }
}
