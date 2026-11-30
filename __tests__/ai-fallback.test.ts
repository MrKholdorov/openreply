import { describe, it, expect, vi } from "vitest";
import { runAiFallback, type FallbackDeps, type FallbackInput, BURST_WAIT_MS } from "@/lib/ai/fallback";
import { DISCLOSURE } from "@/lib/ai/assistant";
import { byteLength, MAX_MESSAGE_BYTES } from "@/lib/ai/split";

const NOW = new Date("2026-11-29T12:00:00Z");

function makeDeps(overrides: Partial<FallbackDeps> = {}): FallbackDeps & { sent: string[] } {
  const sent: string[] = [];
  const deps: FallbackDeps & { sent: string[] } = {
    sent,
    aiConfigured: () => true,
    getSettings: vi.fn(async () => ({ enabled: true, systemPrompt: "We sell saffron.", dailyLimit: 50 })),
    saveInbound: vi.fn(async () => ({
      conversationId: "c1",
      messageId: "m1",
      createdAt: NOW,
      humanPausedUntil: null,
      duplicate: false,
    })),
    hasNewerUserMessage: vi.fn(async () => false),
    countRepliesSince: vi.fn(async () => 0),
    recentMessages: vi.fn(async () => [{ role: "USER" as const, text: "salom" }]),
    hasAssistantMessage: vi.fn(async () => true),
    saveAssistant: vi.fn(async () => {}),
    getPendingButton: vi.fn(async () => null),
    claimNudgeSlot: vi.fn(async () => true),
    sendButton: vi.fn(async () => {}),
    sendText: vi.fn(async (text: string) => {
      sent.push(text);
      return `mid${sent.length}`;
    }),
    generateReply: vi.fn(async () => "Assalomu alaykum! Qanday yordam bera olaman?"),
    now: () => NOW,
    sleep: vi.fn(async () => {}),
    ...overrides,
  };
  return deps;
}

const input = (over: Partial<FallbackInput> = {}): FallbackInput => ({
  instagramAccountId: "ig1",
  userId: "u1",
  messageId: "mid-in",
  text: "salom",
  receivedAt: NOW,
  matchedCampaign: false,
  ...over,
});

describe("AI fallback decision order", () => {
  it("stays silent when a campaign matched, before touching anything else", async () => {
    const deps = makeDeps();
    expect(await runAiFallback(deps, input({ matchedCampaign: true }))).toBe("campaign");
    expect(deps.getSettings).not.toHaveBeenCalled();
    expect(deps.saveInbound).not.toHaveBeenCalled();
    expect(deps.generateReply).not.toHaveBeenCalled();
  });

  it("is off without a key, and saves nothing", async () => {
    const deps = makeDeps({ aiConfigured: () => false });
    expect(await runAiFallback(deps, input())).toBe("no-key");
    expect(deps.saveInbound).not.toHaveBeenCalled();
    expect(deps.sent).toEqual([]);
  });

  it("skips an account where the owner has not enabled AI", async () => {
    const deps = makeDeps({ getSettings: vi.fn(async () => ({ enabled: false, systemPrompt: null, dailyLimit: 50 })) });
    expect(await runAiFallback(deps, input())).toBe("disabled");
    expect(deps.saveInbound).not.toHaveBeenCalled();
  });

  it("resends a pending button on 'ha', even without an AI key", async () => {
    const pending = { text: "Sizga havola kerakmi?", buttonTitle: "Ha", payload: "reveal:a1" };
    const deps = makeDeps({ aiConfigured: () => false, getPendingButton: vi.fn(async () => pending) });
    expect(await runAiFallback(deps, input({ text: "Haaa!" }))).toBe("nudged");
    expect(deps.sendButton).toHaveBeenCalledWith(pending);
    expect(deps.generateReply).not.toHaveBeenCalled();
  });

  it("uses the follow text when the pending button is a follow gate", async () => {
    const pending = { text: "Almost there", buttonTitle: "Obuna boʻldim", payload: "followcheck:a1" };
    const deps = makeDeps({ getPendingButton: vi.fn(async () => pending) });
    await runAiFallback(deps, input({ text: "да" }));
    expect(deps.sendButton).toHaveBeenCalledWith({ ...pending, text: "Obuna boʻling va tugmani bosing 👇" });
  });

  it("throttles repeated 'ha' to one resend a minute", async () => {
    const pending = { text: "x", buttonTitle: "Ha", payload: "reveal:a1" };
    const deps = makeDeps({ getPendingButton: vi.fn(async () => pending), claimNudgeSlot: vi.fn(async () => false) });
    expect(await runAiFallback(deps, input({ text: "+" }))).toBe("nudge-throttled");
    expect(deps.sendButton).not.toHaveBeenCalled();
  });

  it("treats 'ha' with no pending button as a normal message for the AI", async () => {
    const deps = makeDeps();
    expect(await runAiFallback(deps, input({ text: "ha" }))).toBe("replied");
  });

  it("stops on a duplicate mid", async () => {
    const deps = makeDeps({
      saveInbound: vi.fn(async () => ({ conversationId: "c1", messageId: "", createdAt: new Date(0), humanPausedUntil: null, duplicate: true })),
    });
    expect(await runAiFallback(deps, input())).toBe("duplicate");
    expect(deps.generateReply).not.toHaveBeenCalled();
  });

  it("stays quiet during a human pause", async () => {
    const deps = makeDeps({
      saveInbound: vi.fn(async () => ({
        conversationId: "c1",
        messageId: "m1",
        createdAt: NOW,
        humanPausedUntil: new Date(NOW.getTime() + 60_000),
        duplicate: false,
      })),
    });
    expect(await runAiFallback(deps, input())).toBe("human-paused");
    expect(deps.sent).toEqual([]);
  });

  it("answers again once the pause has passed", async () => {
    const deps = makeDeps({
      saveInbound: vi.fn(async () => ({
        conversationId: "c1",
        messageId: "m1",
        createdAt: NOW,
        humanPausedUntil: new Date(NOW.getTime() - 1),
        duplicate: false,
      })),
    });
    expect(await runAiFallback(deps, input())).toBe("replied");
  });

  it("does not answer outside the 24 hour window", async () => {
    const deps = makeDeps();
    const old = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
    expect(await runAiFallback(deps, input({ receivedAt: old }))).toBe("window-closed");
  });

  it("answers only the last of several messages in a row", async () => {
    const deps = makeDeps({ hasNewerUserMessage: vi.fn(async () => true) });
    expect(await runAiFallback(deps, input())).toBe("superseded");
    expect(deps.sleep).toHaveBeenCalledWith(BURST_WAIT_MS);
    expect(deps.generateReply).not.toHaveBeenCalled();
  });

  it("respects the daily limit", async () => {
    const deps = makeDeps({ countRepliesSince: vi.fn(async () => 50) });
    expect(await runAiFallback(deps, input())).toBe("daily-limit");
  });

  it("adds the disclosure to the first reply, in the user's language", async () => {
    const deps = makeDeps({ hasAssistantMessage: vi.fn(async () => false) });
    await runAiFallback(deps, input({ text: "Здравствуйте, сколько стоит?" }));
    expect(deps.sent[0].startsWith(DISCLOSURE.ru)).toBe(true);
    const instructions = (deps.generateReply as ReturnType<typeof vi.fn>).mock.calls[0][0].instructions;
    expect(instructions).toContain("Reply in Russian.");
    expect(instructions).toContain("We sell saffron.");
  });

  it("does not repeat the disclosure later", async () => {
    const deps = makeDeps();
    await runAiFallback(deps, input());
    expect(deps.sent[0].startsWith("🤖")).toBe(false);
  });

  it("splits a long Cyrillic reply by bytes and saves it once", async () => {
    const long = "Шафран — это самая дорогая специя в мире. ".repeat(60);
    const deps = makeDeps({ generateReply: vi.fn(async () => long) });
    expect(await runAiFallback(deps, input())).toBe("replied");
    expect(deps.sent.length).toBe(3);
    for (const part of deps.sent) expect(byteLength(part)).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(deps.sent[2].endsWith("…")).toBe(true);
    expect(deps.saveAssistant).toHaveBeenCalledTimes(1);
    expect(deps.saveAssistant).toHaveBeenCalledWith("c1", expect.any(String), "mid1");
  });

  it("strips Markdown before sending", async () => {
    const deps = makeDeps({ generateReply: vi.fn(async () => "**Narxi:** 1 gramm — [saytda](https://x.uz)") });
    await runAiFallback(deps, input());
    expect(deps.sent[0]).toBe("Narxi: 1 gramm — saytda https://x.uz");
  });

  it("sends history as user/assistant turns", async () => {
    const deps = makeDeps({
      recentMessages: vi.fn(async () => [
        { role: "BOT" as const, text: "Sizga havola kerakmi?" },
        { role: "USER" as const, text: "narxi qancha" },
      ]),
    });
    await runAiFallback(deps, input());
    const call = (deps.generateReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.messages).toEqual([
      { role: "assistant", text: "Sizga havola kerakmi?" },
      { role: "user", text: "narxi qancha" },
    ]);
  });

  it("goes silent on an empty model answer", async () => {
    const deps = makeDeps({ generateReply: vi.fn(async () => null) });
    expect(await runAiFallback(deps, input())).toBe("empty");
    expect(deps.sent).toEqual([]);
  });

  it("never throws", async () => {
    const log = vi.fn();
    const deps = makeDeps({ generateReply: vi.fn(async () => { throw new Error("boom"); }), log });
    expect(await runAiFallback(deps, input())).toBe("error");
    expect(log).toHaveBeenCalled();
  });
});
