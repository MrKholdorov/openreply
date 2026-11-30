import { GoogleGenAI, ThinkingLevel, type Content } from "@google/genai";
import type { ChatMessage, GenerateReplyInput } from "../types";

/**
 * Gemini wants a history that opens with a user turn and alternates roles.
 * DM history can start with the bot's own message (an opening DM) and can hold
 * several messages in a row from one side, so drop leading model turns and
 * merge consecutive same-role turns.
 */
export function toGeminiContents(messages: ChatMessage[]): Content[] {
  const contents: Content[] = [];
  for (const message of messages) {
    const text = message.text.trim();
    if (!text) continue;
    const role = message.role === "user" ? "user" : "model";
    if (!contents.length && role === "model") continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      contents[contents.length - 1] = {
        role,
        parts: [{ text: `${last.parts?.[0]?.text ?? ""}\n${text}` }],
      };
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }
  return contents;
}

// A model that does not support the chosen thinking level answers 400 with a
// message naming thinking. Retry once without it rather than going silent.
function isThinkingRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /thinking/i.test(message);
}

export async function generateGeminiReply(
  { apiKey, model }: { apiKey: string; model: string },
  { instructions, messages, maxOutputTokens }: GenerateReplyInput
): Promise<string | null> {
  const contents = toGeminiContents(messages);
  if (!contents.length) return null;

  const ai = new GoogleGenAI({ apiKey });
  const base = { systemInstruction: instructions, maxOutputTokens };

  let response;
  try {
    response = await ai.models.generateContent({
      model,
      contents,
      config: { ...base, thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
    });
  } catch (error) {
    if (!isThinkingRejection(error)) throw error;
    response = await ai.models.generateContent({ model, contents, config: base });
  }

  const text = response.text?.trim();
  return text ? text : null;
}
