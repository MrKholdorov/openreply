import { resolveModel } from "./models";
import type { GenerateReplyInput } from "./types";

/**
 * One call for whichever provider is configured. Returns null when no provider
 * or key is set, so callers treat "no AI" and "empty answer" the same way.
 * Provider SDKs are imported lazily so web routes that never answer DMs do not
 * load them.
 */
export async function generateReply(
  input: GenerateReplyInput,
  env: Record<string, string | undefined> = process.env
): Promise<string | null> {
  const resolved = resolveModel(env);
  if (!resolved) return null;

  if (resolved.provider === "gemini") {
    const { generateGeminiReply } = await import("./providers/gemini");
    return generateGeminiReply(resolved, input);
  }
  const { generateOpenAiReply } = await import("./providers/openai");
  return generateOpenAiReply(resolved, input);
}
