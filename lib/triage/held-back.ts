import { prisma } from "@/lib/db/client";
import { DRAFT_SEND_WINDOW_SECONDS } from "@/lib/triage/config";

/**
 * What a person wrote while the automatic replies were held back for them.
 *
 * Nothing automatic is sent to someone the owner is answering by hand, who
 * asked for him, or whom he paused from the notice. Their messages are still
 * logged, as SKIPPED_OWNER_ACTIVE. When the owner hands the conversation back
 * ("繼續 AI 回覆"), the ones nobody has answered yet are answered now: that is
 * what he asked for on 2026-12-01, after doing the same by hand for one
 * person two days earlier.
 *
 * "Nobody has answered yet" is read off what is known:
 *   - the owner's last hand-typed reply to this person, when one was seen in
 *     the last day: whatever came before it, he has answered himself;
 *   - the last message of theirs that got a reply from here;
 *   - Instagram's 24-hour window: an older message could not be replied to.
 *
 * A message the model already looked at and left to the owner (ESCALATED) is
 * not taken: looking again would only hand it to him a second time.
 *
 * Taking is a claim. The rows are set back to PENDING in one statement that
 * only matches rows still held back, so two taps cannot both take them.
 */

/** How many of a person's rows one hand-back looks at. */
const HELD_BACK_MAX_ROWS = 30;

// What was said to the person counts as an answer to everything before it.
const SAID = ["REPLIED", "SENT_BY_OWNER"];

export interface HeldBackTarget {
  /** Instagram-side account id, as carried by the webhook. */
  instagramAccountId: string;
  senderId: string;
}

/**
 * Claim the person's unanswered, held-back messages. Returns their log rows'
 * ids, oldest first, now PENDING and waiting for answerHeldBack; empty when
 * there is nothing to answer. Never throws.
 */
export async function claimHeldBack(
  target: HeldBackTarget,
  ownerRepliedAt: number | null
): Promise<string[]> {
  try {
    const account = await prisma.instagramAccount.findUnique({
      where: { instagramId: target.instagramAccountId },
      select: { id: true },
    });
    if (!account) return [];
    const person = { instagramAccountId: account.id, senderId: target.senderId };

    const lastSaid = await prisma.triageLog.findFirst({
      where: { ...person, action: { in: SAID } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const after = new Date(
      Math.max(
        Date.now() - DRAFT_SEND_WINDOW_SECONDS * 1000,
        ownerRepliedAt ?? 0,
        lastSaid?.createdAt?.getTime() ?? 0
      )
    );

    // Newest first, so that a long backlog keeps its newest end.
    const rows = (
      await prisma.triageLog.findMany({
        where: { ...person, createdAt: { gt: after } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: HELD_BACK_MAX_ROWS,
        select: { id: true, action: true },
      })
    ).reverse();

    // Several messages answered as one are logged as MERGED rows in front of
    // the row that carries the turn's outcome. A held-back turn is taken
    // whole; the merged rows of any other turn are left where they are.
    const ids: string[] = [];
    let merged: string[] = [];
    for (const row of rows) {
      if (row.action === "MERGED") {
        merged.push(row.id);
        continue;
      }
      if (row.action === "SKIPPED_OWNER_ACTIVE") ids.push(...merged, row.id);
      merged = [];
    }
    if (ids.length === 0) return [];

    const claimed = await prisma.triageLog.updateMany({
      where: { id: { in: ids }, action: { in: ["SKIPPED_OWNER_ACTIVE", "MERGED"] } },
      data: { category: "pending", action: "PENDING", replyText: null, reason: null },
    });
    // Another tap took them first: that tap's turn is answering them. If only
    // some could be taken, those are still answered (answerHeldBack reads
    // which of the ids are waiting) rather than left waiting for ever.
    return claimed.count > 0 ? ids : [];
  } catch (error) {
    console.error("[Triage] Could not take the held-back messages:", error);
    return [];
  }
}
