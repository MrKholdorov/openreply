import type { GenerateReplyInput } from "../types";

// OpenAI Responses API over fetch, so no extra SDK ships in the image.
// Field names follow the openai SDK's types (responses.d.ts, 2026-11).
const RESPONSES_URL = "https://api.openai.com/v1/responses";

interface ResponsesOutput {
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  error?: { message?: string } | null;
}

export function extractOutputText(body: ResponsesOutput): string | null {
  const text = (body.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text" && part.text)
    .map((part) => part.text)
    .join("")
    .trim();
  return text ? text : null;
}

async function post(apiKey: string, body: Record<string, unknown>) {
  const response = await fetch(RESPONSES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as ResponsesOutput;
  return { ok: response.ok, status: response.status, json };
}

export async function generateOpenAiReply(
  { apiKey, model }: { apiKey: string; model: string },
  { instructions, messages, maxOutputTokens }: GenerateReplyInput
): Promise<string | null> {
  const input = messages
    .filter((m) => m.text.trim())
    .map((m) => ({ role: m.role, content: m.text }));
  if (!input.length) return null;

  const body = { model, instructions, input, max_output_tokens: maxOutputTokens };
  let result = await post(apiKey, { ...body, reasoning: { effort: "none" } });
  // Models without reasoning reject the field: retry once without it.
  if (!result.ok && result.status === 400 && /reasoning/i.test(result.json.error?.message ?? "")) {
    result = await post(apiKey, body);
  }
  if (!result.ok) {
    throw new Error(`OpenAI ${result.status}: ${result.json.error?.message ?? "request failed"}`);
  }
  return extractOutputText(result.json);
}
