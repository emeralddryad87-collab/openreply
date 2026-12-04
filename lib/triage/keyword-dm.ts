import { prisma } from "@/lib/db/client";
import { sendDirectMessage } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { getRedisConnection } from "@/lib/queue/client";
import { getTriageModeFor } from "@/lib/triage/settings";
import {
  handedOffRecently,
  isPaused,
  markBotActivity,
  ownerRepliedRecently,
} from "@/lib/triage/state";

/**
 * A campaign keyword sent as a DM.
 *
 * A reel says "comment PDF and I will send you the link". Some people send
 * "PDF" as a direct message instead, or ask for it ("請問外掛呢？"). The
 * owner's rule (2026-12-04, 「叫他去留言去拿」): the link is not sent in
 * answer. The person is asked to leave that comment under the reel, with the
 * reel's address, and the comment gets the campaign's own reply, follow check
 * included.
 *
 * The campaigns fire on any comment under their post and store no keyword, so
 * nothing in them recognises the DM. The keywords are on file with the landing
 * pages, though, and each page's link identifies the campaign that sends it,
 * and with it the reel to point to. This module makes that connection.
 *
 * Only a message that IS the keyword, or a plain request for it, counts.
 * "PDF 要怎麼轉" and "外掛打不開" are a question and a complaint; they go on to
 * triage, and the complaint reaches the owner.
 */

const normalize = (text: string) =>
  (text ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");

// What people put in front of a keyword when they ask for its link…
const LEAD = [
  "請問", "请问", "不好意思", "你好", "您好", "老師", "老师", "hi", "hello",
  "我要", "我想要", "想要", "要", "求", "領", "领", "領取", "领取", "我要領", "我要领", "想領", "想领",
  "給我", "给我", "可以給我", "可以给我", "能給我", "能给我", "請給我", "请给我",
  "請傳", "请传", "可以傳", "可以传", "再傳一次", "再传一次", "留言", "我留言", "我留言了",
];
// …and after it.
const TAIL = [
  "呢", "嗎", "吗", "連結", "链接", "的連結", "的链接", "連結呢", "链接呢", "的連結呢", "的链接呢",
  "在哪", "在哪裡", "在哪里", "可以嗎", "可以吗", "謝謝", "谢谢", "謝謝你", "谢谢你", "感謝", "感谢",
  "麻煩了", "麻烦了", "please", "pls", "thanks", "thankyou",
];

const alternation = (words: string[]) =>
  [...new Set(words.map(normalize))]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .join("|");

const LEADS = alternation(LEAD);
const TAILS = alternation(TAIL);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MAX_ASK_LENGTH = 24;

// "我留言了 PDF": they did comment, and are saying the link never came. That is
// triage's to answer (a re-send), not a request to go and comment.
const SAYS_COMMENTED =
  /留言了|留了言|已留言|已經留言|已经留言|有留言|留過言|留过言|我留言|我有留|commented/i;

/**
 * The keyword this message is, or asks for; null if it is anything more.
 * Longer keywords are tried first, so "claude code" wins over "code".
 */
export function keywordAsk(text: string, keywords: string[]): string | null {
  const message = normalize(text);
  if (!message || message.length > MAX_ASK_LENGTH) return null;

  const candidates = [...new Set(keywords)]
    .map((keyword) => ({ keyword, norm: normalize(keyword) }))
    .filter((k) => k.norm)
    .sort((a, b) => b.norm.length - a.norm.length);

  for (const { keyword, norm } of candidates) {
    const pattern = new RegExp(`^(?:${LEADS})*${escapeRegExp(norm)}(?:${TAILS})*$`, "u");
    if (pattern.test(message)) return keyword;
  }
  return null;
}

export interface KeywordCampaign {
  automationId: string;
  /** The keyword as it is on file, which is what they are asked to comment. */
  keyword: string;
  /** The account's id in this app's tables (not Instagram's). */
  accountId: string;
  /** The triage mode in effect: a keyword DM is answered only where it sends. */
  mode: "canned" | "full";
}

const ONCE_SECONDS = 24 * 60 * 60;

/**
 * The campaign whose reel this DM asks for the link of, or null.
 *
 * Null whenever the answer should not be automatic: triage is not sending
 * (off or dry run), the message is not a keyword ask, the owner is in this
 * conversation (a keyword said in passing to a person is not a request to a
 * bot), no active campaign sends that keyword's page, or this person was
 * already answered about this campaign today — a second "PDF" means the first
 * answer did not help, and the message goes on to triage like any other.
 * Never throws: a failure here must leave campaigns and triage working as
 * they were.
 */
export async function findKeywordCampaign(input: {
  /** Instagram-side account id, as carried by the webhook. */
  instagramAccountId: string;
  senderId: string;
  messageText: string;
}): Promise<KeywordCampaign | null> {
  try {
    const { instagramAccountId, senderId, messageText } = input;
    const length = normalize(messageText).length;
    if (length === 0 || length > MAX_ASK_LENGTH) return null;
    if (SAYS_COMMENTED.test(messageText)) return null;

    const mode = await getTriageModeFor(instagramAccountId);
    if (mode !== "canned" && mode !== "full") return null;

    const account = await prisma.instagramAccount.findUnique({
      where: { instagramId: instagramAccountId },
      select: { id: true },
    });
    if (!account) return null;

    // The conversation is the owner's: stay out, as triage does.
    const [ownerActive, handedOff, paused] = await Promise.all([
      ownerRepliedRecently(instagramAccountId, senderId),
      handedOffRecently(instagramAccountId, senderId),
      isPaused(instagramAccountId, senderId),
    ]);
    if (ownerActive || handedOff || paused) return null;

    const pages = await prisma.triagePage.findMany({
      where: { instagramAccountId: account.id, keywords: { isEmpty: false } },
      select: { url: true, keywords: true },
    });
    const keyword = keywordAsk(
      messageText,
      pages.flatMap((page) => page.keywords)
    );
    if (!keyword) return null;

    const wanted = normalize(keyword);
    const urls = pages
      .filter((page) => page.url && page.keywords.some((k) => normalize(k) === wanted))
      .map((page) => page.url as string);
    if (urls.length === 0) return null;

    const campaigns = await prisma.automation.findMany({
      where: {
        isActive: true,
        instagramAccountId: account.id,
        trackedLinks: { some: { destinationUrl: { in: urls } } },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (campaigns.length === 0) return null;

    // Several campaigns can share a keyword. The one this person already took
    // part in is the one they mean; failing that, the newest.
    const theirs = await prisma.dmLog.findFirst({
      where: {
        commenterId: senderId,
        automationId: { in: campaigns.map((campaign) => campaign.id) },
      },
      orderBy: { createdAt: "desc" },
      select: { automationId: true },
    });
    const automationId = theirs?.automationId ?? campaigns[0].id;

    const first = await getRedisConnection().set(
      `triage:keyword-dm:${instagramAccountId}:${senderId}:${automationId}`,
      "1",
      "EX",
      ONCE_SECONDS,
      "NX"
    );
    if (first !== "OK") return null;

    return { automationId, keyword, accountId: account.id, mode };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    console.error(`[Triage] Keyword DM lookup failed (${name})`);
    return null;
  }
}

/**
 * The reel's address as it is shared: no query string, no fragment. A link
 * copied from the app carries tracking parameters (igsh=, utm_source=) that
 * the person has no use for.
 */
function plainAddress(url: string | null): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/**
 * What a keyword DM is answered with: comment the keyword under the reel, and
 * the link comes by itself. The reel's address goes on a line of its own.
 * Written in the owner's voice (reply-guide.md): a space for a pause, no "，".
 */
export function commentForIt(keyword: string, postUrl: string | null): string {
  const address = plainAddress(postUrl);
  return address
    ? `麻煩你到這支影片下面留言「${keyword}」 就會自動收到連結了\n${address}`
    : `麻煩你到那支影片下面留言「${keyword}」 就會自動收到連結了`;
}

/** What the owner's log says about a keyword DM. */
export const keywordReason = (keyword: string) =>
  `對方私訊打了留言關鍵字「${keyword}」：已請他到影片下面留言`;

/** Prisma's code for "a row with this unique key already exists". */
const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "P2002";

/**
 * Answer a keyword DM: ask the person to leave the comment under the reel.
 *
 * The answer is recorded as a triage turn (category "keyword"), so the owner's
 * log shows it, the next turn's model sees it, and the message is never
 * answered a second time: triage claims a message by the same unique key, and
 * a run that finds the row already there leaves it alone. A keyword is a
 * request to the bot, like a comment, so it is recorded even for someone
 * triage does not otherwise handle.
 *
 * Returns true when the message is taken care of here (answered, or a send
 * that failed and is on record), false to leave it to triage. Never throws.
 */
export async function askToComment(input: {
  /** Instagram-side account id, as carried by the webhook. */
  instagramAccountId: string;
  senderId: string;
  messageId: string;
  messageText: string;
  campaign: KeywordCampaign;
}): Promise<boolean> {
  const { instagramAccountId, senderId, messageId, messageText, campaign } = input;
  // Once a send has been tried, the message is this module's: triage must not
  // answer it on top, whatever happens to the record of it.
  let tried = false;
  try {
    const automation = await prisma.automation.findFirst({
      where: { id: campaign.automationId, instagramAccountId: campaign.accountId },
      select: { postUrl: true, instagramAccount: { select: { accessToken: true } } },
    });
    const token = automation?.instagramAccount.accessToken;
    if (!automation || !token) return false;

    // Answered already, by an earlier run of this job.
    const answered = await prisma.triageLog.findUnique({
      where: {
        instagramAccountId_messageId: { instagramAccountId: campaign.accountId, messageId },
      },
      select: { id: true },
    });
    if (answered) return true;

    const replyText = commentForIt(campaign.keyword, automation.postUrl);
    const row = {
      instagramAccountId: campaign.accountId,
      senderId,
      messageId,
      messageText: messageText.slice(0, 2000),
      category: "keyword",
      mode: campaign.mode,
      replyText,
      reason: keywordReason(campaign.keyword),
    };
    let failure: string | null = null;
    tried = true;
    try {
      // So the echo of this reply is recognised as ours, not as the owner
      // typing — otherwise it would silence triage for this person for a day.
      await markBotActivity(instagramAccountId, senderId);
      await sendDirectMessage(decryptToken(token), instagramAccountId, senderId, replyText);
    } catch (error) {
      failure = error instanceof Error ? error.message.slice(0, 300) : "送不出去";
    }
    await prisma.triageLog
      .create({
        data: failure ? { ...row, action: "FAILED", reason: failure } : { ...row, action: "REPLIED" },
      })
      .catch((error) => {
        if (!isUniqueViolation(error)) throw error;
      });
    return true;
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    console.error(`[Triage] Keyword DM reply failed (${name})`);
    return tried;
  }
}
