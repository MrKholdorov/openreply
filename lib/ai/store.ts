// Postgres access for the AI assistant. Every function here is a thin query so
// fallback.ts can take them as injected dependencies and be tested without a DB.
import { prisma } from "@/lib/db/client";
import { Prisma } from "@/app/generated/prisma/client";
import type { StoredMessage, StoredRole } from "./types";

export interface AiAccountSettings {
  enabled: boolean;
  systemPrompt: string | null;
  dailyLimit: number;
}

export async function getSettings(instagramId: string): Promise<AiAccountSettings | null> {
  return prisma.aiSettings.findUnique({
    where: { instagramId },
    select: { enabled: true, systemPrompt: true, dailyLimit: true },
  });
}

async function conversationFor(instagramId: string, userId: string) {
  return prisma.aiConversation.upsert({
    where: { instagramId_userId: { instagramId, userId } },
    create: { instagramId, userId },
    update: {},
    select: { id: true, humanPausedUntil: true },
  });
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export interface SavedInbound {
  conversationId: string;
  messageId: string;
  createdAt: Date;
  humanPausedUntil: Date | null;
  duplicate: boolean;
}

/** Store an inbound DM. A repeat of the same Instagram mid comes back as a duplicate. */
export async function saveInbound(input: {
  instagramId: string;
  userId: string;
  mid: string;
  text: string;
}): Promise<SavedInbound> {
  const conversation = await conversationFor(input.instagramId, input.userId);
  try {
    const message = await prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: "USER",
        text: input.text,
        mid: input.mid,
      },
      select: { id: true, createdAt: true },
    });
    return {
      conversationId: conversation.id,
      messageId: message.id,
      createdAt: message.createdAt,
      humanPausedUntil: conversation.humanPausedUntil,
      duplicate: false,
    };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return {
      conversationId: conversation.id,
      messageId: "",
      createdAt: new Date(0),
      humanPausedUntil: conversation.humanPausedUntil,
      duplicate: true,
    };
  }
}

/** True when the user sent another message after this one: only the last gets an answer. */
export async function hasNewerUserMessage(
  conversationId: string,
  after: { messageId: string; createdAt: Date }
): Promise<boolean> {
  const newer = await prisma.aiMessage.findFirst({
    where: {
      conversationId,
      role: "USER",
      id: { not: after.messageId },
      createdAt: { gte: after.createdAt },
    },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  if (!newer) return false;
  // Same millisecond: break the tie on id so exactly one job answers.
  return newer.createdAt > after.createdAt || newer.id > after.messageId;
}

export async function countRepliesSince(instagramId: string, since: Date): Promise<number> {
  return prisma.aiMessage.count({
    where: { role: "ASSISTANT", createdAt: { gte: since }, conversation: { instagramId } },
  });
}

export async function recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]> {
  const rows = await prisma.aiMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { role: true, text: true },
  });
  return rows.reverse().map((row) => ({ role: row.role as StoredRole, text: row.text }));
}

export async function hasAssistantMessage(conversationId: string): Promise<boolean> {
  const row = await prisma.aiMessage.findFirst({
    where: { conversationId, role: "ASSISTANT" },
    select: { id: true },
  });
  return Boolean(row);
}

export async function saveAssistant(conversationId: string, text: string, mid: string | null) {
  await prisma.aiMessage.create({
    data: { conversationId, role: "ASSISTANT", text, mid },
  });
}

/** Record a message someone other than the user sent (a campaign DM or a human reply). */
export async function appendOutbound(input: {
  instagramId: string;
  userId: string;
  role: Extract<StoredRole, "BOT" | "HUMAN">;
  text: string;
  mid?: string | null;
}) {
  const conversation = await conversationFor(input.instagramId, input.userId);
  try {
    await prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: input.role,
        text: input.text,
        mid: input.mid ?? null,
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

export async function setHumanPause(instagramId: string, userId: string, until: Date) {
  await prisma.aiConversation.upsert({
    where: { instagramId_userId: { instagramId, userId } },
    create: { instagramId, userId, humanPausedUntil: until },
    update: { humanPausedUntil: until },
  });
}

/** Whether a mid is one the AI (or a tracked bot send) already stored as outbound. */
export async function isStoredOutboundMid(instagramId: string, mid: string): Promise<boolean> {
  const row = await prisma.aiMessage.findFirst({
    where: { mid, role: { in: ["ASSISTANT", "BOT"] }, conversation: { instagramId } },
    select: { id: true },
  });
  return Boolean(row);
}
