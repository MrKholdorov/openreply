/**
 * Inline queue — runs DM jobs inside the webhook request instead of handing
 * them to a separate always-on worker (QUEUE_MODE=inline).
 */

import { describe, expect, it, vi } from "vitest";
import { createInlineQueue } from "../lib/queue/inline-queue";

describe("createInlineQueue", () => {
  it("runs an undelayed job immediately with its name, data and id", async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const queue = createInlineQueue({ run, onSkip: vi.fn(), onError: vi.fn() });

    await queue.add("process-message", { messageId: "m1" } as never, {
      jobId: "message_1",
    });

    expect(run).toHaveBeenCalledWith("process-message", { messageId: "m1" }, "message_1");
  });

  it("skips a delayed job and reports it instead of running it", async () => {
    const run = vi.fn();
    const onSkip = vi.fn();
    const queue = createInlineQueue({ run, onSkip, onError: vi.fn() });

    await queue.add("process-postback", { userId: "u1" } as never, {
      delay: 300_000,
      jobId: "read_fallback_1",
    });

    expect(run).not.toHaveBeenCalled();
    expect(onSkip).toHaveBeenCalledWith("process-postback", "read_fallback_1", 300_000);
  });

  it("reports a failing job without throwing, so the webhook still answers 200", async () => {
    const failure = new Error("Instagram 500");
    const onError = vi.fn();
    const queue = createInlineQueue({
      run: vi.fn().mockRejectedValue(failure),
      onSkip: vi.fn(),
      onError,
    });

    await expect(
      queue.add("process-comment", { commentId: "c1" } as never, { jobId: "comment_1" })
    ).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith("process-comment", "comment_1", failure);
  });

  it("reports empty job counts, since nothing is ever queued", async () => {
    const queue = createInlineQueue({ run: vi.fn(), onSkip: vi.fn(), onError: vi.fn() });

    await expect(
      queue.getJobCounts("waiting", "active", "delayed", "failed")
    ).resolves.toEqual({ waiting: 0, active: 0, delayed: 0, failed: 0 });
  });
});
