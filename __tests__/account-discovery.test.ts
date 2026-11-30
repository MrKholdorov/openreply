import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configuredAccountIds,
  discoverInstagramAccounts,
  NO_ACCOUNT_MESSAGE,
} from "@/lib/meta/account-discovery";

// Routes keyed by path; each test supplies the Graph answers it needs and the
// rest return an empty list, which is what Meta does when business_management
// was dropped from the token.
const answers = new Map<string, unknown>();
const fetchMock = vi.fn(async (input: string | URL) => {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/v[\d.]+\//, "");
  const body = answers.has(path) ? answers.get(path) : { data: [] };
  const status = (body as { error?: unknown })?.error ? 400 : 200;
  return new Response(JSON.stringify(body), { status });
});
const paths = () =>
  fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname.replace(/^\/v[\d.]+\//, ""));
const creds = { appId: "app", appSecret: "secret" };

beforeEach(() => {
  answers.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Unified login account discovery", () => {
  it("1. uses /me/assigned_instagram_accounts when it answers, with one request", async () => {
    answers.set("me/assigned_instagram_accounts", { data: [{ id: "1784001", username: "safranbonu" }] });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784001", username: "safranbonu" }]);
    expect(paths()).toEqual(["me/assigned_instagram_accounts"]);
  });

  it("2. falls back to debug_token granular scopes, verifying each target", async () => {
    answers.set("debug_token", {
      data: {
        granular_scopes: [
          { scope: "business_management", target_ids: ["999"] },
          { scope: "instagram_basic", target_ids: ["1784002"] },
          { scope: "instagram_manage_messages", target_ids: ["1784002"] },
        ],
      },
    });
    answers.set("1784002", { id: "1784002", username: "shop" });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784002", username: "shop" }]);
    expect(paths()).toEqual(["me/assigned_instagram_accounts", "debug_token", "1784002"]);
    const debug = fetchMock.mock.calls[1][0];
    expect(String(debug)).toContain("access_token=app%7Csecret");
  });

  it("3. then the businesses' Instagram edges", async () => {
    answers.set("me/businesses", { data: [{ id: "b1" }] });
    answers.set("b1/owned_instagram_accounts", { data: [{ id: "1784003", username: "biz" }] });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784003", username: "biz" }]);
    expect(paths()).toContain("b1/instagram_business_accounts");
    expect(paths()).toContain("b1/instagram_accounts");
  });

  it("4. then the Pages' linked Instagram accounts", async () => {
    answers.set("me/accounts", { data: [{ instagram_business_account: { id: "1784004", username: "page" } }, {}] });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784004", username: "page" }]);
  });

  it("5. finally META_INSTAGRAM_ACCOUNT_IDS, each checked through the token", async () => {
    vi.stubEnv("META_INSTAGRAM_ACCOUNT_IDS", " 1784005 , notanid, 1784006");
    answers.set("1784005", { id: "1784005", username: "five" });
    answers.set("1784006", { error: { code: 100, message: "Unsupported get request" } });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784005", username: "five" }]);
    expect(paths().slice(0, 4)).toEqual([
      "me/assigned_instagram_accounts",
      "debug_token",
      "me/businesses",
      "me/accounts",
    ]);
  });

  it("prefers the IG User ID Meta returns over an asset ID it was given", async () => {
    vi.stubEnv("META_INSTAGRAM_ACCOUNT_IDS", "123456789012345");
    answers.set("123456789012345", { id: "17841400000000001", username: "real" });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "17841400000000001", username: "real" }]);
  });

  it("keeps going when a route errors", async () => {
    answers.set("me/assigned_instagram_accounts", { error: { code: 10, message: "permission" } });
    answers.set("me/accounts", { data: [{ instagram_business_account: { id: "1784007" } }] });
    expect(await discoverInstagramAccounts("tok", creds)).toEqual([{ id: "1784007" }]);
  });

  it("explains what to set when nothing is found", async () => {
    await expect(discoverInstagramAccounts("tok", creds)).rejects.toThrow(NO_ACCOUNT_MESSAGE);
  });

  it("never logs the token", async () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    answers.set("me/assigned_instagram_accounts", { data: [{ id: "1784001" }] });
    await discoverInstagramAccounts("SECRET-TOKEN-VALUE", creds);
    const output = [...log.mock.calls, ...warn.mock.calls].flat().join(" ");
    expect(output).not.toContain("SECRET-TOKEN-VALUE");
  });

  it("parses the configured ID list", () => {
    expect(configuredAccountIds("1, 2 ,x,,3")).toEqual(["1", "2", "3"]);
    expect(configuredAccountIds(undefined)).toEqual([]);
  });
});
