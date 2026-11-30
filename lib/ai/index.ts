// Production wiring for the AI fallback: real Postgres, Redis, Instagram and
// model behind the injected interface fallback.ts is tested against.
import { prisma } from "@/lib/db/client";
import {
  createInstagramContext,
  sendDirectMessage,
  sendDirectMessageWithButton,
  type InstagramContext,
} from "@/lib/instagram/provider";
import * as store from "./store";
import { claimNudgeSlot, getPendingButton, runAsAi } from "./bot-messages";
import { generateReply } from "./provider";
import { resolveModel } from "./models";
import { runAiFallback, type FallbackOutcome } from "./fallback";

export interface InboundDmForAi {
  instagramAccountId: string;
  accountConnectionId?: string;
  senderId: string;
  messageId: string;
  messageText: string;
  receivedAt: Date;
  matchedCampaign: boolean;
}

export async function handleInboundDmForAi(input: InboundDmForAi): Promise<FallbackOutcome> {
  let context: InstagramContext | null = null;
  const instagramContext = async () => {
    if (context) return context;
    const account = await prisma.instagramAccount.findFirst({
      where: {
        instagramId: input.instagramAccountId,
        ...(input.accountConnectionId ? { id: input.accountConnectionId } : {}),
      },
    });
    if (!account) throw new Error("Instagram account not found");
    context = await createInstagramContext(account, `ai:${input.messageId}`);
    return context;
  };

  const outcome = await runAiFallback(
    {
      aiConfigured: () => resolveModel() !== null,
      getSettings: store.getSettings,
      saveInbound: store.saveInbound,
      hasNewerUserMessage: store.hasNewerUserMessage,
      countRepliesSince: store.countRepliesSince,
      recentMessages: store.recentMessages,
      hasAssistantMessage: store.hasAssistantMessage,
      saveAssistant: store.saveAssistant,
      getPendingButton,
      claimNudgeSlot,
      sendButton: async (button) => {
        await sendDirectMessageWithButton({
          context: await instagramContext(),
          instagramAccountId: input.instagramAccountId,
          userId: input.senderId,
          text: button.text,
          buttonTitle: button.buttonTitle,
          payload: button.payload,
        });
      },
      sendText: async (text) => {
        const ctx = await instagramContext();
        const result = await runAsAi(() =>
          sendDirectMessage({
            context: ctx,
            instagramAccountId: input.instagramAccountId,
            userId: input.senderId,
            message: text,
          })
        );
        return result?.message_id ?? null;
      },
      generateReply,
      now: () => new Date(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (message) => console.error(message),
    },
    {
      instagramAccountId: input.instagramAccountId,
      userId: input.senderId,
      messageId: input.messageId,
      text: input.messageText,
      receivedAt: input.receivedAt,
      matchedCampaign: input.matchedCampaign,
    }
  );

  if (outcome !== "campaign" && outcome !== "disabled" && outcome !== "no-key") {
    console.log(`[AI] ${input.instagramAccountId} ← ${input.senderId}: ${outcome}`);
  }
  return outcome;
}
