import { describe, it, expect, vi, afterEach } from "vitest";
import { splitMessage, byteLength } from "@/lib/ai/split";
import { detectLanguage, stripMarkdown } from "@/lib/ai/assistant";
import { isAffirmative } from "@/lib/ai/campaign-nudge";
import { resolveModel, DEFAULT_GEMINI_MODEL } from "@/lib/ai/models";
import { generateReply } from "@/lib/ai/provider";
import { toGeminiContents } from "@/lib/ai/providers/gemini";
import { extractOutputText } from "@/lib/ai/providers/openai";
import { classifyEcho, parseEchoEvents, HUMAN_PAUSE_MS, type EchoDeps } from "@/lib/ai/handoff";
import {
  setBotMessageRedis,
  recordBotSend,
  isBotMessage,
  getPendingButton,
  claimNudgeSlot,
} from "@/lib/ai/bot-messages";

describe("splitMessage (1000 bytes)", () => {
  it("keeps short text whole", () => {
    expect(splitMessage("Salom!")).toEqual(["Salom!"]);
  });

  it("counts bytes, not characters", () => {
    const text = "ж".repeat(600); // 1200 bytes, 600 characters
    const parts = splitMessage(text);
    expect(parts.length).toBe(2);
    for (const p of parts) expect(byteLength(p)).toBeLessThanOrEqual(1000);
    expect(parts.join("")).toBe(text);
  });

  it("never cuts inside an emoji", () => {
    const text = "👨‍👩‍👧‍👦".repeat(60);
    for (const p of splitMessage(text, { limit: 100, maxParts: 50 })) {
      expect(p).toMatch(/^(👨‍👩‍👧‍👦)+$/u);
    }
  });

  it("prefers paragraph boundaries", () => {
    const a = "a".repeat(600);
    const b = "b".repeat(600);
    expect(splitMessage(`${a}\n\n${b}`)).toEqual([a, b]);
  });

  it("caps at three messages with an ellipsis", () => {
    const parts = splitMessage("soʻz ".repeat(2000));
    expect(parts.length).toBe(3);
    expect(parts[2].endsWith("…")).toBe(true);
    expect(byteLength(parts[2])).toBeLessThanOrEqual(1000);
  });
});

describe("detectLanguage", () => {
  it.each([
    ["Assalomu alaykum, narxi qancha?", "uz-latn"],
    ["Здравствуйте, сколько стоит?", "ru"],
    ["Ассалому алайкум, нархи қанча?", "uz-cyrl"],
    ["ҳа", "uz-cyrl"],
  ])("%s → %s", (text, lang) => {
    expect(detectLanguage(text)).toBe(lang);
  });
});

describe("stripMarkdown", () => {
  it("removes emphasis, headings and links", () => {
    expect(stripMarkdown("# Narx\n**1 g** — *arzon*\n- birinchi\n[sayt](https://a.uz)")).toBe(
      "Narx\n1 g — arzon\n• birinchi\nsayt https://a.uz"
    );
  });
});

describe("isAffirmative", () => {
  it.each(["ha", "Haaa", "xa", "ҳа", "Да!", "yes", "YESSS", "+", "++", "ha."])("%s is yes", (t) => {
    expect(isAffirmative(t)).toBe(true);
  });
  it.each(["ok", "👍", "❤️", "haha", "ха-ха", "hali", "salom", ""])("%s is not", (t) => {
    expect(isAffirmative(t)).toBe(false);
  });
});

describe("resolveModel", () => {
  it("needs both a provider and its key", () => {
    expect(resolveModel({})).toBeNull();
    expect(resolveModel({ AI_PROVIDER: "gemini" })).toBeNull();
    expect(resolveModel({ GEMINI_API_KEY: "k" })).toBeNull();
    expect(resolveModel({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "k" })).toEqual({
      provider: "gemini",
      apiKey: "k",
      model: DEFAULT_GEMINI_MODEL,
    });
  });
  it("honours a model override", () => {
    expect(resolveModel({ AI_PROVIDER: "Gemini", GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-x" })?.model).toBe("gemini-x");
  });
  it("supports OpenAI", () => {
    expect(resolveModel({ AI_PROVIDER: "openai", OPENAI_API_KEY: "k" })?.provider).toBe("openai");
  });
  it("generateReply returns null with no key, without calling out", async () => {
    expect(await generateReply({ instructions: "x", messages: [{ role: "user", text: "hi" }], maxOutputTokens: 10 }, {})).toBeNull();
  });
});

describe("Gemini history", () => {
  it("starts with a user turn and merges same-role runs", () => {
    expect(
      toGeminiContents([
        { role: "assistant", text: "Opening DM" },
        { role: "user", text: "salom" },
        { role: "user", text: "narxi?" },
        { role: "assistant", text: "100 ming" },
      ])
    ).toEqual([
      { role: "user", parts: [{ text: "salom\nnarxi?" }] },
      { role: "model", parts: [{ text: "100 ming" }] },
    ]);
  });
});

describe("Gemini provider", () => {
  afterEach(() => vi.doUnmock("@google/genai"));

  it("asks for minimal thinking and retries without it when refused", async () => {
    vi.resetModules();
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(new Error("thinking_level is not supported for this model"))
      .mockResolvedValueOnce({ text: " Salom! " });
    vi.doMock("@google/genai", () => ({
      GoogleGenAI: class {
        models = { generateContent };
      },
      ThinkingLevel: { MINIMAL: "MINIMAL" },
    }));
    const { generateGeminiReply } = await import("@/lib/ai/providers/gemini");
    const text = await generateGeminiReply(
      { apiKey: "k", model: "gemini-3.6-flash" },
      { instructions: "rules", messages: [{ role: "user", text: "salom" }], maxOutputTokens: 100 }
    );
    expect(text).toBe("Salom!");
    expect(generateContent.mock.calls[0][0].config).toMatchObject({
      systemInstruction: "rules",
      maxOutputTokens: 100,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    });
    expect(generateContent.mock.calls[1][0].config.thinkingConfig).toBeUndefined();
  });
});

describe("OpenAI output", () => {
  it("reads output_text parts of message items", () => {
    expect(
      extractOutputText({
        output: [
          { type: "reasoning" },
          { type: "message", content: [{ type: "output_text", text: "Salom" }] },
        ],
      })
    ).toBe("Salom");
  });
});

describe("echo handoff", () => {
  const echo = { instagramAccountId: "ig1", userId: "u1", mid: "m1", text: "Qoʻlda javob", isTemplate: false };
  const deps = (over: Partial<EchoDeps> = {}): EchoDeps => ({
    isBotMessage: vi.fn(async () => false),
    isStoredOutboundMid: vi.fn(async () => false),
    setHumanPause: vi.fn(async () => {}),
    appendHuman: vi.fn(async () => {}),
    now: () => new Date("2026-11-29T00:00:00Z"),
    ...over,
  });

  it("an unknown echo is a person: pause 12 hours", async () => {
    const d = deps();
    expect(await classifyEcho(echo, d)).toBe("human");
    expect(d.setHumanPause).toHaveBeenCalledWith("ig1", "u1", new Date(Date.parse("2026-11-29T00:00:00Z") + HUMAN_PAUSE_MS));
  });
  it("a button template echo is the bot", async () => {
    const d = deps();
    expect(await classifyEcho({ ...echo, isTemplate: true }, d)).toBe("bot");
    expect(d.setHumanPause).not.toHaveBeenCalled();
  });
  it("a tracked mid is the bot", async () => {
    expect(await classifyEcho(echo, deps({ isBotMessage: vi.fn(async () => true) }))).toBe("bot");
  });
  it("without Redis an echo proves nothing", async () => {
    const d = deps({ isBotMessage: vi.fn(async () => null) });
    expect(await classifyEcho(echo, d)).toBe("unknown");
    expect(d.setHumanPause).not.toHaveBeenCalled();
  });
  it("parses echoes from a webhook", () => {
    expect(
      parseEchoEvents({
        object: "instagram",
        entry: [
          {
            id: "ig1",
            time: 0,
            messaging: [
              { sender: { id: "ig1" }, recipient: { id: "u1" }, message: { mid: "m1", text: "hi", is_echo: true } },
              { sender: { id: "u1" }, recipient: { id: "ig1" }, message: { mid: "m2", text: "not echo" } },
              {
                sender: { id: "ig1" },
                recipient: { id: "u1" },
                message: { mid: "m3", is_echo: true, attachments: [{ type: "template" }] },
              },
            ],
          },
        ],
      })
    ).toEqual([
      { instagramAccountId: "ig1", userId: "u1", mid: "m1", text: "hi", isTemplate: false },
      { instagramAccountId: "ig1", userId: "u1", mid: "m3", text: "", isTemplate: true },
    ]);
  });
});

describe("bot message tracking", () => {
  afterEach(() => setBotMessageRedis(undefined));

  function fakeRedis() {
    const store = new Map<string, string>();
    return {
      store,
      async set(key: string, value: string, ...args: (string | number)[]) {
        if (args.includes("NX") && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      async get(key: string) {
        return store.get(key) ?? null;
      },
      async del(key: string) {
        store.delete(key);
        return 1;
      },
      async exists(key: string) {
        return store.has(key) ? 1 : 0;
      },
    };
  }

  it("is a silent no-op without Redis", async () => {
    setBotMessageRedis(null);
    await recordBotSend({ instagramAccountId: "ig1", userId: "u1", mid: "m1", text: "x", button: { kind: "none" } });
    expect(await isBotMessage({ instagramAccountId: "ig1", userId: "u1", mid: "m1" })).toBeNull();
    expect(await getPendingButton("ig1", "u1")).toBeNull();
  });

  it("records mids, text and the pending button; a link button clears it", async () => {
    const redis = fakeRedis();
    setBotMessageRedis(redis);
    await recordBotSend({
      instagramAccountId: "ig1",
      userId: "u1",
      mid: "m1",
      text: "Sizga havola kerakmi?",
      button: { kind: "postback", buttonTitle: "Ha", payload: "reveal:a1" },
    });
    expect(await isBotMessage({ instagramAccountId: "ig1", userId: "u1", mid: "m1" })).toBe(true);
    expect(await isBotMessage({ instagramAccountId: "ig1", userId: "u1", mid: "other", text: "Sizga havola kerakmi?" })).toBe(true);
    expect(await isBotMessage({ instagramAccountId: "ig1", userId: "u1", mid: "other", text: "boshqa" })).toBe(false);
    expect(await getPendingButton("ig1", "u1")).toEqual({ text: "Sizga havola kerakmi?", buttonTitle: "Ha", payload: "reveal:a1" });

    await recordBotSend({ instagramAccountId: "ig1", userId: "u1", mid: "m2", text: "Mana havola", button: { kind: "link" } });
    expect(await getPendingButton("ig1", "u1")).toBeNull();
  });

  it("allows one nudge a minute", async () => {
    setBotMessageRedis(fakeRedis());
    expect(await claimNudgeSlot("ig1", "u1")).toBe(true);
    expect(await claimNudgeSlot("ig1", "u1")).toBe(false);
  });
});
