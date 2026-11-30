// Human handoff. When the owner answers a DM by hand (in the Instagram app or
// the OpenReply inbox) the AI goes quiet in that thread for 12 hours.
//
// Instagram reports every message the account sends as an "echo", the bot's
// own included. An echo is checked 15 seconds later, once the bot's send has
// been recorded: a mid or text the bot sent, or a button template, is the bot;
// anything else is a person.
import type { Queue } from "bullmq";
import type { parseMessageEvents } from "@/lib/meta/webhook";
import type { DmQueueJob } from "@/lib/queue/client";
import { clearPendingButton, isBotMessage } from "./bot-messages";

export const AI_ECHO_JOB_NAME = "ai-echo";
export const ECHO_CHECK_DELAY_MS = 15_000;
export const HUMAN_PAUSE_MS = 12 * 60 * 60 * 1000;

type WebhookPayload = Parameters<typeof parseMessageEvents>[0];

export interface AiEchoJob {
  instagramAccountId: string;
  userId: string;
  mid: string;
  text: string;
  isTemplate: boolean;
}

const TEMPLATE_ATTACHMENTS = new Set(["template", "fallback"]);

export function parseEchoEvents(payload: WebhookPayload): AiEchoJob[] {
  const events: AiEchoJob[] = [];
  if (payload.object !== "instagram") return events;
  for (const entry of payload.entry ?? []) {
    for (const messaging of entry.messaging ?? []) {
      const message = messaging.message;
      if (!message?.is_echo || message.is_deleted || !message.mid) continue;
      const accountId = entry.id ?? messaging.sender?.id;
      const userId = messaging.recipient?.id;
      if (!accountId || !userId || userId === accountId) continue;
      events.push({
        instagramAccountId: accountId,
        userId,
        mid: message.mid,
        text: message.text?.trim() ?? "",
        isTemplate: (message.attachments ?? []).some((a) => TEMPLATE_ATTACHMENTS.has(a.type ?? "")),
      });
    }
  }
  return events;
}

export async function enqueueAiEchoes(payload: WebhookPayload, queue: Queue<DmQueueJob>) {
  for (const echo of parseEchoEvents(payload)) {
    await queue.add(AI_ECHO_JOB_NAME, echo as unknown as DmQueueJob, {
      delay: ECHO_CHECK_DELAY_MS,
      attempts: 1,
      jobId: `aiecho_${echo.instagramAccountId}_${Buffer.from(echo.mid).toString("base64url")}`,
    });
  }
}

export interface EchoDeps {
  isBotMessage: typeof isBotMessage;
  isStoredOutboundMid: (instagramId: string, mid: string) => Promise<boolean>;
  setHumanPause: (instagramId: string, userId: string, until: Date) => Promise<void>;
  appendHuman: (input: { instagramId: string; userId: string; text: string; mid: string }) => Promise<void>;
  now: () => Date;
}

export type EchoOutcome = "bot" | "human" | "unknown";

export async function classifyEcho(echo: AiEchoJob, deps: EchoDeps): Promise<EchoOutcome> {
  if (echo.isTemplate) return "bot";
  if (await deps.isStoredOutboundMid(echo.instagramAccountId, echo.mid)) return "bot";
  const tracked = await deps.isBotMessage({
    instagramAccountId: echo.instagramAccountId,
    userId: echo.userId,
    mid: echo.mid,
    text: echo.text,
  });
  if (tracked === true) return "bot";
  // Without Redis nothing records the bot's sends, so an unrecognised echo
  // proves nothing. Pausing on it would silence the AI after its own replies.
  if (tracked === null) return "unknown";

  await deps.setHumanPause(echo.instagramAccountId, echo.userId, new Date(deps.now().getTime() + HUMAN_PAUSE_MS));
  if (echo.text) {
    await deps.appendHuman({ instagramId: echo.instagramAccountId, userId: echo.userId, text: echo.text, mid: echo.mid });
  }
  return "human";
}

async function realEchoDeps(): Promise<EchoDeps> {
  const store = await import("./store");
  return {
    isBotMessage,
    isStoredOutboundMid: store.isStoredOutboundMid,
    setHumanPause: store.setHumanPause,
    appendHuman: (input) => store.appendOutbound({ ...input, role: "HUMAN" }),
    now: () => new Date(),
  };
}

/** Worker entry for the delayed ai-echo job. Never throws: a missed pause is not worth a retry storm. */
export async function processAiEcho(echo: AiEchoJob): Promise<EchoOutcome> {
  try {
    return await classifyEcho(echo, await realEchoDeps());
  } catch (error) {
    console.error("[AI] echo check failed:", error instanceof Error ? error.message : String(error));
    return "unknown";
  }
}

/** A button tap answers the pending button; run before the postback job is queued. */
export async function clearPendingOnPostback(instagramAccountId: string, userId: string) {
  try {
    await clearPendingButton(instagramAccountId, userId);
  } catch (error) {
    console.error("[AI] clearing pending button failed:", error instanceof Error ? error.message : String(error));
  }
}

/** The owner replied from the OpenReply inbox: pause the AI in that thread. */
export async function recordInboxReply(input: { instagramId: string; userId: string; text: string; mid?: string }) {
  try {
    const store = await import("./store");
    await store.setHumanPause(input.instagramId, input.userId, new Date(Date.now() + HUMAN_PAUSE_MS));
    await store.appendOutbound({ ...input, role: "HUMAN", mid: input.mid ?? null });
  } catch (error) {
    console.error("[AI] recording inbox reply failed:", error instanceof Error ? error.message : String(error));
  }
}
