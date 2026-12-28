import { Worker, type Job } from "bullmq";
import {
  getDMQueue,
  getRedisConnection,
  MESSAGE_JOB_NAME,
  POSTBACK_JOB_NAME,
  FOLLOWUP_JOB_NAME,
  RESCUE_JOB_NAME,
  TRIAGE_JOB_NAME,
  type DmQueueJob,
  type ProcessRescueJob,
  type ProcessCommentJob,
  type ProcessMessageJob,
  type ProcessPostbackJob,
  type ProcessFollowUpJob,
  type ProcessTriageJob,
} from "./client";
import { prisma } from "@/lib/db/client";
import {
  MetaApiError,
  RateLimitError,
  TokenExpiredError,
  getUserFollowStatus,
  sendCommentReply,
  sendDirectMessage,
  sendDirectMessageWithLinkButton,
  sendPrivateReply,
  sendPrivateReplyWithButton,
  sendPrivateReplyWithLinkButton,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { matchKeywords } from "@/lib/utils/keyword-matcher";
import {
  answerHeldBack,
  claimTriage,
  resumeTriage,
  runTriage,
  type TriageInput,
} from "@/lib/triage";
import { classifyCanned } from "@/lib/triage/classify";
import {
  CANNED_REPLIES,
  followPromptAsText,
  getReplyDelaySecondsFor,
  RESCUE_MAX_SKIPS,
  rescueReplyFor,
  TEXT_PROMPT_SECONDS,
} from "@/lib/triage/config";
import { sendOwnerAlert } from "@/lib/triage/notify";
import { askToComment, findKeywordCampaign } from "@/lib/triage/keyword-dm";
import {
  addWaiting,
  claimRescue,
  clearTextPrompt,
  countRescueSkip,
  dropWaiting,
  getRedirect,
  getTextPrompt,
  listWaiting,
  markRedirect,
  isRescueStopped,
  isTextLinkLimited,
  markBotActivity,
  markOffered,
  markTextLinkLimited,
  markTextPrompt,
  releaseResend,
  stopRescue,
} from "@/lib/triage/state";
import { reserveDMSlot } from "@/lib/utils/rate-limiter";
import {
  releaseWorkspaceDMReservation,
  reserveWorkspaceDMSend,
} from "@/lib/billing/usage";
import { recordWorkerAlert } from "@/lib/ops/worker-health";
import {
  buildTrackedUrl,
  renderMessageWithTracking,
  renderMessageWithoutLink,
} from "@/lib/tracking/message";

const BACKOFF_DELAYS = [5 * 60 * 1000, 15 * 60 * 1000, 45 * 60 * 1000];

function formatError(error: unknown): string {
  if (error instanceof MetaApiError) {
    return `Meta API Error ${error.code}: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Unknown error";
}

// Meta rejections that a plain-text retry cannot fix: the send was refused for
// the conversation, not for the button template. Retrying as text just burns
// the attempt and — worse — overwrites the real error with a misleading one
// ("invalid for a private reply", because the first attempt already used up the
// comment's single allowed private reply).
const NON_TEMPLATE_REJECTIONS = [
  /outside of allowed window/i,
  /invalid for a private reply/i,
  /requested user cannot be found/i,
];

function isTemplateRejection(error: unknown): boolean {
  if (error instanceof TokenExpiredError || error instanceof RateLimitError) {
    return false;
  }
  const message = error instanceof Error ? error.message : "";
  return !NON_TEMPLATE_REJECTIONS.some((pattern) => pattern.test(message));
}

type WorkerTrackedLink = {
  slug: string;
  label: string | null;
  destinationUrl: string;
};

/**
 * Build the tappable link buttons for a DM. The first link uses the campaign's
 * `linkButtonLabel`; each additional link uses its own stored `label`. Capped at
 * Meta's 3-button limit for a button template.
 */
function buildLinkButtons(
  trackedLinks: WorkerTrackedLink[],
  primaryLabel: string | null
): { title: string; url: string }[] {
  return trackedLinks.slice(0, 3).map((link, index) => ({
    url: buildTrackedUrl(link.slug),
    title: (index === 0 ? primaryLabel : link.label) || link.label || "Open link",
  }));
}

/**
 * Fallback text when Meta rejects the button template: render the primary link
 * inline, then append any extra tracked URLs on their own lines so no link is
 * lost.
 */
function buildInlineLinkFallback(
  message: string,
  commenterName: string | null | undefined,
  trackedLinks: WorkerTrackedLink[],
  bodyText: string
): string {
  const base =
    renderMessageWithTracking({ message, commenterName, trackedLinks }) ||
    bodyText;
  const extraUrls = trackedLinks.slice(1).map((link) => buildTrackedUrl(link.slug));
  return extraUrls.length > 0 ? `${base}\n${extraUrls.join("\n")}` : base;
}

/**
 * Remember that this person was asked, in words, to follow and to say so, so
 * that what they type back is taken as the tap (see answerTextPrompt). Never
 * allowed to fail a send that has already gone out.
 */
async function rememberTextPrompt(
  instagramAccountId: string,
  userId: string,
  automationId: string
): Promise<void> {
  try {
    await markTextPrompt(instagramAccountId, userId, automationId);
    await addWaiting(instagramAccountId, userId, campaignOf(automationId));
  } catch (error) {
    console.error("[DM Worker] Could not remember a follow prompt:", formatError(error));
  }
}

// What a remembered follow prompt starts with when the person was asked,
// under their comment, to write in: anything they write is then the answer.
const ANY_REPLY = "any:";
const campaignOf = (mark: string) =>
  mark.startsWith(ANY_REPLY) ? mark.slice(ANY_REPLY.length) : mark;

// Asked to follow and to say so, people say so in their own words: "Done",
// "有", "好了", a thumbs-up (12-28: two of them were wished a good day and
// sent no link). From someone who was sent the prompt, a short reply that
// asks nothing and denies nothing is that answer; the follow check decides.
const SAYS_SO_MAX = 12;
const ASKS_OR_DENIES =
  /[?？]|嗎|吗|呢|怎|如何|什麼|什么|甚麼|哪|為何|為什麼|为什么|沒|没|不|無法|无法|why|how|what|where|which|can't|cannot/i;
const saysSo = (typed: string) =>
  typed.length > 0 && typed.length <= SAYS_SO_MAX && !ASKS_OR_DENIES.test(typed);

// After the campaign a tap or an "已追蹤" answered, the others the person is
// still waiting for go out too, a few seconds apart and never more than this.
const CHAIN_MAX = 5;
const CHAIN_GAP_MS = 4_000;
const CHAIN_BUCKET_MS = 10 * 60_000;

type RevealAutomation = {
  dmMessage: string;
  linkButtonLabel: string | null;
  trackedLinks: WorkerTrackedLink[];
  instagramAccount: { instagramId: string };
};

// Whether Instagram is refusing links written out in words just now (see
// markTextLinkLimited). A hiccup reading that must not hold up a link.
async function wordsRefused(accountId: string): Promise<boolean> {
  try {
    return await isTextLinkLimited(accountId);
  } catch {
    return false;
  }
}

async function noteWordsRefused(accountId: string): Promise<void> {
  try {
    if (await markTextLinkLimited(accountId)) {
      await sendOwnerAlert(
        "Instagram 剛剛拒絕了一則「網址直接寫在文字裡」的私訊（操作太頻繁）。接下來 12 小時連結改用按鈕卡片傳，粉絲照樣收得到。這段時間不要大量補傳訊息。"
      );
    }
  } catch (error) {
    console.error("[DM Worker] Could not note a refused text link:", formatError(error));
  }
}

/**
 * Deliver a campaign's reveal message as a direct message. Shared by the
 * button-tap (postback) path and the DM keyword-trigger path — both already
 * have an open conversation with the user, so neither uses a private reply.
 */
async function sendRevealDirectMessage(
  accessToken: string,
  automation: RevealAutomation,
  userId: string,
  commenterName: string | null,
  context: string,
  plainText = false
): Promise<void> {
  if (automation.trackedLinks.length === 0) {
    await sendDirectMessage(
      accessToken,
      automation.instagramAccount.instagramId,
      userId,
      renderMessageWithTracking({
        message: automation.dmMessage,
        commenterName,
        trackedLinks: automation.trackedLinks,
      })
    );
    return;
  }

  const bodyText =
    renderMessageWithoutLink({
      message: automation.dmMessage,
      commenterName,
    }) || "Here's your link:";

  // Words only, when asked for: Instagram on a computer does not show a
  // button template, so someone who cannot open their link there is sent it
  // as text, which opens anywhere.
  // Not while Instagram is refusing links written out (2026-12-28: after a
  // burst of them each one was answered "we limit how often you can post",
  // 368, and the card went through all along). Then the card it is.
  const accountId = automation.instagramAccount.instagramId;
  let noWords = await wordsRefused(accountId);
  if (plainText && !noWords) {
    try {
      await sendDirectMessage(
        accessToken,
        accountId,
        userId,
        buildInlineLinkFallback(
          automation.dmMessage,
          commenterName,
          automation.trackedLinks,
          bodyText
        )
      );
      return;
    } catch (error) {
      if (!(error instanceof RateLimitError)) throw error;
      noWords = true;
      await noteWordsRefused(accountId);
    }
  }

  // Try button template first; if Meta rejects it, fall back to inline links.
  const buttons = buildLinkButtons(
    automation.trackedLinks,
    automation.linkButtonLabel
  );

  try {
    await sendDirectMessageWithLinkButton(
      accessToken,
      automation.instagramAccount.instagramId,
      userId,
      bodyText,
      buttons
    );
  } catch (buttonError) {
    // A closed messaging window rejects the text retry too, so don't let it
    // overwrite the original error with a misleading one.
    if (!isTemplateRejection(buttonError)) throw buttonError;
    // Words would be refused as well, and each refusal counts against the account.
    if (noWords) throw buttonError;

    console.log(
      `[DM Worker] Button template rejected in ${context}, falling back to inline link:`,
      formatError(buttonError)
    );
    try {
      await sendDirectMessage(
        accessToken,
        accountId,
        userId,
        buildInlineLinkFallback(
          automation.dmMessage,
          commenterName,
          automation.trackedLinks,
          bodyText
        )
      );
    } catch (textError) {
      if (textError instanceof RateLimitError) await noteWordsRefused(accountId);
      throw buttonError;
    }
  }
}

async function processComment(job: Job<ProcessCommentJob>): Promise<void> {
  const {
    instagramAccountId,
    commentId,
    commentText,
    commenterId,
    commenterName,
    mediaId,
    originalMediaId,
  } = job.data;
  const requeueAttempt = job.data.requeueAttempt ?? 0;

  const automations = await prisma.automation.findMany({
    where: {
      // Match campaigns bound to this specific post, plus any-post campaigns.
      // A comment left on an ad carries the ad's own media id, while the
      // campaign is bound to the post the ad was created from, so both ids
      // have to be considered or the comment is dropped without a trace.
      OR: [
        { postId: mediaId },
        ...(originalMediaId ? [{ postId: originalMediaId }] : []),
        { matchAnyPost: true },
      ],
      isActive: true,
      instagramAccount: {
        instagramId: instagramAccountId,
      },
    },
    include: {
      instagramAccount: true,
      workspace: true,
      trackedLinks: {
        select: {
          slug: true,
          label: true,
          destinationUrl: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  for (const automation of automations) {
    // "Any word" campaigns fire on every comment; otherwise require a keyword hit.
    const matchResult = automation.matchAnyWord
      ? { matched: true, matchedKeyword: null }
      : matchKeywords(
          commentText,
          automation.keywords,
          automation.wholeWordMatch
        );

    if (!matchResult.matched) {
      continue;
    }

    const existingLog = await prisma.dmLog.findUnique({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
    });

    const alreadyDmd = existingLog?.status === "SENT";
    const alreadyPublicReplied = Boolean(existingLog?.publicReplySentAt);
    const needsDm = !alreadyDmd;

    // Skip only when there is genuinely nothing left to do. A comment whose DM
    // already sent but whose public reply never posted (e.g. it hit a rate
    // limit) must still come back so the public reply can be retried.
    if (existingLog?.status === "SKIPPED_PLAN_LIMIT") continue;
    if (alreadyDmd && (alreadyPublicReplied || !automation.publicReplyEnabled)) {
      continue;
    }

    if (!automation.instagramAccount.accessToken) {
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        create: {
          workspaceId: automation.workspaceId,
          automationId: automation.id,
          instagramAccountId: automation.instagramAccountId,
          commenterId,
          commenterName,
          commentText,
          commentId,
          matchedKeyword: matchResult.matchedKeyword,
          status: "FAILED",
          errorMessage: "No Instagram access token available",
        },
        update: {
          status: "FAILED",
          errorMessage: "No Instagram access token available",
        },
      });
      continue;
    }

    let accessToken: string;
    try {
      accessToken = decryptToken(automation.instagramAccount.accessToken);
    } catch {
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        create: {
          workspaceId: automation.workspaceId,
          automationId: automation.id,
          instagramAccountId: automation.instagramAccountId,
          commenterId,
          commenterName,
          commentText,
          commentId,
          matchedKeyword: matchResult.matchedKeyword,
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
        update: {
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
      });
      continue;
    }

    // Ensure a log row exists before the public reply leg (which updates it).
    // Only (re)set PENDING when the DM will actually be attempted, so a prior
    // SENT is never clobbered while we come back just to retry the public reply.
    if (!existingLog) {
      await prisma.dmLog.create({
        data: {
          workspaceId: automation.workspaceId,
          automationId: automation.id,
          instagramAccountId: automation.instagramAccountId,
          commenterId,
          commenterName,
          commentText,
          commentId,
          matchedKeyword: matchResult.matchedKeyword,
          status: "PENDING",
          attempts: job.attemptsMade + 1,
        },
      });
    } else if (needsDm) {
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: {
          status: "PENDING",
          attempts: job.attemptsMade + 1,
          matchedKeyword: matchResult.matchedKeyword,
          errorMessage: null,
        },
      });
    }

    // Public reply leg — decoupled from the DM and posted first so a DM failure
    // (e.g. a non-follower whose messaging is restricted) never suppresses it.
    // Idempotent across retries via publicReplySentAt.
    const replyPool =
      automation.publicReplyMessages.length > 0
        ? automation.publicReplyMessages
        : automation.publicReplyMessage
          ? [automation.publicReplyMessage]
          : [];
    if (
      automation.publicReplyEnabled &&
      replyPool.length > 0 &&
      !existingLog?.publicReplySentAt
    ) {
      try {
        const chosen = replyPool[Math.floor(Math.random() * replyPool.length)];
        const publicReply = renderMessageWithTracking({
          message: chosen,
          commenterName,
          trackedLinks: automation.trackedLinks,
        });
        await sendCommentReply(accessToken, commentId, publicReply);
        await prisma.dmLog.update({
          where: {
            automationId_commentId: { automationId: automation.id, commentId },
          },
          data: { publicReplySentAt: new Date(), publicReplyError: null },
        });
      } catch (error) {
        console.error(
          "[DM Worker] Public comment reply failed:",
          formatError(error)
        );
        await prisma.dmLog
          .update({
            where: {
              automationId_commentId: { automationId: automation.id, commentId },
            },
            data: { publicReplyError: formatError(error) },
          })
          .catch(() => {});
      }
    }

    // DM already sent on an earlier pass; the public reply retry above was all
    // this run needed. Don't re-send the DM.
    if (!needsDm) continue;

    // Meta allows exactly ONE private reply per comment, ever — across every
    // campaign. When several campaigns match the same comment (duplicated
    // campaigns, or an any-post campaign overlapping a post-specific one), only
    // the first can deliver; the rest would fail with "The comment is invalid
    // for a private reply". Skip them explicitly instead of burning an API call
    // and logging a failure the user can do nothing about. The public reply
    // above still goes out per campaign — only the DM leg is deduped.
    const privateReplyUsedBy = await prisma.dmLog.findFirst({
      where: {
        commentId,
        status: "SENT",
        automationId: { not: automation.id },
      },
      select: { automation: { select: { name: true } } },
    });
    if (privateReplyUsedBy) {
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: {
          status: "SKIPPED_DEDUP",
          matchedKeyword: matchResult.matchedKeyword,
          errorMessage: `Another campaign (${privateReplyUsedBy.automation?.name ?? "unknown"}) already sent the one private reply Instagram allows for this comment`,
        },
      });
      continue;
    }

    const usage = await reserveWorkspaceDMSend(automation.workspaceId);
    if (!usage.allowed) {
      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "SKIPPED_PLAN_LIMIT",
          matchedKeyword: matchResult.matchedKeyword,
          errorMessage: `Monthly DM limit reached (${usage.limit})`,
        },
      });
      continue;
    }

    let rateLimit;
    try {
      rateLimit = await reserveDMSlot(instagramAccountId, requeueAttempt);
    } catch (error) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
      });
      throw error;
    }

    if (!rateLimit.allowed) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );

      if (rateLimit.shouldSkip) {
        await prisma.dmLog.update({
          where: {
            automationId_commentId: {
              automationId: automation.id,
              commentId,
            },
          },
          data: {
            status: "SKIPPED_RATE_LIMIT",
            matchedKeyword: matchResult.matchedKeyword,
            errorMessage: "Hourly Instagram DM rate limit reached",
          },
        });
        continue;
      }

      if (rateLimit.shouldRequeue) {
        await prisma.dmLog.update({
          where: {
            automationId_commentId: {
              automationId: automation.id,
              commentId,
            },
          },
          data: {
            status: "PENDING",
            matchedKeyword: matchResult.matchedKeyword,
            errorMessage: "Hourly rate limit hit; retry scheduled",
          },
        });

        await getDMQueue().add(
          "process-comment",
          {
            ...job.data,
            requeueAttempt: requeueAttempt + 1,
          },
          {
            delay: rateLimit.requeueDelayMs,
            jobId: `comment_${instagramAccountId}_${commentId}_retry_${requeueAttempt + 1}`,
          }
        );
        continue;
      }
    }

    // With an opening DM, the private reply is a button message; tapping it
    // fires a postback that delivers the reveal (see processPostback). Without
    // one, we send the reveal text directly as today.
    const useOpeningDm =
      automation.openingDmEnabled &&
      Boolean(automation.openingDmMessage) &&
      Boolean(automation.openingDmButtonLabel);

    // Follow-gating: the link is revealed only after a follow. When an opening
    // DM is enabled it comes FIRST, and its button routes into the follow check
    // (opening DM → follow gate → link). Without an opening DM, we check follow
    // status at comment time: confirmed followers get the link now, everyone
    // else gets the "follow me first" prompt (re-verified on tap).
    let sendFollowPrompt = false;
    if (automation.requireFollow && !useOpeningDm) {
      const alreadyFollows = await getUserFollowStatus(accessToken, commenterId);
      sendFollowPrompt = alreadyFollows !== true;
    }

    try {
      if (useOpeningDm) {
        const openingText = renderMessageWithTracking({
          message: automation.openingDmMessage as string,
          commenterName,
          trackedLinks: [],
        });
        await sendPrivateReplyWithButton(
          accessToken,
          automation.instagramAccount.instagramId,
          commentId,
          openingText,
          automation.openingDmButtonLabel as string,
          automation.requireFollow
            ? `followcheck:${automation.id}`
            : `reveal:${automation.id}`
        );
      } else if (sendFollowPrompt) {
        // As words, never with a button. Instagram refuses a button message to
        // anyone who does not follow the account ("Service temporarily
        // unavailable", code 2 / 1545133), and the refusal still uses up the
        // comment's only private reply: the person finds an empty thread and
        // nothing can be sent after it. Whether someone who never wrote to the
        // account follows it cannot be looked up, so it cannot be tried first.
        await sendPrivateReply(
          accessToken,
          automation.instagramAccount.instagramId,
          commentId,
          renderMessageWithoutLink({
            message: followPromptAsText(automation.followPromptMessage),
            commenterName,
          })
        );
        await rememberTextPrompt(instagramAccountId, commenterId, automation.id);
      } else if (automation.trackedLinks.length > 0) {
        // Try button template first; if Meta rejects it, fall back to inline links.
        const bodyText =
          renderMessageWithoutLink({
            message: automation.dmMessage,
            commenterName,
          }) || "Here's your link:";
        const buttons = buildLinkButtons(
          automation.trackedLinks,
          automation.linkButtonLabel
        );

        try {
          await sendPrivateReplyWithLinkButton(
            accessToken,
            automation.instagramAccount.instagramId,
            commentId,
            bodyText,
            buttons
          );
        } catch (buttonError) {
          // Only a template rejection is worth retrying as text. Anything else
          // (closed window, comment already replied to) fails the same way and
          // would replace the real error with a misleading one.
          if (!isTemplateRejection(buttonError)) throw buttonError;

          console.log(
            "[DM Worker] Button template rejected, falling back to inline link:",
            formatError(buttonError)
          );
          const fallbackMessage = buildInlineLinkFallback(
            automation.dmMessage,
            commenterName,
            automation.trackedLinks,
            bodyText
          );
          try {
            await sendPrivateReply(
              accessToken,
              automation.instagramAccount.instagramId,
              commentId,
              fallbackMessage
            );
          } catch {
            // The first attempt consumed the comment's single private reply, so
            // this one reports "invalid for a private reply" no matter what the
            // underlying problem was. Surface the original rejection instead.
            throw buttonError;
          }
        }
      } else {
        const dmMessage = renderMessageWithTracking({
          message: automation.dmMessage,
          commenterName,
          trackedLinks: automation.trackedLinks,
        });
        await sendPrivateReply(
          accessToken,
          automation.instagramAccount.instagramId,
          commentId,
          dmMessage
        );
      }

      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "SENT",
          dmSentAt: new Date(),
          errorMessage: null,
        },
      });
    } catch (error) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );

      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
      });
      // Asked for, and nothing reached them. Should another message of ours
      // have (they commented under two posts, and Instagram let one through),
      // their answer to that one brings this link too: see processPostback.
      if (sendFollowPrompt && job.attemptsMade + 1 >= (job.opts?.attempts ?? 1)) {
        try {
          await addWaiting(instagramAccountId, commenterId, automation.id);
        } catch (waitingError) {
          console.error("[DM Worker] Could not note a link waited for:", formatError(waitingError));
        }
      }
      throw error;
    }
  }
}

/**
 * Deliver the reveal message after a user taps an opening DM's button.
 * The postback payload is `reveal:<automationId>`; the sender is the user's
 * IGSID (same id as their comment author id), which we DM directly.
 */
async function processPostback(job: Job<ProcessPostbackJob>): Promise<void> {
  const { instagramAccountId, userId, payload, fallback, strictFollow, plainText, offer, chained } =
    job.data;

  const isFollowCheck = payload.startsWith("followcheck:");
  if (!isFollowCheck && !payload.startsWith("reveal:")) return;
  let automationId = payload.slice(
    isFollowCheck ? "followcheck:".length : "reveal:".length
  );

  // The campaigns this person asked for and holds no link to, the one asked
  // for last first. `marked` is the one whose prompt they were last sent.
  let marked: string | null = null;
  let waiting: string[] = [];
  if (!fallback) {
    try {
      const mark = await getTextPrompt(instagramAccountId, userId);
      marked = mark ? campaignOf(mark) : null;
      waiting = [
        ...new Set([
          ...(marked ? [marked] : []),
          ...(await listWaiting(instagramAccountId, userId)),
        ]),
      ];
    } catch (error) {
      console.error("[DM Worker] Could not read what is waited for:", formatError(error));
    }
  }

  // Sent ahead by an earlier send, and delivered since: nothing left to do.
  if (chained && !waiting.includes(automationId)) return;

  // A real tap, on a button of an older campaign, by someone asked in words
  // to follow for a newer one. The newer prompt has no button under it, so
  // the old one above is what they find to press (12-28: people who asked for
  // one tutorial were sent another). The tap answers what they are waiting
  // for; the campaign of the button is sent only when they wait for nothing.
  const tapped = isFollowCheck && !fallback && !strictFollow && !plainText && !offer && !chained;
  if (tapped && !waiting.includes(automationId)) {
    try {
      let instead: string | null = null;
      if (waiting.length > 0) {
        const live = await prisma.automation.findMany({
          where: {
            id: { in: waiting },
            isActive: true,
            instagramAccount: { instagramId: instagramAccountId },
          },
          select: { id: true },
        });
        instead = waiting.find((id) => live.some((row) => row.id === id)) ?? null;
        if (instead) await markRedirect(instagramAccountId, userId, automationId, instead);
      } else {
        // The same button again, a moment later: the same answer again.
        instead = await getRedirect(instagramAccountId, userId, automationId);
      }
      if (instead) automationId = instead;
    } catch (error) {
      console.error("[DM Worker] Could not tell which campaign a tap means:", formatError(error));
    }
  }

  const automation = await prisma.automation.findFirst({
    where: { id: automationId, isActive: true },
    include: {
      instagramAccount: true,
      workspace: true,
      trackedLinks: {
        select: { slug: true, label: true, destinationUrl: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (
    !automation ||
    automation.instagramAccount.instagramId !== instagramAccountId ||
    !automation.instagramAccount.accessToken
  ) {
    return;
  }

  // Duplicate sends are enabled: every button tap re-sends the reveal
  // instead of only firing once per person.
  const dedupeId = `reveal:${userId}`;

  if (fallback) {
    const existingReveal = await prisma.dmLog.findUnique({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId: dedupeId,
        },
      },
    });
    if (existingReveal?.status === "SENT") return;
  }

  // Personalize {username} from the opening DM log for this user, if present.
  const openingLog = await prisma.dmLog.findFirst({
    where: { automationId: automation.id, commenterId: userId },
    select: { commenterName: true },
  });
  const commenterName = openingLog?.commenterName ?? null;

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
  } catch {
    return;
  }

  // Follow-gate: before revealing the link, verify the user follows. On a
  // `followcheck:` tap a non-follower gets the prompt again (no quota spent);
  // on a read fallback a non-follower is silently skipped — the gate must not
  // be bypassable by just reading the DM and waiting. Following, or
  // unverifiable (null), falls through and delivers the link — fail-open so a
  // real follower is never trapped.
  //
  // `strictFollow` is the exception: DM triage is re-sending the campaign to
  // someone who wrote that the link never came. Nobody tapped "I'm following"
  // there, so an unverifiable status is not good enough — they get the prompt
  // and its button, and the tap decides as usual.
  if ((isFollowCheck || fallback) && automation.requireFollow) {
    const follows = await getUserFollowStatus(accessToken, userId);
    if (follows === false || (strictFollow && follows !== true)) {
      // Neither was asked for by a tap just now: they stay as they are.
      if (fallback || chained) return;
      // Asked in words, with nothing to tap: Instagram refuses a button to
      // someone who does not follow (see processComment). The person types
      // that they followed, and the link is sent then. For that to work, what
      // triage counted as its one re-send is given back, and the offer this
      // was fulfilling is opened again.
      try {
        await sendDirectMessage(
          accessToken,
          automation.instagramAccount.instagramId,
          userId,
          CANNED_REPLIES.follow_first
        );
      } catch (error) {
        console.log("[DM Worker] Failed to send the follow request:", formatError(error));
      }
      // Taking an offer is triage's to follow up; everything else is answered
      // the way a tap is.
      if (!offer) await rememberTextPrompt(instagramAccountId, userId, automation.id);
      try {
        await releaseResend(instagramAccountId, userId, automation.id);
        if (offer) await markOffered(instagramAccountId, userId, offer);
      } catch (error) {
        console.error("[Triage] Could not reopen a re-send:", error);
      }
      return;
    }
  }

  const usage = await reserveWorkspaceDMSend(automation.workspaceId);
  if (!usage.allowed) {
    await prisma.dmLog.upsert({
      where: {
        automationId_commentId: { automationId: automation.id, commentId: dedupeId },
      },
      create: {
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        instagramAccountId: automation.instagramAccountId,
        commenterId: userId,
        commenterName,
        commentText: "(button tap)",
        commentId: dedupeId,
        status: "SKIPPED_PLAN_LIMIT",
        errorMessage: `Monthly DM limit reached (${usage.limit})`,
      },
      update: { status: "SKIPPED_PLAN_LIMIT" },
    });
    return;
  }

  try {
    await sendRevealDirectMessage(
      accessToken,
      automation,
      userId,
      commenterName,
      "postback",
      plainText === true
    );
    try {
      // Only the prompt this link answers: one for another campaign stands.
      if (!marked || marked === automation.id) {
        await clearTextPrompt(instagramAccountId, userId);
      }
      await dropWaiting(instagramAccountId, userId, automation.id);
    } catch (error) {
      console.error("[DM Worker] Could not forget a follow prompt:", formatError(error));
    }
    // Optional appreciation follow-up: once the link has been delivered, send a
    // short thank-you. It is scheduled as its own delayed job so it can go out
    // some minutes later (followUpDelayMinutes) rather than immediately. The
    // deterministic job id dedupes repeat button taps to one follow-up per user.
    // One follow-up for the lot, from the campaign that was answered.
    if (!chained && automation.followUpEnabled && automation.followUpMessage?.trim()) {
      const delayMs =
        Math.max(0, automation.followUpDelayMinutes ?? 0) * 60_000;
      await getDMQueue().add(
        FOLLOWUP_JOB_NAME,
        {
          instagramAccountId: automation.instagramAccount.instagramId,
          userId,
          automationId: automation.id,
          commenterName,
        },
        {
          delay: delayMs,
          jobId: `followup_${automation.id}_${userId}`,
        }
      );
    }
    await prisma.dmLog.upsert({
      where: {
        automationId_commentId: { automationId: automation.id, commentId: dedupeId },
      },
      create: {
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        instagramAccountId: automation.instagramAccountId,
        commenterId: userId,
        commenterName,
        commentText: "(button tap)",
        commentId: dedupeId,
        status: "SENT",
        dmSentAt: new Date(),
      },
      update: { status: "SENT", dmSentAt: new Date(), errorMessage: null },
    });

    // The rest of what they are waiting for. Each is its own send, with its
    // own follow check where nobody claimed to follow, and none of them may
    // fail the one that has just gone out.
    if (!fallback && !chained) {
      try {
        const rest = waiting.filter((id) => id !== automation.id).slice(0, CHAIN_MAX);
        const bucket = Math.floor(Date.now() / CHAIN_BUCKET_MS);
        for (const [index, id] of rest.entries()) {
          await getDMQueue().add(
            POSTBACK_JOB_NAME,
            {
              instagramAccountId,
              userId,
              payload: `followcheck:${id}`,
              plainText: true,
              chained: true,
              ...(!isFollowCheck || strictFollow ? { strictFollow: true } : {}),
            },
            {
              delay: (index + 1) * CHAIN_GAP_MS,
              jobId: `chain_${userId}_${id}_${bucket}`,
            }
          );
        }
      } catch (error) {
        console.error("[DM Worker] Could not queue the other links waited for:", formatError(error));
      }
    }
  } catch (error) {
    await releaseWorkspaceDMReservation(automation.workspaceId, usage.periodStart);

    // The read fallback is speculative: it only runs when the user read the
    // opening DM and never tapped the button, which means they never messaged
    // us, which means the 24-hour window is closed and Meta rejects the send
    // ("outside of allowed window"). That is the expected outcome here, not a
    // failure the user can act on — so don't log it as FAILED and don't retry
    // it against a window that cannot reopen on its own. It still delivers in
    // the case that does work: the user replied by typing instead of tapping.
    if (fallback) {
      console.log(
        "[DM Worker] Read fallback not delivered (messaging window closed):",
        formatError(error)
      );
      return;
    }

    await prisma.dmLog.upsert({
      where: {
        automationId_commentId: { automationId: automation.id, commentId: dedupeId },
      },
      create: {
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        instagramAccountId: automation.instagramAccountId,
        commenterId: userId,
        commenterName,
        commentText: "(button tap)",
        commentId: dedupeId,
        status: "FAILED",
        errorMessage: formatError(error),
      },
      update: { status: "FAILED", errorMessage: formatError(error) },
    });
    throw error;
  }
}

/**
 * Send the scheduled appreciation follow-up. Runs after its delay elapses.
 * Best-effort: if the message can't be delivered (e.g. the 24-hour messaging
 * window closed because the delay was long), it is logged, not retried forever.
 */
async function processFollowUp(job: Job<ProcessFollowUpJob>): Promise<void> {
  const { instagramAccountId, userId, automationId, commenterName } = job.data;

  const automation = await prisma.automation.findFirst({
    where: { id: automationId, isActive: true },
    include: { instagramAccount: true },
  });

  if (
    !automation ||
    !automation.followUpEnabled ||
    !automation.followUpMessage?.trim() ||
    automation.instagramAccount.instagramId !== instagramAccountId ||
    !automation.instagramAccount.accessToken
  ) {
    return;
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
  } catch {
    return;
  }

  try {
    await sendDirectMessage(
      accessToken,
      automation.instagramAccount.instagramId,
      userId,
      renderMessageWithoutLink({
        message: automation.followUpMessage,
        commenterName: commenterName ?? null,
      })
    );
  } catch (error) {
    console.log(
      "[DM Worker] Failed to send follow-up message:",
      formatError(error)
    );
  }
}

/**
 * "已追蹤", typed by someone waiting for their link: what a tap on the follow
 * prompt's button was. They are waiting when the prompt reached them as words
 * (there is no button to tap), or when their comment's message never arrived
 * at all. The campaign's keyword, typed again, means the same, and so does a
 * bare "ok" to the prompt. Anything else they write is for triage, except
 * from someone a rescue reply asked to write in: their next message, in any
 * words, is the request.
 *
 * Quiet, like a tap: the owner is not told of each one.
 */
async function answerTextPrompt(input: {
  instagramAccountId: string;
  senderId: string;
  messageId: string;
  messageText: string;
}): Promise<boolean> {
  const { instagramAccountId, senderId, messageId, messageText } = input;
  try {
    const kind = classifyCanned(messageText);
    const typed = messageText.trim().toLowerCase();
    const mark = await getTextPrompt(instagramAccountId, senderId);
    // Asked, under their comment, to write in: anything they write answers it.
    const anyReply = mark?.startsWith(ANY_REPLY) ?? false;
    // Otherwise nothing this long is one of those answers.
    if (!anyReply && kind !== "followed" && kind !== "ack" && typed.length > 20) return false;

    let automationId = mark ? campaignOf(mark) : null;
    const prompted = automationId !== null;
    if (!automationId && kind === "followed") {
      // The prompt they were sent last is answered already; an older one is not.
      automationId = (await listWaiting(instagramAccountId, senderId))[0] ?? null;
    }
    if (!automationId) {
      if (kind === "ack") return false;
      const last = await prisma.dmLog.findFirst({
        where: {
          instagramAccount: { instagramId: instagramAccountId },
          commenterId: senderId,
          createdAt: { gte: new Date(Date.now() - TEXT_PROMPT_SECONDS * 1000) },
        },
        orderBy: { updatedAt: "desc" },
        select: { status: true, automationId: true },
      });
      if (last?.status !== "FAILED") return false;
      automationId = last.automationId;
    }

    const automation = await prisma.automation.findFirst({
      where: { id: automationId, isActive: true },
      select: { id: true, keywords: true },
    });
    if (!automation) return false;
    const answers =
      anyReply ||
      kind === "followed" ||
      (prompted && (kind === "ack" || saysSo(typed))) ||
      automation.keywords.some((keyword) => keyword.trim().toLowerCase() === typed);
    if (!answers) return false;

    await getDMQueue().add(
      POSTBACK_JOB_NAME,
      {
        instagramAccountId,
        userId: senderId,
        payload: `followcheck:${automation.id}`,
        // Words again: a button would be refused if they do not follow after all.
        plainText: true,
        // Only "I followed" claims to follow; the other two do not.
        ...(kind === "followed" ? {} : { strictFollow: true }),
      },
      { jobId: `typed_${messageId.replace(/[^A-Za-z0-9_-]/g, "")}` }
    );
    // Only the first message is taken that way: a second one sent right after
    // it must not send the same thing twice.
    if (anyReply) await rememberTextPrompt(instagramAccountId, senderId, automation.id);
    return true;
  } catch (error) {
    console.error("[DM Worker] Could not answer a typed follow:", formatError(error));
    return false;
  }
}

/**
 * Reply to an inbound DM whose text matches the keywords of a campaign that
 * has its own "also reply to DMs" toggle on.
 *
 * The user has messaged us, so the conversation is already open: this path
 * skips the opening DM (which exists to work around private-reply limits from
 * comments) and delivers the reveal directly, honouring the follow gate.
 * Dedup is per inbound message id, so each message triggers at most one reply.
 *
 * A campaign keyword typed as a DM to any other campaign ("PDF", "請問外掛呢？")
 * is answered with a line asking for the comment under the reel (the owner's
 * rule, 2026-12-04; see keyword-dm.ts). Everything else goes to triage.
 */
async function processMessage(job: Job<ProcessMessageJob>): Promise<void> {
  const { instagramAccountId, messageId, messageText, senderId } = job.data;

  // A picture or file with no text: nothing for a keyword campaign to match
  // (an "any word" campaign must not fire on it either), so it goes to triage.
  // It waits like a typed message does: a screenshot usually comes with a
  // line of text just before or after it, and the two are one question.
  if (job.data.attachmentKind) {
    await scheduleTriage({
      instagramAccountId,
      messageId,
      messageText: "",
      senderId,
      attachmentKind: job.data.attachmentKind,
      attachmentUrls: job.data.attachmentUrls,
    });
    return;
  }

  const automations = await prisma.automation.findMany({
    where: {
      isActive: true,
      instagramAccount: { instagramId: instagramAccountId },
      dmTriggerEnabled: true,
    },
    include: {
      instagramAccount: true,
      workspace: true,
      trackedLinks: {
        select: { slug: true, label: true, destinationUrl: true },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const dedupeId = `dm:${messageId}`;
  // Whether any campaign claimed this message. Unclaimed messages go to triage.
  let claimed = false;

  for (const automation of automations) {
    // Here because its own "also reply to DMs" toggle is on: it matches the
    // way it always has. Checked again, not only in the query: a campaign
    // that fires on any comment must never answer every DM.
    const matchResult = !automation.dmTriggerEnabled
      ? { matched: false, matchedKeyword: null }
      : automation.matchAnyWord
        ? { matched: true, matchedKeyword: null }
        : matchKeywords(messageText, automation.keywords, automation.wholeWordMatch);

    if (!matchResult.matched) continue;
    claimed = true;

    const existingLog = await prisma.dmLog.findUnique({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId: dedupeId,
        },
      },
    });

    // Already replied to this message (or deliberately skipped it) — a retry
    // of the job must not send a second DM.
    if (
      existingLog?.status === "SENT" ||
      existingLog?.status === "SKIPPED_PLAN_LIMIT"
    ) {
      continue;
    }

    const logBase = {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      instagramAccountId: automation.instagramAccountId,
      commenterId: senderId,
      commentText: messageText,
      commentId: dedupeId,
      matchedKeyword: matchResult.matchedKeyword,
    };

    if (!automation.instagramAccount.accessToken) {
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId: dedupeId,
          },
        },
        create: {
          ...logBase,
          status: "FAILED",
          errorMessage: "No Instagram access token available",
        },
        update: {
          status: "FAILED",
          errorMessage: "No Instagram access token available",
        },
      });
      continue;
    }

    let accessToken: string;
    try {
      accessToken = decryptToken(automation.instagramAccount.accessToken);
    } catch {
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId: dedupeId,
          },
        },
        create: {
          ...logBase,
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
        update: {
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
      });
      continue;
    }

    // Reuse a name captured on an earlier interaction so {username} still
    // renders — the messages webhook carries only the sender's IGSID.
    const priorLog = await prisma.dmLog.findFirst({
      where: { automationId: automation.id, commenterId: senderId },
      select: { commenterName: true },
    });
    const commenterName = priorLog?.commenterName ?? null;

    // Follow gate: anyone not confirmed as a follower gets the prompt instead of
    // the link, with the same `followcheck:` button that re-verifies on tap.
    // `null` (unverifiable) prompts too — this is first contact, exactly like a
    // comment, so it follows processComment's fail-closed rule rather than the
    // postback path's fail-open one. Fail-open is only safe after a tap, where
    // the user has already claimed to follow; here it would hand the link to
    // anyone whose status the API happens not to resolve.
    let sendFollowPrompt = false;
    if (automation.requireFollow) {
      const follows = await getUserFollowStatus(accessToken, senderId);
      sendFollowPrompt = follows !== true;
    }

    const usage = await reserveWorkspaceDMSend(automation.workspaceId);
    if (!usage.allowed) {
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId: dedupeId,
          },
        },
        create: {
          ...logBase,
          status: "SKIPPED_PLAN_LIMIT",
          errorMessage: `Monthly DM limit reached (${usage.limit})`,
        },
        update: {
          status: "SKIPPED_PLAN_LIMIT",
          errorMessage: `Monthly DM limit reached (${usage.limit})`,
        },
      });
      continue;
    }

    // About to send: the echo of this reply is ours, not the owner's.
    await markBotActive(instagramAccountId, senderId);

    try {
      if (sendFollowPrompt) {
        // As words: a button is refused to someone who does not follow.
        await sendDirectMessage(
          accessToken,
          automation.instagramAccount.instagramId,
          senderId,
          renderMessageWithoutLink({
            message: followPromptAsText(automation.followPromptMessage),
            commenterName,
          })
        );
        await rememberTextPrompt(instagramAccountId, senderId, automation.id);
      } else {
        await sendRevealDirectMessage(
          accessToken,
          automation,
          senderId,
          commenterName,
          "message trigger"
        );

        // The link has been delivered, so the appreciation follow-up applies
        // here exactly as it does after a button tap. Not scheduled behind the
        // follow prompt — no link went out yet in that branch.
        if (automation.followUpEnabled && automation.followUpMessage?.trim()) {
          await getDMQueue().add(
            FOLLOWUP_JOB_NAME,
            {
              instagramAccountId: automation.instagramAccount.instagramId,
              userId: senderId,
              automationId: automation.id,
              commenterName,
            },
            {
              delay: Math.max(0, automation.followUpDelayMinutes ?? 0) * 60_000,
              jobId: `followup_${automation.id}_${senderId}`,
            }
          );
        }
      }

      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId: dedupeId,
          },
        },
        create: {
          ...logBase,
          commenterName,
          status: "SENT",
          dmSentAt: new Date(),
        },
        update: {
          status: "SENT",
          dmSentAt: new Date(),
          errorMessage: null,
        },
      });
    } catch (error) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId: dedupeId,
          },
        },
        create: {
          ...logBase,
          commenterName,
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
        update: {
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
      });
      throw error;
    }
  }

  if (claimed) return;

  // "已追蹤" from someone who was asked to type it, and is waiting for a link.
  if (
    !job.data.isStoryReply &&
    (await answerTextPrompt({ instagramAccountId, senderId, messageId, messageText }))
  ) {
    return;
  }

  // A campaign keyword typed as a DM instead of a comment: the person is asked
  // to leave the comment under the reel. Null unless DM triage is sending and
  // the message is such a request; once a day per person and campaign.
  const keywordCampaign = await findKeywordCampaign({
    instagramAccountId,
    senderId,
    messageText,
  });
  if (
    keywordCampaign &&
    (await askToComment({
      instagramAccountId,
      senderId,
      messageId,
      messageText,
      campaign: keywordCampaign,
    }))
  ) {
    return;
  }

  // Nothing claimed it: let triage decide (a no-op unless it is switched on
  // for this account). It never throws and never retries.
  await scheduleTriage({
    instagramAccountId,
    messageId,
    messageText,
    senderId,
    isStoryReply: job.data.isStoryReply,
  });
}

/**
 * Hand a typed DM to triage, to be answered after a short wait.
 *
 * The message is claimed now and acted on by a delayed job. The wait is what
 * the owner asked for — a reply that lands the instant someone hits send
 * reads like a machine — and it is also what lets two messages sent in a row
 * be answered as one (see resumeTriage). A picture or a file waits longer:
 * the words about it are still being typed. With the wait set to zero the
 * message is handled on the spot, as it always was.
 */
async function scheduleTriage(input: TriageInput): Promise<void> {
  const delaySeconds = getReplyDelaySecondsFor(Boolean(input.attachmentKind));
  if (delaySeconds <= 0) {
    await runTriage(input);
    return;
  }

  const claim = await claimTriage(input);
  if (!claim) return;
  try {
    await getDMQueue().add(
      TRIAGE_JOB_NAME,
      { instagramAccountId: input.instagramAccountId, logId: claim.logId },
      // One attempt: triage never retries, so that it can never answer twice.
      { delay: delaySeconds * 1000, jobId: `triage_${claim.logId}`, attempts: 1 }
    );
  } catch (error) {
    // The wait could not be scheduled. Answering at once beats not answering.
    console.error("[Triage] Could not schedule a reply, handling it now:", formatError(error));
    await resumeTriage(claim.logId);
  }
}

/**
 * The wait is over: act on a message claimed by scheduleTriage. Or the owner
 * handed a conversation back: answer what the person wrote meanwhile.
 */
async function processTriage(job: Job<ProcessTriageJob>): Promise<void> {
  if (job.data.heldBack && job.data.heldBack.length > 0) {
    await answerHeldBack(job.data.heldBack);
    return;
  }
  await resumeTriage(job.data.logId);
}

// What Meta says when the comment is no longer there to be answered.
const COMMENT_GONE = /does not exist|cannot be found|unsupported (post|get) request/i;

/**
 * One public reply under a comment whose message Instagram refused (the
 * button refusals of 2026-12-26/27). The person was told in public that it
 * had been sent and found an empty thread; the comment's only private reply
 * is used up, so a reply under the comment is the one way left to reach them.
 * It asks them to write in, and what they write is answered like a tap.
 *
 * Careful by design: a few an hour (the delays are set when they are queued),
 * each row once, and nothing to anyone who has their link or is already being
 * asked in a message. The first refusal by Instagram calls off all the rest
 * and tells the owner; so do three that could not be posted for any reason.
 */
async function processRescueReply(job: Job<ProcessRescueJob>): Promise<void> {
  const { instagramAccountId, dmLogId } = job.data;
  if (!dmLogId || (await isRescueStopped(instagramAccountId))) return;

  const log = await prisma.dmLog.findUnique({
    where: { id: dmLogId },
    select: {
      status: true,
      commentId: true,
      commenterId: true,
      automationId: true,
      createdAt: true,
      workspaceId: true,
      automation: {
        select: {
          isActive: true,
          instagramAccount: { select: { instagramId: true, accessToken: true } },
        },
      },
    },
  });
  if (!log || log.status !== "FAILED" || log.commentId.includes(":")) return;
  const account = log.automation.instagramAccount;
  if (!log.automation.isActive || account.instagramId !== instagramAccountId) return;
  if (!account.accessToken) return;

  // They have their link by now, or a message is already asking them.
  const delivered = await prisma.dmLog.findFirst({
    where: {
      commenterId: log.commenterId,
      automationId: log.automationId,
      status: "SENT",
      dmSentAt: { gte: log.createdAt },
    },
    select: { id: true },
  });
  if (delivered) return;
  if (await getTextPrompt(instagramAccountId, log.commenterId)) return;

  let accessToken: string;
  try {
    accessToken = decryptToken(account.accessToken);
  } catch {
    return;
  }

  // Claimed before it is posted: an unclear failure must never post it twice.
  if (!(await claimRescue(dmLogId))) return;

  try {
    await sendCommentReply(accessToken, log.commentId, rescueReplyFor(dmLogId));
  } catch (error) {
    const message = formatError(error);
    // Meta's own errors carry their code; anything else is the connection.
    const refused = /\[code=/.test(message) && !COMMENT_GONE.test(message);
    const skips = await countRescueSkip(instagramAccountId);
    console.error("[DM Worker] Rescue reply not posted:", message);
    if (refused || skips >= RESCUE_MAX_SKIPS) {
      await stopRescue(instagramAccountId);
      await sendOwnerAlert(
        `補回覆留言的工作已經全部停止：${refused ? "Instagram 拒絕了一則" : `有 ${skips} 則發不出去`}。還沒補到的人不會再收到回覆。`
      );
    }
    return;
  }

  // They were asked to write in, in any words: whatever comes next is the tap.
  await rememberTextPrompt(instagramAccountId, log.commenterId, ANY_REPLY + log.automationId);
  try {
    await prisma.operationalEvent.create({
      data: {
        workspaceId: log.workspaceId,
        source: "WORKER",
        level: "INFO",
        message: "Rescue reply posted under a comment whose message was refused",
        payload: { dmLogId },
      },
    });
  } catch (error) {
    console.error("[DM Worker] Could not record a rescue reply:", formatError(error));
  }
}

/** The Instagram user a comment, button-tap or follow-up job is about. */
function jobUserId(job: Job<DmQueueJob>): string | null {
  const data = job.data as Partial<ProcessCommentJob & ProcessPostbackJob>;
  return data.commenterId ?? data.userId ?? null;
}

/**
 * Mark the conversation as bot-active so the echo of what the worker sends is
 * not mistaken for the owner replying by hand (see lib/triage/state.ts).
 * Never allowed to fail a job.
 *
 * Done whether or not triage is on: the mark is one short-lived key, and
 * making it depend on the switch left a gap right after switching on, when
 * the web app already read echoes but this process still believed it was off.
 */
async function markBotActive(
  instagramAccountId: string,
  userId: string
): Promise<void> {
  try {
    await markBotActivity(instagramAccountId, userId);
  } catch (error) {
    console.error("[Triage] Could not mark bot activity:", error);
  }
}

async function processJob(job: Job<DmQueueJob>): Promise<void> {
  // Comment, button-tap and follow-up jobs exist to send something, so the
  // whole job counts as bot activity. An inbound-message job often sends
  // nothing (triage hands it to the owner, or stays quiet), so it marks only
  // at the point it sends — otherwise the owner answering that very message
  // would be read as the bot's own reply and triage would not step back.
  const decidesForItself =
    job.name === MESSAGE_JOB_NAME || job.name === TRIAGE_JOB_NAME;
  const userId = decidesForItself ? null : jobUserId(job);
  if (userId) await markBotActive(job.data.instagramAccountId, userId);
  try {
    return await dispatchJob(job);
  } finally {
    if (userId) await markBotActive(job.data.instagramAccountId, userId);
  }
}

async function dispatchJob(job: Job<DmQueueJob>): Promise<void> {
  if (job.name === POSTBACK_JOB_NAME) {
    return processPostback(job as Job<ProcessPostbackJob>);
  }
  if (job.name === FOLLOWUP_JOB_NAME) {
    return processFollowUp(job as Job<ProcessFollowUpJob>);
  }
  if (job.name === MESSAGE_JOB_NAME) {
    return processMessage(job as Job<ProcessMessageJob>);
  }
  if (job.name === TRIAGE_JOB_NAME) {
    return processTriage(job as Job<ProcessTriageJob>);
  }
  if (job.name === RESCUE_JOB_NAME) {
    return processRescueReply(job as Job<ProcessRescueJob>);
  }
  return processComment(job as Job<ProcessCommentJob>);
}

async function recordWorkerFailure(
  job: Job<DmQueueJob> | undefined,
  error: Error
) {
  try {
    const instagramAccountId = job?.data.instagramAccountId;
    const commentId =
      job && "commentId" in job.data ? job.data.commentId : null;
    const account = instagramAccountId
      ? await prisma.instagramAccount.findUnique({
          where: { instagramId: instagramAccountId },
          select: { workspaceId: true },
        })
      : null;

    await prisma.operationalEvent.create({
      data: {
        workspaceId: account?.workspaceId ?? null,
        source: "WORKER",
        level: "ERROR",
        message: `DM worker job ${job?.id ?? "unknown"} failed: ${error.message}`,
        payload: {
          jobId: job?.id ?? null,
          attemptsMade: job?.attemptsMade ?? null,
          instagramAccountId: instagramAccountId ?? null,
          commentId,
        },
      },
    });

    await recordWorkerAlert({
      level: "error",
      message: error.message,
      jobId: job?.id,
      instagramAccountId,
      commentId: commentId ?? undefined,
    });
  } catch (recordError) {
    console.error(
      "[DM Worker] Failed to record worker failure:",
      formatError(recordError)
    );
  }
}

export function createDMWorker(): Worker<DmQueueJob> {
  const worker = new Worker<DmQueueJob>(
    "dm-processing",
    processJob,
    {
      connection: getRedisConnection(),
      concurrency: 5,
      settings: {
        backoffStrategy: (attemptsMade: number) =>
          BACKOFF_DELAYS[Math.min(attemptsMade - 1, BACKOFF_DELAYS.length - 1)],
      },
    }
  );

  worker.on("completed", (job) => {
    console.log(`[DM Worker] Job ${job.id} completed`);
  });

  worker.on("failed", (job, err) => {
    console.error(
      `[DM Worker] Job ${job?.id} failed (attempt ${job?.attemptsMade}):`,
      err.message
    );
    void recordWorkerFailure(job, err);
  });

  worker.on("error", (err) => {
    console.error("[DM Worker] Worker error:", err.message);
    void prisma.operationalEvent
      .create({
        data: {
          source: "WORKER",
          level: "ERROR",
          message: `DM worker process error: ${err.message}`,
          payload: { name: err.name },
        },
      })
      .catch((recordError) => {
        console.error(
          "[DM Worker] Failed to record worker process error:",
          formatError(recordError)
        );
      });
  });

  return worker;
}

