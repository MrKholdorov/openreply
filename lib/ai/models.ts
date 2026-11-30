// Which AI provider and model answer DMs, resolved from the environment only.
// No SDK is imported here, so this is safe to call anywhere (web, worker, tests).
//
// AI is on only when AI_PROVIDER names a provider AND that provider's key is
// set. Anything else resolves to null and the assistant stays silent.

export type AiProviderName = "gemini" | "openai";

export interface ResolvedModel {
  provider: AiProviderName;
  model: string;
  apiKey: string;
}

// Defaults checked against the provider SDKs' model lists (2026-11). Override
// with GEMINI_MODEL / OPENAI_MODEL when a provider retires one.
export const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
export const DEFAULT_OPENAI_MODEL = "gpt-6.1-terra";

type Env = Record<string, string | undefined>;

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveModel(env: Env = process.env): ResolvedModel | null {
  const provider = clean(env.AI_PROVIDER)?.toLowerCase();

  if (provider === "gemini") {
    const apiKey = clean(env.GEMINI_API_KEY);
    if (!apiKey) return null;
    return {
      provider,
      apiKey,
      model: clean(env.GEMINI_MODEL) ?? DEFAULT_GEMINI_MODEL,
    };
  }

  if (provider === "openai") {
    const apiKey = clean(env.OPENAI_API_KEY);
    if (!apiKey) return null;
    return {
      provider,
      apiKey,
      model: clean(env.OPENAI_MODEL) ?? DEFAULT_OPENAI_MODEL,
    };
  }

  return null;
}
