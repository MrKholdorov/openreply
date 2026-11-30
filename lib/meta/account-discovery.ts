// Finding the Instagram accounts a Unified login token can act for.
//
// The token is a business system user token, not an Instagram account, so the
// accounts have to be looked up. /me/assigned_instagram_accounts is the
// documented route, but Meta silently drops business_management from the
// token when the app lacks Advanced Access to public_profile (Development mode
// included). Then routes 1–4 come back empty although the token can still
// reach the account by its ID, which is why route 5 exists: the owner pins the
// IG User ID (Business Settings > Instagram accounts > ID: 1784…) in
// META_INSTAGRAM_ACCOUNT_IDS.
//
// Logs carry route names, counts, IDs and usernames only, never the token.
import { getMetaGraphApiVersion } from "@/lib/env";

export interface DiscoveredAccount {
  id: string;
  username?: string;
}

type Route = "assigned" | "debug_token" | "businesses" | "pages" | "env";

function base() {
  return `https://graph.facebook.com/${getMetaGraphApiVersion()}`;
}

class GraphError extends Error {}

async function graphGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${base()}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url.toString());
  const body = (await response.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!response.ok || body.error) {
    // Graph error messages name the problem, not the token; still keep them short.
    throw new GraphError(`${body.error?.code ?? response.status}: ${(body.error?.message ?? "request failed").slice(0, 200)}`);
  }
  return body;
}

function log(route: Route, found: DiscoveredAccount[] | string) {
  if (typeof found === "string") {
    console.warn(`[Instagram accounts] ${route}: failed (${found})`);
    return;
  }
  const list = found.map((a) => (a.username ? `${a.id} @${a.username}` : a.id)).join(", ");
  console.log(`[Instagram accounts] ${route}: ${found.length}${list ? ` (${list})` : ""}`);
}

function unique(accounts: DiscoveredAccount[]): DiscoveredAccount[] {
  const seen = new Map<string, DiscoveredAccount>();
  for (const account of accounts) {
    if (!account.id) continue;
    const prior = seen.get(account.id);
    seen.set(account.id, { id: account.id, username: account.username ?? prior?.username });
  }
  return [...seen.values()];
}

/**
 * Resolve candidate IDs through the token. The ID Meta returns is the IG User
 * ID the webhooks and messaging API use, which is not always the ID asked for
 * (an asset ID from the login dialog, say): the returned one wins, and IDs the
 * token cannot read are dropped.
 */
async function verify(accessToken: string, ids: string[]): Promise<DiscoveredAccount[]> {
  const out: DiscoveredAccount[] = [];
  for (const id of ids) {
    try {
      const account = await graphGet<{ id?: string; username?: string }>(encodeURIComponent(id), {
        fields: "id,username",
        access_token: accessToken,
      });
      if (account.id) out.push({ id: account.id, username: account.username });
    } catch (error) {
      console.warn(`[Instagram accounts] ${id}: not readable with this token (${(error as Error).message})`);
    }
  }
  return unique(out);
}

async function viaAssigned(accessToken: string) {
  const data = await graphGet<{ data?: DiscoveredAccount[] }>("me/assigned_instagram_accounts", {
    fields: "id,username",
    access_token: accessToken,
  });
  return unique(data.data ?? []);
}

async function viaDebugToken(accessToken: string, appToken: string) {
  const data = await graphGet<{
    data?: { granular_scopes?: Array<{ scope?: string; target_ids?: string[] }> };
  }>("debug_token", { input_token: accessToken, access_token: appToken });
  const ids = (data.data?.granular_scopes ?? [])
    .filter((s) => s.scope?.startsWith("instagram_"))
    .flatMap((s) => s.target_ids ?? []);
  return ids.length ? verify(accessToken, [...new Set(ids)]) : [];
}

async function viaBusinesses(accessToken: string) {
  const businesses = await graphGet<{ data?: Array<{ id: string }> }>("me/businesses", {
    fields: "id",
    access_token: accessToken,
  });
  const found: DiscoveredAccount[] = [];
  for (const business of businesses.data ?? []) {
    for (const edge of ["instagram_business_accounts", "owned_instagram_accounts", "instagram_accounts"]) {
      try {
        const page = await graphGet<{ data?: DiscoveredAccount[] }>(`${encodeURIComponent(business.id)}/${edge}`, {
          fields: "id,username",
          access_token: accessToken,
        });
        found.push(...(page.data ?? []));
      } catch (error) {
        console.warn(`[Instagram accounts] business ${business.id}/${edge}: failed (${(error as Error).message})`);
      }
    }
  }
  return unique(found);
}

async function viaPages(accessToken: string) {
  const pages = await graphGet<{
    data?: Array<{ instagram_business_account?: DiscoveredAccount }>;
  }>("me/accounts", { fields: "instagram_business_account{id,username}", access_token: accessToken });
  return unique((pages.data ?? []).flatMap((p) => (p.instagram_business_account ? [p.instagram_business_account] : [])));
}

export function configuredAccountIds(raw: string | undefined = process.env.META_INSTAGRAM_ACCOUNT_IDS): string[] {
  return (raw ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^\d+$/.test(id));
}

export const NO_ACCOUNT_MESSAGE =
  "No Instagram account is assigned to this login. Add business_management to the Meta login configuration and connect again, or set META_INSTAGRAM_ACCOUNT_IDS to the IG User ID from Business Settings > Instagram accounts.";

/** Try each route in order and return the first that finds an account. */
export async function discoverInstagramAccounts(
  accessToken: string,
  { appId, appSecret }: { appId: string; appSecret: string }
): Promise<DiscoveredAccount[]> {
  const routes: Array<[Route, () => Promise<DiscoveredAccount[]>]> = [
    ["assigned", () => viaAssigned(accessToken)],
    ["debug_token", () => viaDebugToken(accessToken, `${appId}|${appSecret}`)],
    ["businesses", () => viaBusinesses(accessToken)],
    ["pages", () => viaPages(accessToken)],
    ["env", () => verify(accessToken, configuredAccountIds())],
  ];

  for (const [route, run] of routes) {
    try {
      const found = await run();
      log(route, found);
      if (found.length) return found;
    } catch (error) {
      log(route, error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(NO_ACCOUNT_MESSAGE);
}
