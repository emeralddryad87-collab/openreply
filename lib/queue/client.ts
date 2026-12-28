/**
 * BullMQ Queue Client
 *
 * Provides the DM processing queue and Redis connection for BullMQ.
 */

import { Queue } from "bullmq";
import Redis from "ioredis";

let connection: Redis | null = null;

export function getRedisConnection(): Redis {
  if (!connection) {
    connection = new Redis(process.env.REDIS_URL!, {
      maxRetriesPerRequest: null, // Required by BullMQ
    });
  }
  return connection;
}

// ─── DM Queue ───────────────────────────────────────────────────────────────────

export type CommentSource = "WEBHOOK" | "POLLING";

export interface ProcessCommentJob {
  instagramAccountId: string;
  commentId: string;
  commentText: string;
  commenterId: string;
  commenterName?: string;
  mediaId: string;
  // Set when the comment came from an ad: the organic post the ad was made
  // from. Campaigns are bound to that post, so both ids have to be matched.
  originalMediaId?: string;
  requeueAttempt?: number;
  // Which path enqueued this comment. It is not copied to ProcessedComment or
  // used for reconciliation dedup.
  source?: CommentSource;
}

// Delivered when a user taps an opening DM's button — carries the reveal target.
export interface ProcessPostbackJob {
  instagramAccountId: string;
  userId: string;
  payload: string;
  mid?: string;
  fallback?: boolean;
  // Set when nobody tapped anything: DM triage is re-sending a campaign to
  // someone who wrote that the link never came. The link then goes only to a
  // confirmed follower; anyone else gets the follow prompt and its button.
  strictFollow?: boolean;
  // Send words, not buttons: Instagram on a computer does not show a button
  // template, and someone who cannot open their link there is why this is
  // being sent. The follower gets the link as text; anyone else is asked, in
  // text, to follow and to say so.
  plainText?: boolean;
  // The offer this send fulfils (see markOffered). It is opened again for
  // someone who is asked to follow first, so their "I followed" still gets it.
  offer?: string;
  // One more campaign the person was waiting for, sent after the one their
  // tap or their "I followed" answered. It asks nothing of them: someone who
  // turns out not to follow is left waiting, and it starts no further sends.
  chained?: boolean;
}

// Scheduled after the link is delivered, to send the appreciation follow-up.
// Enqueued with a delay (followUpDelayMinutes) so it can fire later, not just
// immediately.
export interface ProcessFollowUpJob {
  instagramAccountId: string;
  userId: string;
  automationId: string;
  commenterName?: string | null;
}

// An inbound DM from a user. Campaigns with `dmTriggerEnabled` whose keywords
// match the text reply to the sender.
export interface ProcessMessageJob {
  instagramAccountId: string;
  messageId: string;
  messageText: string;
  senderId: string;
  // A text reply to one of the account's Stories. Campaign keywords still
  // apply to it; DM triage leaves it alone.
  isStoryReply?: boolean;
  // Set when the DM is a picture, video, voice note or file with no text.
  // Campaigns never see these; they go to DM triage only.
  attachmentKind?: "image" | "video" | "audio" | "file";
  // Where the pictures can be fetched, when the attachment is pictures.
  attachmentUrls?: string[];
}

// A typed DM that DM triage has claimed and will answer after a short wait
// (see getReplyDelaySeconds). Carries only the id of the log row: the message
// itself is already in the database.
export interface ProcessTriageJob {
  instagramAccountId: string;
  logId: string;
  // Set when the owner handed a conversation back to the automatic replies
  // ("繼續 AI 回覆"): the rows of what the person wrote meanwhile, oldest
  // first, to be answered now as one turn. `logId` is the last of them.
  heldBack?: string[];
}

// One public reply under a comment whose message Instagram refused, so that
// the person knows to write in (see processRescueReply). Carries only the id
// of the failed log row.
export interface ProcessRescueJob {
  instagramAccountId: string;
  dmLogId: string;
}

export type DmQueueJob =
  | ProcessCommentJob
  | ProcessRescueJob
  | ProcessPostbackJob
  | ProcessFollowUpJob
  | ProcessMessageJob
  | ProcessTriageJob;

export const POSTBACK_JOB_NAME = "process-postback";
export const FOLLOWUP_JOB_NAME = "process-followup";
export const MESSAGE_JOB_NAME = "process-message";
export const TRIAGE_JOB_NAME = "process-triage";
export const RESCUE_JOB_NAME = "process-rescue-reply";

let dmQueue: Queue<DmQueueJob> | null = null;

export function getDMQueue(): Queue<DmQueueJob> {
  if (!dmQueue) {
    dmQueue = new Queue<DmQueueJob>("dm-processing", {
      connection: getRedisConnection(),
      defaultJobOptions: {
        removeOnComplete: { count: 1000 }, // Keep last 1000 completed jobs
        // Clear failed jobs shortly after they exhaust retries. Job ids are
        // deterministic (comment_<acct>_<id>), so a retained failed job would
        // block the polling reconciler from ever retrying that comment. Clearing
        // them lets a later sweep re-enqueue and try again once a transient
        // failure (e.g. an Instagram rate-limit window) has passed. Failure
        // detail is still preserved in DmLog.
        removeOnFail: { age: 300, count: 2000 },
        // 2 = first send + one retry. Meta often returns a generic error 1
        // after the DM has actually been delivered, so every extra retry sends
        // the same message again. One retry covers genuine transient failures
        // without spamming the recipient.
        attempts: 2,
        backoff: {
          type: "custom",
        },
      },
    });
  }
  return dmQueue;
}
