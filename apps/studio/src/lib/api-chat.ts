/**
 * 对话模型（M1 意图理解用）：走 Rust 可信侧 `/chat/completions`。
 * 浏览器预览返回 null，由调用方回落规则解析。
 */
import { invoke, inTauri } from "./api-base";

export interface ChatReply {
  text: string;
  model: string;
}

export async function chatComplete(prompt: string, system?: string): Promise<ChatReply | null> {
  if (!inTauri) return null;
  return invoke<ChatReply>("chat_complete", { prompt, system: system ?? null });
}
