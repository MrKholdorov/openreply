import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { getCurrentWorkspaceContext, canManageWorkspace } from "@/lib/workspace-access";
import { getWorkspaceInstagramAccount } from "@/lib/instagram-accounts";
import { resolveModel } from "@/lib/ai/models";

const DEFAULT_DAILY_LIMIT = 50;

const updateSchema = z.object({
  instagramAccountId: z.string().min(1),
  enabled: z.boolean(),
  systemPrompt: z.string().max(4000).nullable().optional(),
  dailyLimit: z.number().int().min(0).max(1000),
});

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

// Which provider answers, never the key.
function providerInfo() {
  const resolved = resolveModel();
  return resolved
    ? { configured: true, provider: resolved.provider, model: resolved.model }
    : { configured: false, provider: null, model: null };
}

export async function GET(request: NextRequest) {
  const ctx = await getCurrentWorkspaceContext();
  if (!ctx) return fail("Unauthorized", 401);

  const account = await getWorkspaceInstagramAccount(
    ctx.workspaceId,
    request.nextUrl.searchParams.get("instagramAccountId")
  );
  if (!account) return fail("Instagram account not connected.", 400);

  const settings = await prisma.aiSettings.findUnique({
    where: { instagramId: account.instagramId },
  });

  return NextResponse.json({
    success: true,
    data: {
      account: { id: account.id, username: account.username },
      enabled: settings?.enabled ?? false,
      systemPrompt: settings?.systemPrompt ?? "",
      dailyLimit: settings?.dailyLimit ?? DEFAULT_DAILY_LIMIT,
      canEdit: canManageWorkspace(ctx.role),
      ai: providerInfo(),
    },
  });
}

export async function PUT(request: NextRequest) {
  const ctx = await getCurrentWorkspaceContext();
  if (!ctx) return fail("Unauthorized", 401);
  if (!canManageWorkspace(ctx.role)) return fail("Only an owner or admin can change the AI assistant.", 403);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("Invalid request body", 400);
  }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return fail("Invalid AI settings", 400);

  const account = await getWorkspaceInstagramAccount(ctx.workspaceId, parsed.data.instagramAccountId);
  // getWorkspaceInstagramAccount falls back to the newest account for "all";
  // a write must name exactly the account it changes.
  if (!account || account.id !== parsed.data.instagramAccountId) {
    return fail("Instagram account not connected.", 400);
  }

  const systemPrompt = parsed.data.systemPrompt?.trim() || null;
  const saved = await prisma.aiSettings.upsert({
    where: { instagramId: account.instagramId },
    create: {
      instagramId: account.instagramId,
      enabled: parsed.data.enabled,
      systemPrompt,
      dailyLimit: parsed.data.dailyLimit,
    },
    update: {
      enabled: parsed.data.enabled,
      systemPrompt,
      dailyLimit: parsed.data.dailyLimit,
    },
  });

  return NextResponse.json({
    success: true,
    data: {
      enabled: saved.enabled,
      systemPrompt: saved.systemPrompt ?? "",
      dailyLimit: saved.dailyLimit,
      ai: providerInfo(),
    },
  });
}
