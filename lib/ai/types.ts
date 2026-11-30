// Shared shapes for the AI assistant. Kept free of imports so tests and both
// runtimes (Next.js and the tsx worker) can load it without side effects.

export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  text: string;
}

export interface GenerateReplyInput {
  instructions: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
}

export type GenerateReply = (input: GenerateReplyInput) => Promise<string | null>;

/** Stored message roles, mirroring the AiMessageRole enum in the schema. */
export type StoredRole = "USER" | "ASSISTANT" | "BOT" | "HUMAN";

export interface StoredMessage {
  role: StoredRole;
  text: string;
}

/** A postback button the bot sent and is still waiting to be tapped. */
export interface PendingButton {
  text: string;
  buttonTitle: string;
  payload: string;
}
