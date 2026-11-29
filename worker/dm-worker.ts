import { createDMWorker } from "@/lib/queue/dm-worker";
import { pruneWebhookEvents } from "@/lib/ops/webhook-retention";
import { recordWorkerHeartbeat } from "@/lib/ops/worker-health";
import { reconcileComments } from "@/lib/polling/comment-reconciler";
import { describeAi, isAiConfigured } from "@/lib/triage/ai";
import { checkAiConnection } from "@/lib/triage/ai-check";
import { isNotifyConfigured } from "@/lib/triage/config";
import { checkNotifyChannel } from "@/lib/triage/notify-check";
import { recordWorkerCapabilities } from "@/lib/triage/state";
import { replyButtonsReady, startTelegramUpdates } from "@/lib/triage/telegram-updates";
import os from "node:os";

const worker = createDMWorker();
// The buttons under a "needs you" notice: the owner's taps arrive here.
const ownerActions = startTelegramUpdates();
const startedAt = new Date().toISOString();
const HEARTBEAT_INTERVAL_MS = 30_000;
// Polling safety net for comments that webhooks miss. Runs in the worker because
// it must fire every few minutes and Vercel's free crons only run once a day.
const POLL_INTERVAL_MS = Number(
  process.env.COMMENT_POLL_INTERVAL_MS ?? 5 * 60_000
);

console.log("[DM Worker] Started");

async function heartbeat() {
  try {
    await recordWorkerHeartbeat({
      pid: process.pid,
      hostname: os.hostname(),
      startedAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("[DM Worker] Heartbeat failed:", message);
  }

  // DM triage status for the Settings page: whether the model and the
  // notification channel are configured in this worker's environment, and
  // whether the channel has been proven to deliver. Kept apart from the
  // heartbeat above so nothing here can make the worker look unhealthy.
  try {
    await recordWorkerCapabilities({
      ai: isAiConfigured(),
      aiModel: describeAi(),
      aiCheck: await checkAiConnection(),
      notify: isNotifyConfigured(),
      notifyCheck: await checkNotifyChannel(),
      replyButtons: replyButtonsReady(),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    console.error(`[Triage] Could not record worker status (${name})`);
  }
}

void heartbeat();
const heartbeatTimer = setInterval(() => void heartbeat(), HEARTBEAT_INTERVAL_MS);

async function poll() {
  try {
    await reconcileComments();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("[DM Worker] Comment reconciliation failed:", message);
  }
}

// Kick off one sweep shortly after boot, then on a fixed interval.
setTimeout(() => void poll(), 10_000);
const pollTimer = setInterval(() => void poll(), POLL_INTERVAL_MS);

// Raw webhook deliveries are kept for a month (lib/ops/webhook-retention.ts).
// Here rather than in a Vercel cron because the first runs have months to
// clear, and a run takes longer than a serverless function is given.
const PRUNE_FIRST_RUN_MS = 5 * 60_000;
const PRUNE_INTERVAL_MS = 6 * 60 * 60_000;

async function prune() {
  try {
    const result = await pruneWebhookEvents();
    if (result.deleted > 0) {
      console.log(
        `[DM Worker] Deleted ${result.deleted} webhook deliveries older than ${result.days} days` +
          (result.more ? "; more are left for the next run" : "")
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("[DM Worker] Clearing old webhook deliveries failed:", message);
  }
}

const pruneFirstRun = setTimeout(() => void prune(), PRUNE_FIRST_RUN_MS);
const pruneTimer = setInterval(() => void prune(), PRUNE_INTERVAL_MS);

async function shutdown(signal: string) {
  console.log(`[DM Worker] ${signal} received, closing worker`);
  clearInterval(heartbeatTimer);
  clearInterval(pollTimer);
  clearTimeout(pruneFirstRun);
  clearInterval(pruneTimer);
  await ownerActions.stop();
  await worker.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
