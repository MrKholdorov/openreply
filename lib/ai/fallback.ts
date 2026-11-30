// What happens to an inbound DM that no campaign answered. Every dependency is
// injected so the whole decision order is unit-tested without Postgres, Redis,
// Instagram or a model. This function never throws.
import { isAffirmative, nudgeMessage } from "./campaign-nudge";
import { buildInstructions, detectLanguage, stripMarkdown, withDisclosure } from "./assistant";
import { splitMessage } from "./split";
import type { AiAccountSettings, SavedInbound } from "./store";
import type { ChatMessage, GenerateReply, PendingButton, StoredMessage } from "./types";

export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Leave a margin: a reply generated in the last minutes may land after the window.
const WINDOW_MARGIN_MS = 10 * 60 * 1000;
export const HISTORY_LIMIT = 10;
// People type "salom" then "narxi qancha?" a second apart. Wait briefly and
// answer only the newest message.
export const BURST_WAIT_MS = 5_000;
export const MAX_OUTPUT_TOKENS = 600;

export interface FallbackInput {
  instagramAccountId: string;
  userId: string;
  messageId: string;
  text: string;
  receivedAt: Date;
  matchedCampaign: boolean;
}

export interface FallbackDeps {
  aiConfigured: () => boolean;
  getSettings: (instagramId: string) => Promise<AiAccountSettings | null>;
  saveInbound: (input: { instagramId: string; userId: string; mid: string; text: string }) => Promise<SavedInbound>;
  hasNewerUserMessage: (conversationId: string, after: { messageId: string; createdAt: Date }) => Promise<boolean>;
  countRepliesSince: (instagramId: string, since: Date) => Promise<number>;
  recentMessages: (conversationId: string, limit: number) => Promise<StoredMessage[]>;
  hasAssistantMessage: (conversationId: string) => Promise<boolean>;
  saveAssistant: (conversationId: string, text: string, mid: string | null) => Promise<void>;
  getPendingButton: (instagramId: string, userId: string) => Promise<PendingButton | null>;
  claimNudgeSlot: (instagramId: string, userId: string) => Promise<boolean>;
  sendButton: (button: PendingButton) => Promise<void>;
  /** Sends one text DM, returns its Instagram mid when known. */
  sendText: (text: string) => Promise<string | null>;
  generateReply: GenerateReply;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export type FallbackOutcome =
  | "campaign"
  | "nudged"
  | "nudge-throttled"
  | "no-key"
  | "disabled"
  | "duplicate"
  | "window-closed"
  | "human-paused"
  | "superseded"
  | "daily-limit"
  | "empty"
  | "replied"
  | "error";

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toChat(history: StoredMessage[]): ChatMessage[] {
  return history.map((m) => ({ role: m.role === "USER" ? "user" : "assistant", text: m.text }));
}

export async function runAiFallback(deps: FallbackDeps, input: FallbackInput): Promise<FallbackOutcome> {
  const log = deps.log ?? (() => {});
  try {
    // 1. A campaign already handled this DM: the AI stays out of it.
    if (input.matchedCampaign) return "campaign";

    // 2. "ha" while a button is waiting: resend the button. Needs no AI key.
    if (isAffirmative(input.text)) {
      const pending = await deps.getPendingButton(input.instagramAccountId, input.userId);
      if (pending) {
        if (!(await deps.claimNudgeSlot(input.instagramAccountId, input.userId))) return "nudge-throttled";
        await deps.sendButton(nudgeMessage(pending));
        return "nudged";
      }
    }

    // 3–4. No key, or the owner has not switched the AI on for this account.
    if (!deps.aiConfigured()) return "no-key";
    const settings = await deps.getSettings(input.instagramAccountId);
    if (!settings?.enabled) return "disabled";

    // 5. Store the DM; a retried job for the same mid stops here.
    const saved = await deps.saveInbound({
      instagramId: input.instagramAccountId,
      userId: input.userId,
      mid: input.messageId,
      text: input.text,
    });
    if (saved.duplicate) return "duplicate";

    const now = deps.now();
    // 6. Instagram only allows replies within 24 hours of the user's message.
    if (now.getTime() - input.receivedAt.getTime() > MESSAGING_WINDOW_MS - WINDOW_MARGIN_MS) {
      return "window-closed";
    }
    // 7. A person answered by hand recently.
    if (saved.humanPausedUntil && saved.humanPausedUntil > now) return "human-paused";

    // 8. Several messages in a row: only the last one is answered.
    await deps.sleep(BURST_WAIT_MS);
    if (await deps.hasNewerUserMessage(saved.conversationId, saved)) return "superseded";

    // 9. Daily cap per account.
    const used = await deps.countRepliesSince(input.instagramAccountId, startOfUtcDay(now));
    if (used >= settings.dailyLimit) return "daily-limit";

    // 10. The last 10 messages are the context.
    const history = await deps.recentMessages(saved.conversationId, HISTORY_LIMIT);
    const language = detectLanguage(input.text);
    const reply = await deps.generateReply({
      instructions: buildInstructions({ ownerPrompt: settings.systemPrompt, language }),
      messages: toChat(history),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    });
    const cleaned = reply ? stripMarkdown(reply) : "";
    if (!cleaned) return "empty";

    // 11. Reply → split → send → save.
    const first = !(await deps.hasAssistantMessage(saved.conversationId));
    const full = first ? withDisclosure(cleaned, language) : cleaned;
    const parts = splitMessage(full);
    let firstMid: string | null = null;
    for (const part of parts) {
      const mid = await deps.sendText(part);
      firstMid ??= mid;
    }
    await deps.saveAssistant(saved.conversationId, full, firstMid);
    return "replied";
  } catch (error) {
    log(`[AI] fallback failed: ${error instanceof Error ? error.message : String(error)}`);
    return "error";
  }
}
