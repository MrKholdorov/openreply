// People often answer "Sizga havola kerakmi?" by typing "ha" instead of
// tapping the button. When a button is still pending, resend it.
import type { PendingButton } from "./types";

// Each word with its letters repeatable ("haaa", "даа"), optional trailing
// punctuation or emoji-free exclamation. "ok", 👍, ❤️ and "haha" are not a yes
// to this question: they are reactions, and resending a button to them is spam.
const AFFIRMATIVE = [
  /^h+a+$/,
  /^x+a+$/,
  /^ҳ+а+$/,
  /^х+а+$/,
  /^д+а+$/,
  /^y+e+s+$/,
  /^\++$/,
];

export function isAffirmative(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!,?\s]+$/u, "")
    .trim();
  if (!normalized) return false;
  return AFFIRMATIVE.some((pattern) => pattern.test(normalized));
}

export const NUDGE_FOLLOW_TEXT = "Obuna boʻling va tugmani bosing 👇";

/** What to resend: the same button, with a follow-specific line for a follow gate. */
export function nudgeMessage(pending: PendingButton): PendingButton {
  if (pending.payload.startsWith("followcheck:")) {
    return { ...pending, text: NUDGE_FOLLOW_TEXT };
  }
  return pending;
}

export const NUDGE_INTERVAL_SECONDS = 60;
