/**
 * Inline DM queue (QUEUE_MODE=inline).
 *
 * Runs each job inside the request that enqueued it — normally the Meta
 * webhook — so no separate always-on worker process is needed. The webhook
 * answers once the reply has been sent, typically within a couple of seconds.
 *
 * Trade-offs against the BullMQ worker:
 * - Delayed jobs (pacing holds, read fallbacks, follow-ups, AI echo checks,
 *   retry back-offs) cannot wait without a worker, so they are skipped and
 *   reported through `onSkip`.
 *   Do not combine inline mode with comment pacing (COMMENT_DM_MAX_PER_HOUR),
 *   follow-gated campaigns, or AI human-takeover detection: each depends on a
 *   delayed job.
 * - A failed job is not retried; it is reported through `onError` and the
 *   webhook still answers 200, so Meta does not redeliver the event and risk a
 *   duplicate DM.
 */

import type { JobsOptions } from "bullmq";
import type { DmQueueJob } from "./client";

export interface InlineQueueHandlers {
  run: (name: string, data: DmQueueJob, jobId: string | undefined) => Promise<void>;
  onSkip: (name: string, jobId: string | undefined, delayMs: number) => void | Promise<void>;
  onError: (name: string, jobId: string | undefined, error: unknown) => void | Promise<void>;
}

export interface InlineQueue {
  add(name: string, data: DmQueueJob, opts?: JobsOptions): Promise<void>;
  getJobCounts(...states: string[]): Promise<Record<string, number>>;
}

export function createInlineQueue(handlers: InlineQueueHandlers): InlineQueue {
  return {
    async add(name, data, opts) {
      const delayMs = opts?.delay ?? 0;
      if (delayMs > 0) {
        await handlers.onSkip(name, opts?.jobId, delayMs);
        return;
      }
      try {
        await handlers.run(name, data, opts?.jobId);
      } catch (error) {
        await handlers.onError(name, opts?.jobId, error);
      }
    },
    async getJobCounts(...states) {
      return Object.fromEntries(states.map((state) => [state, 0]));
    },
  };
}
