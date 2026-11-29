import { prisma } from "@/lib/db/client";

/**
 * Raw webhook deliveries are kept for a month, then deleted.
 *
 * Every delivery from Meta is stored whole (app/api/webhook/route.ts), and
 * nothing reads one back except the diagnostics page, which shows the last
 * ten that failed. Kept for ever, that table was four fifths of the database
 * and grew by about 3 MB a day: on 2026-11-29 it filled the volume and
 * Postgres was down for eighteen minutes. A month is plenty to look into
 * anything that went wrong.
 *
 * Called from the worker, a few minutes after it starts and every few hours
 * after. Rows go in small batches with a pause between them, so a delete
 * never holds the table for long and never produces a burst of write-ahead
 * log. One run stops after a fixed number of rows: the first runs have months
 * to clear and take a day between them to do it.
 */

const DAY_MS = 24 * 60 * 60_000;

/** How long a delivery is kept when nothing says otherwise. */
export const DEFAULT_RETENTION_DAYS = 30;
/**
 * The shortest time a delivery is ever kept. What is deleted cannot be
 * brought back, so a slip of the hand ("3" for "30") must not empty the table.
 */
export const MIN_RETENTION_DAYS = 7;

/** Ids are looked up this many at a time (one pass over the table each). */
const PAGE_SIZE = 5000;
/** Rows deleted by one statement. */
const BATCH_SIZE = 1000;
/** Rows one run may delete; what is left waits for the next run. */
const MAX_ROWS_PER_RUN = 50_000;
/** The rest between two deletes. */
const PAUSE_MS = 250;

export interface PruneResult {
  /** Rows deleted by this run. */
  deleted: number;
  /** Days a delivery is kept; null when deleting is switched off. */
  days: number | null;
  /** Whether rows past their time are still there, for the next run. */
  more: boolean;
}

/**
 * Days a delivery is kept: `WEBHOOK_EVENT_RETENTION_DAYS`, 30 when unset or
 * unreadable, never less than a week. `0` switches deleting off (null).
 */
export function getWebhookRetentionDays(): number | null {
  const raw = (process.env.WEBHOOK_EVENT_RETENTION_DAYS ?? "").trim();
  if (raw === "") return DEFAULT_RETENTION_DAYS;
  if (!/^\d+$/.test(raw)) return DEFAULT_RETENTION_DAYS;
  const days = Number.parseInt(raw, 10);
  if (days === 0) return null;
  return Math.max(days, MIN_RETENTION_DAYS);
}

const sleep = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/**
 * Delete the deliveries that are past their time, oldest table rows first,
 * up to `maxRows` of them. Throws only what the database throws; the caller
 * decides what a failed run means.
 */
export async function pruneWebhookEvents(
  options: { now?: Date; maxRows?: number; pauseMs?: number } = {}
): Promise<PruneResult> {
  const days = getWebhookRetentionDays();
  if (days === null) return { deleted: 0, days: null, more: false };

  const cutoff = new Date((options.now ?? new Date()).getTime() - days * DAY_MS);
  const maxRows = options.maxRows ?? MAX_ROWS_PER_RUN;
  const pauseMs = options.pauseMs ?? PAUSE_MS;
  const past = { createdAt: { lt: cutoff } };

  let deleted = 0;
  while (deleted < maxRows) {
    const page = await prisma.webhookEvent.findMany({
      where: past,
      select: { id: true },
      take: Math.min(PAGE_SIZE, maxRows - deleted),
    });
    if (page.length === 0) return { deleted, days, more: false };

    let gone = 0;
    for (let start = 0; start < page.length; start += BATCH_SIZE) {
      const ids = page.slice(start, start + BATCH_SIZE).map((row) => row.id);
      // The age is asked for again: whatever the ids are, nothing young goes.
      const result = await prisma.webhookEvent.deleteMany({
        where: { id: { in: ids }, ...past },
      });
      gone += result.count;
      await sleep(pauseMs);
    }
    deleted += gone;
    // Rows that were found and would not go would be found again for ever.
    if (gone === 0) return { deleted, days, more: true };
  }

  const left = await prisma.webhookEvent.findFirst({ where: past, select: { id: true } });
  return { deleted, days, more: left !== null };
}
