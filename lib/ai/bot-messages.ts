// Remembers what the bot itself sent, so an echo of it is not mistaken for a
// person typing in the Instagram app (which pauses the AI).
//
// Redis keys, all with a 24 hour TTL:
//   ai:mid:<account>:<mid>                a message id the bot sent
//   ai:hash:<account>:<user>:<sha256>     the text of one, when mids differ
//   ai:pending:<account>:<user>           the postback button still waiting
//   ai:nudge:<account>:<user>             at most one "ha" resend a minute
//
// Without REDIS_URL every call is a silent no-op (tests, local tooling).
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { PendingButton } from "./types";
import { NUDGE_INTERVAL_SECONDS } from "./campaign-nudge";

const TTL_SECONDS = 24 * 60 * 60;

type RedisLike = {
  set(key: string, value: string, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
  exists(key: string): Promise<number>;
};

let override: RedisLike | null | undefined;

/** Test hook: inject a fake Redis, or null to force the no-Redis path. */
export function setBotMessageRedis(redis: RedisLike | null | undefined) {
  override = redis;
}

async function redis(): Promise<RedisLike | null> {
  if (override !== undefined) return override;
  if (!process.env.REDIS_URL) return null;
  const { getRedisConnection } = await import("@/lib/queue/client");
  return getRedisConnection() as unknown as RedisLike;
}

export function hashText(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex");
}

// ─── AI sends ──────────────────────────────────────────────────────────────────
// The AI stores its own replies as ASSISTANT messages. While it sends, the
// tracked wrappers must not also store them as BOT messages.
const aiSending = new AsyncLocalStorage<true>();

export function runAsAi<T>(fn: () => Promise<T>): Promise<T> {
  return aiSending.run(true, fn);
}

export function isAiSending(): boolean {
  return aiSending.getStore() === true;
}

// ─── Recording ─────────────────────────────────────────────────────────────────

export type SentButton =
  | { kind: "postback"; buttonTitle: string; payload: string }
  | { kind: "link" }
  | { kind: "none" };

export interface BotSend {
  instagramAccountId: string;
  userId?: string;
  mid?: string;
  text: string;
  button: SentButton;
}

export async function recordBotSend(send: BotSend): Promise<void> {
  const client = await redis();
  if (!client) return;
  const writes: Promise<unknown>[] = [];
  if (send.mid) {
    writes.push(client.set(`ai:mid:${send.instagramAccountId}:${send.mid}`, "1", "EX", TTL_SECONDS));
  }
  if (send.userId && send.text.trim()) {
    writes.push(
      client.set(
        `ai:hash:${send.instagramAccountId}:${send.userId}:${hashText(send.text)}`,
        "1",
        "EX",
        TTL_SECONDS
      )
    );
  }
  if (send.userId && send.button.kind === "postback") {
    const pending: PendingButton = {
      text: send.text,
      buttonTitle: send.button.buttonTitle,
      payload: send.button.payload,
    };
    writes.push(
      client.set(pendingKey(send.instagramAccountId, send.userId), JSON.stringify(pending), "EX", TTL_SECONDS)
    );
  }
  if (send.userId && send.button.kind === "link") {
    writes.push(client.del(pendingKey(send.instagramAccountId, send.userId)));
  }
  await Promise.all(writes);
}

/** Wrap a send: record it in the background so tracking never delays delivery. */
export function trackBotSend<TArgs, TResult extends { message_id?: string; recipient_id?: string }>(
  send: (args: TArgs) => Promise<TResult>,
  describe: (args: TArgs) => Omit<BotSend, "mid" | "userId"> & { userId?: string }
): (args: TArgs) => Promise<TResult> {
  return async (args: TArgs) => {
    const result = await send(args);
    try {
      const info = describe(args);
      const userId = info.userId ?? result?.recipient_id;
      const mid = result?.message_id;
      const record: BotSend = { ...info, userId, mid };
      void recordBotSend(record).catch((error) =>
        console.error("[AI] bot message tracking failed:", errorMessage(error))
      );
      if (!isAiSending() && userId) {
        void import("./store")
          .then(({ appendOutbound }) =>
            appendOutbound({ instagramId: info.instagramAccountId, userId, role: "BOT", text: info.text, mid })
          )
          .catch((error) => console.error("[AI] bot message history failed:", errorMessage(error)));
      }
    } catch (error) {
      console.error("[AI] bot message tracking failed:", errorMessage(error));
    }
    return result;
  };
}

// ─── Reading ───────────────────────────────────────────────────────────────────

/** true = the bot sent it, false = not ours, null = unknown (no Redis). */
export async function isBotMessage(input: {
  instagramAccountId: string;
  userId: string;
  mid: string;
  text?: string;
}): Promise<boolean | null> {
  const client = await redis();
  if (!client) return null;
  if (await client.exists(`ai:mid:${input.instagramAccountId}:${input.mid}`)) return true;
  if (input.text?.trim()) {
    const key = `ai:hash:${input.instagramAccountId}:${input.userId}:${hashText(input.text)}`;
    if (await client.exists(key)) return true;
  }
  return false;
}

function pendingKey(instagramAccountId: string, userId: string) {
  return `ai:pending:${instagramAccountId}:${userId}`;
}

export async function getPendingButton(instagramAccountId: string, userId: string): Promise<PendingButton | null> {
  const client = await redis();
  if (!client) return null;
  const raw = await client.get(pendingKey(instagramAccountId, userId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PendingButton;
    return parsed.payload && parsed.buttonTitle ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearPendingButton(instagramAccountId: string, userId: string): Promise<void> {
  const client = await redis();
  if (!client) return;
  await client.del(pendingKey(instagramAccountId, userId));
}

/** One resend per user per minute. Without Redis there is no pending button to resend anyway. */
export async function claimNudgeSlot(instagramAccountId: string, userId: string): Promise<boolean> {
  const client = await redis();
  if (!client) return false;
  const result = await client.set(`ai:nudge:${instagramAccountId}:${userId}`, "1", "EX", NUDGE_INTERVAL_SECONDS, "NX");
  return result === "OK";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
