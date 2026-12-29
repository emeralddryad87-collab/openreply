import { prisma } from "@/lib/db/client";
import {
  getUserFollowStatus,
  getUserName,
  sendDirectMessage,
  sendDirectMessageWithLinkButton,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { POSTBACK_JOB_NAME, getDMQueue } from "@/lib/queue/client";
import { answerFromPages, isAiConfigured, type Turn } from "@/lib/triage/ai";
import { readAnswer } from "@/lib/triage/answer";
import { fetchImages, type FetchedImage } from "@/lib/triage/attachments";
import {
  answersNo,
  answersYes,
  asksForHuman,
  asksIfAutomated,
  classifyCanned,
  looksLikeAutoReply,
  saysThanks,
} from "@/lib/triage/classify";
import {
  PLAIN_READ,
  asksAboutCourse,
  loadCourseScript,
  planCourseReply,
  readCourseTurn,
  type CourseRead,
  type CourseScript,
  type CourseStepKind,
} from "@/lib/triage/course";
import { dropPendingDrafts } from "@/lib/triage/draft-store";
import {
  BATCH_WINDOW_SECONDS,
  CANNED_REPLIES,
  COURSE_DAILY_REPLIES,
  DISCLOSURE_REPEAT_SECONDS,
  INVITE_REPEAT_SECONDS,
  OPEN_QUESTION_SECONDS,
  QUOTA_TUTORIAL_PAGE_KEY,
  VOICE_CYCLE,
  getDailyReplyCap,
  getEligibleDays,
  parseTriageMode,
  type TriageMode,
} from "@/lib/triage/config";
import { asCard } from "@/lib/triage/link-card";
import { notifyOwner, sendOwnerAlert, type Handled } from "@/lib/triage/notify";
import {
  findDocsLink,
  saysInHongKong,
  saysRegionBlocked,
  saysLinkTrouble,
  saysInMacauOrMainland,
  saysNotInHongKong,
  saysWontOpen,
} from "@/lib/triage/region";
import { writeReply } from "@/lib/triage/reply";
import { KEEPS_ALL, inHisVoice, plainVoice, voiceTurn } from "@/lib/triage/reply-text";
import type { CourseStage, NoticeDraft } from "@/lib/triage/state";
import {
  claimResend,
  clearAskedHuman,
  clearAskedRegion,
  clearOffered,
  getAttachmentUrls,
  getCourse,
  getOffered,
  handedOffRecently,
  isPaused,
  isQuietFor,
  isTextLinkLimited,
  markAskedHuman,
  markBotActivity,
  markCourse,
  markHandoff,
  markOffered,
  markTextLinkLimited,
  ownerRepliedRecently,
  saveAttachmentUrls,
  takeReplyNumber,
  wasAskedHuman,
  wasAskedRegion,
} from "@/lib/triage/state";
import { loadTutorials } from "@/lib/triage/tutorials";
import { originalLine, writeLine, type LineKind } from "@/lib/triage/wording";

/**
 * DM triage: decide what to do with an inbound DM that no campaign keyword
 * claimed.
 *
 *   "no questions" / "all clear" / "got it"  → the sign-off line
 *   "thanks"                                 → the thanks line
 *   a bare "ok" / "可以" / 👍                 → the sign-off line as well
 *   "I never got the link" / "no button",    → the link again: to someone already
 *     or "I followed you" typed out            talked with or sent a link, just
 *                                              so; to anyone else if they follow,
 *                                              and "follow first" if they do not
 *   "my link will not open", a picture of    → "are you in Hong Kong?", unless
 *     a page that will not open, or "I am      they have said; there, the Google
 *     in Hong Kong" and no link                Docs copy of the page; not there,
 *                                              the link again
 *   a campaign keyword typed as a DM         → (keyword-dm.ts, before triage)
 *                                              "comment it under the reel"
 *   "I do not get it" / "it is hard"         → "which step are you stuck on?"
 *   new to AI, asks where to begin           → the where-to-start line
 *   "can I do this on my phone?"             → the use-a-computer line
 *   their Claude quota keeps running out     → an offer of the quota tutorial,
 *                                              sent if they say yes
 *   wants to learn a topic, or asks for a    → an offer of the tutorial the owner
 *     tutorial on one                          has made on it, if he has one,
 *                                              sent if they say yes
 *   a picture                                → the model looks at it, and the
 *                                              message is answered like any other
 *   a video, a voice note, a file            → no reply; the owner is told
 *   the other account's own auto-reply       → nothing: no reply, no notice
 *   a question the page or the owner's       → an answer in one sentence,
 *     standing answers settle                  written from those only
 *   "is this an AI?"                         → "yes", and "do you want the owner?"
 *   wants the owner (or says yes to that)    → the owner is told; one line says so
 *   anything else the page does not answer   → the model answers it, in the
 *                                              owner's voice, when it is sure
 *   asks about the owner's paid service      → his script, one step at a time
 *                                              (course.ts), when he has filed
 *                                              one; he is told of every step
 *   collaboration, prices, a favour,         → no reply; the owner is told
 *     anything it is not sure of
 *
 * Each kind is recognised by a phrase list first and, in the modes that use
 * one, by the model. What a fixed line says is the owner's decision, written
 * down in his reply guide. Its words are written for the message at hand
 * where a model is there to write them, and are his own sentence otherwise
 * (wording.ts). The answer to a question is written by the model from the
 * person's page and the guide.
 *
 * A typed message is answered after a short wait (getReplyDelaySeconds): the
 * worker claims it at once with claimTriage and comes back with resumeTriage.
 * Messages a person sends inside that wait are answered together, once, by the
 * turn of the last one; the earlier ones are marked as merged into it. The
 * same goes for a message that arrives while the model is still reading: the
 * turn at work gives way, and the newest message's turn reads all of them
 * (the owner's rule, 11-30: every line is read before anything is answered).
 *
 * The model is shown the earlier turns of the conversation. A sign-off line
 * is never sent while a question of the same person is still waiting for the
 * owner, and "feel free to ask" is not said twice in a row.
 *
 * The owner is told of everything that is not a plain courtesy: what the
 * person wrote, and what was answered or done (his rule, 11-29). He is asked
 * to act only on what is his alone. A reply that may not go out by itself —
 * it hands out a tutorial page's address, say — is shown to him as a draft,
 * and goes out only if he presses the button under the notice
 * (owner-actions.ts).
 *
 * Guard rails, in the order they apply:
 *   - Off unless switched on for the account (Settings page).
 *   - Replies to Stories are left alone.
 *   - Only people this account sent a campaign DM to recently are eligible.
 *     Everyone else — friends, brands, strangers — is not touched and not
 *     logged, so private conversations never end up in this app's tables.
 *     One exception (the owner's rule, 2026-12-07): someone who asks about
 *     his paid service is answered from his script, when one is on file. A
 *     message of theirs that turns out to be about something else is
 *     forgotten again: its row is deleted. Whatever else such a person
 *     writes is never answered by itself; he gets a draft.
 *   - Each message is claimed with a log row before anything is sent, so it
 *     can be handled at most once even if the job runs twice.
 *   - If the owner replied by hand in the last 24h, or the sender asked for the
 *     owner, or the owner pressed "暫停 AI 回覆" under their notice, nothing is
 *     sent to that person; a real question from them is still flagged to the
 *     owner. "繼續 AI 回覆" hands the conversation back, and what they wrote
 *     meanwhile is answered then (answerHeldBack).
 *   - The same kind of fixed line is not sent to the same person twice within
 *     24h, and "yes, this is an AI" is not said twice in a row.
 *   - A person gets at most N automatic replies per 24h.
 *   - A link is re-sent once a day; the second "I never got it" is the owner's.
 *   - The owner hears of every link re-sent, though nothing is asked of him
 *     (his rule, 11-26).
 *   - In dry_run nothing is sent; the log records what would have been.
 *
 * Nothing here throws: a triage failure must never fail the job or trigger a
 * retry that could send a second reply.
 */

export interface TriageInput {
  /** Instagram-side account id, as carried by the webhook. */
  instagramAccountId: string;
  messageId: string;
  messageText: string;
  senderId: string;
  isStoryReply?: boolean;
  /** Set when the DM is a picture, video, voice note or file with no text. */
  attachmentKind?: "image" | "video" | "audio" | "file";
  /** Where Instagram serves the pictures from, when it is pictures. */
  attachmentUrls?: string[];
}

type AttachmentKind = NonNullable<TriageInput["attachmentKind"]>;

export type TriageAction =
  | "REPLIED"
  | "DRY_RUN"
  | "ESCALATED"
  | "IGNORED"
  | "MERGED"
  | "SKIPPED_OWNER_ACTIVE"
  | "SKIPPED_CAP"
  | "FAILED";

export interface TriageOutcome {
  category: string;
  action: TriageAction;
  replyText: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Why a message was handled the way it was. Shown to the owner on the Settings
// page and in the notice sent to their phone, so written in their language.
const REASON = {
  ack: "只是回應一聲",
  ownerActive: "你 24 小時內親手回過這個人，沒有自動回",
  paused: "你按了「暫停 AI 回覆」，這個人先不自動回",
  handedOff: "對方說要找本人，已經通知過你，這段時間不自動回",
  cap: "今天自動回這個人的次數到上限了",
  repeated: "同一句 24 小時內回過這個人了，不重複",
  notCanned: "不是固定回覆能處理的",
  aiNotConfigured: "AI 還沒設定，沒辦法照頁面回答",
  aiFailed: "AI 呼叫失敗",
  noToken: "這個帳號沒有可用的 Instagram 授權",
  sendFailed: "發送失敗",
  signOffUnsure: "看起來只是收尾，但訊息比較長或帶了問句，交給你確認",
  askedIfAi: "對方問是不是 AI：照實回答，並問要不要找本人",
  wantsHuman: "對方要找本人",
  wantsHumanYes: "問過要不要找本人，對方說要",
  declinedHuman: "問過要不要找本人，對方說不用",
  attachment: "對方傳了圖片或檔案，AI 看不到內容",
  picture: "對方傳了圖片",
  replyNotSent: "AI 寫了回覆，但 Instagram 沒有送出去，請到 IG 看一下",
  stillStuck: "問過哪一步卡住了，對方還是說不會",
  autoReply: "對方帳號的自動回覆，不用處理",
  openQuestion: "他前面的問題還在等你回，先不發收尾句",
  missingLink: "對方說沒收到連結：用純文字重傳一次",
  resentAlready: "今天已經重傳過一次，對方還是說沒收到",
  noCampaign: "找不到可以重傳的活動",
  queueFailed: "重傳沒有排進去",
  offerTaken: "問過要不要省額度的教學，對方說要",
  tutorial: "對方在問教學的事，照你說的通知你",
  tutorialTaken: "你問過要不要這支教學，對方說要，已經傳給他了",
  followedTyped: "對方打字說已經追蹤了：把連結傳給他",
  disclosedJustNow: "剛剛才回答過是 AI 在回，不重複",
  resentTold: "對方說沒收到連結，已經幫他重傳了：有追蹤的拿到連結，沒追蹤的先請他追蹤",
  followedTold: "對方打字說已經追蹤，已經幫他重傳了：有追蹤的拿到連結，沒追蹤的先請他追蹤",
  resentToldDirect: "對方說沒收到連結，之前聊過天或拿過連結，已經直接重傳給他了",
  followedToldDirect: "對方打字說已經追蹤，之前聊過天或拿過連結，已經直接把連結傳給他了",
  merged: "對方接著又傳了新的，跟下一則一起回",
  switchedOff: "處理之前自動分流被關掉了",
  offerTakenMore: "問過要不要省額度的教學，對方說要，已經傳給他了；他同一則還說了別的，請你看一下",
  tutorialTakenMore: "你問過要不要這支教學，對方說要，已經傳給他了；他同一則還說了別的，請你看一下",
  askedRegion: "對方說連結打不開：先問他人是不是在香港（在香港就改傳 Google 文件版，不在就照舊重傳連結）",
  regionAskedAlready: "問過他人是不是在香港，他還沒回答，又說連結打不開",
  inHongKong: "對方人在香港、連結打不開：改傳 Google 文件版",
  notInHongKong: "問過是不是在香港，對方說不是：照舊重傳連結",
  noDocs: "對方人在香港、連結打不開，可是這一頁還沒有 Google 文件版",
  elsewhere: "對方說人在澳門或中國大陸、連結打不開：那邊的事只有你本人回",
  docsSent: "對方人在香港、連結打不開，已經把 Google 文件版傳給他了",
  docsDirect: "對方說連結打不開，那一頁有 Google 文件版：直接傳文件版，不先問是不是在香港",
  docsSentDirect: "對方說連結打不開，已經直接把 Google 文件版傳給他了（沒先問是不是在香港）",
  regionBlocked: "對方說香港開不到 Claude，或傳來 unavailable／unsupported country：那一頁有 Google 文件版，直接傳文件版",
  regionBlockedSent: "對方說香港開不到 Claude（或 unavailable／unsupported country），已經直接把 Google 文件版傳給他了",
  docsTip: "對方說 Google 文件版也打不開：教他改用 Safari 或 Chrome 打開、或下載（不再重傳一樣的文件版）",
  docsStillWontOpen: "文件版和改用瀏覽器打開的方法都傳過了，對方還是說打不開",
  courseIntro: "對方來問課程／AI 陪跑：已照你的話術介紹服務，並問他做什麼行業",
  courseSuggest: "對方說了行業：已照話術說可以幫到他的地方，並問方不方便線上談",
  courseForm: "對方說可以線上談：已把表單連結傳給他，請他填完到 email 按確認",
  courseSeeYou: "對方說表單填好了：已回「到時候見」",
  courseDecline: "談課程的事，對方說先不用：已回一句收尾",
  courseAnswer: "談課程的事，對方問費用或上課方式：已照話術回答（沒有報價）",
  courseOwner: "對方在問課程的事，話術裡沒有這一題，請你回",
  courseOther: "這個人是來問課程的（沒領過教學），他說的其他事 AI 不自動回",
  courseUnread: "這個人正在談課程的事，可是 AI 這次沒讀到他的意思，請你回",
  courseCap: "今天照話術回這個人的次數到上限了，請你接手",
} as const;

// Which step of the owner's script went out (course.ts), as he is told it.
const COURSE_REASON: Record<CourseStepKind, string> = {
  intro: REASON.courseIntro,
  suggest: REASON.courseSuggest,
  form: REASON.courseForm,
  seeYou: REASON.courseSeeYou,
  decline: REASON.courseDecline,
  answer: REASON.courseAnswer,
};

// How a picture or file is shown in the log and in the notice to the owner.
const ATTACHMENT_LABEL = {
  image: "［圖片］",
  video: "［影片］",
  audio: "［語音］",
  file: "［檔案］",
} as const;

// A message that was a picture or a file is kept in the log as its label,
// so the label is also how a waiting message is known to be one.
const KIND_OF_LABEL = new Map<string, AttachmentKind>(
  (Object.entries(ATTACHMENT_LABEL) as [AttachmentKind, string][]).map(([kind, label]) => [
    label,
    kind,
  ])
);

// What the owner is told was done, when it was done without words.
const DID = {
  resent: "已用純文字重傳他那支的連結（還沒追蹤的話，是先請他追蹤）",
  resentDirect: "已用純文字直接重傳他那支的連結",
  tutorialSent: "已把那支教學傳給他",
  docsSent: "已把那一頁的 Google 文件版連結傳給他",
} as const;

// Kinds whose reply is a courtesy. Going without one costs nothing, so when
// the daily cap is reached these are simply not sent; anything else that hits
// the cap is a real question, and the owner is told about it instead.
const COURTESY = new Set(["no_problem", "thanks", "ack"]);

// Instagram can refuse a link written out in words (error 368, first seen
// 2026-12-28) and still deliver a card with the link on a button. The
// refusal is remembered for 12 hours in state.ts, where the worker keeps it
// for campaign links: a reply with a link goes as a card for as long.
const isRateLimit = (error: unknown): boolean =>
  error instanceof Error && error.name === "RateLimitError";

async function linkWordsRefused(accountId: string): Promise<boolean> {
  try {
    return (await isTextLinkLimited(accountId)) === true;
  } catch {
    return false;
  }
}

async function noteLinkWordsRefused(accountId: string): Promise<void> {
  try {
    if (await markTextLinkLimited(accountId)) {
      await sendOwnerAlert(
        "Instagram 剛剛拒絕了一則「網址直接寫在文字裡」的回覆（操作太頻繁）。這一則已改用按鈕卡片傳出去，接下來 12 小時有連結的訊息都用卡片傳。這段時間不要大量補傳訊息。"
      );
    }
  } catch (error) {
    console.error("[Triage] Could not note a refused link:", error);
  }
}

// What the log holds in place of a reply when the reply was a campaign message
// sent by the worker rather than a line of text.
const RESEND_MARK = "〔重傳連結〕";
const TUTORIAL_MARK = "〔傳省額度教學〕";

// The same, for a tutorial the owner offered and the person said yes to.
const OFFERED_MARK = "〔傳教學〕";
const MARKS = [RESEND_MARK, TUTORIAL_MARK, OFFERED_MARK];

// The kinds whose line ends with "feel free to ask".
const INVITING = ["no_problem", "ack", "thanks"];

// "Said once" goes by kind, because the words differ from one time to the
// next. A bare "ok" and "no questions" get the same line, so they count as
// one kind.
const SAME_LINE: Record<string, string[]> = {
  no_problem: ["no_problem", "ack"],
  ack: ["no_problem", "ack"],
};

// What the sender was told counts as part of the conversation so far.
const SAID = new Set(["REPLIED", "SENT_BY_OWNER"]);

// Turns the bot took that dealt only with getting the link, or were a
// pleasantry. Having had one does not make someone "already talked with"
// (see isKnown): a stranger who never followed would otherwise get past the
// follow check by saying "I never got it" twice.
const NOT_A_CONVERSATION = [
  "missing_link",
  "followed",
  "ask_region",
  "keyword",
  "no_problem",
  "ack",
  "thanks",
];

// How far back what a person said about where they are is remembered.
const REGION_MEMORY_TURNS = 20;

const SHORT_MESSAGE_MAX_CHARS = 60;
const ASKS_SOMETHING = /[?？嗎吗]|請問|请问|怎麼|怎么|為什麼|为什么|如何/;
// "Send it to me", said in answer to an offer — unless it is said with a
// "not" in it: 不想要 and 先不要給我 contain the same words and mean the opposite.
const TAKES_OFFER = /傳給我|传给我|發給我|发给我|寄給我|給我|给我|我要|想要|send/i;
const NEGATES = /不|別|别|沒|没|免了|no\b|don'?t/i;
const OFFER_ANSWER_MAX_CHARS = 16;
// A model reads an answer the lists do not settle (answer.ts). A message
// longer than this is more than an answer, and is left to the other steps.
const ANSWER_READ_MAX_CHARS = 120;

const isShort = (text: string) => text.trim().length <= SHORT_MESSAGE_MAX_CHARS;

/**
 * Short and asking nothing: the only messages a fixed line may answer on the
 * model's say-so. Anything longer, or with a question in it, is more than a
 * sign-off whatever the model made of it, and goes to the owner.
 */
function isPlainSignOff(text: string): boolean {
  return isShort(text) && !ASKS_SOMETHING.test(text);
}

/** Prisma's code for "a row with this unique key already exists". */
function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

type PriorLog = {
  commenterName: string | null;
  /** "reveal:<user id>" on the row that records the link itself being sent. */
  commentId?: string | null;
  automation: {
    id: string;
    isActive: boolean;
    keywords: string[];
    followUpEnabled: boolean;
    followUpMessage: string | null;
    trackedLinks: { destinationUrl: string }[];
  };
};

/** Everything known about the account and the sender before the message is read. */
interface Prepared {
  account: { id: string; instagramId: string; accessToken: string | null };
  mode: Exclude<TriageMode, "off">;
  priorLogs: PriorLog[];
  senderName: string | null;
  /** The question the latest campaign asks after delivering its link. */
  asked: string | null;
  /**
   * Never sent a campaign. Here only because of the owner's paid service:
   * they asked about it, or are in a talk about it (course.ts).
   */
  stranger: boolean;
}

/** A message as it arrives, as far as deciding whether to take it needs. */
interface Arriving {
  text: string;
  attachment: boolean;
}

/** One claimed message (or several answered as one), ready to be handled. */
interface Claimed {
  prepared: Prepared;
  senderId: string;
  logId: string;
  claimedAt: Date;
  /** What the rules and the model read: every message answered here, one per line. */
  messageText: string;
  /** The same, as the owner is shown it. */
  shownText: string;
  /** What the message holds besides words: the kind of each attachment. */
  attachmentKinds: AttachmentKind[];
  /** Where its pictures can be fetched. */
  imageUrls: string[];
  /** Earlier log rows answered together with this one. */
  batchIds: string[];
  /**
   * Whether the turn may give way to a newer message from the same person.
   * Only a message that waited its turn can: a newer one then has a turn of
   * its own coming, which reads this one too. Handled on the spot, nothing
   * would come back for it.
   */
  canYield: boolean;
}

/** Handle the message now: claim it and act on it in one go. */
export async function runTriage(input: TriageInput): Promise<TriageOutcome | null> {
  try {
    const claimed = await claimMessage(input);
    return claimed ? await handle(claimed) : null;
  } catch (error) {
    console.error("[Triage] Unexpected failure:", error);
    return null;
  }
}

/**
 * Claim the message without acting on it yet. Returns the log row to come
 * back to with resumeTriage, or null when triage has nothing to do with this
 * message (switched off, a Story reply, someone it does not handle, or a
 * message already claimed).
 */
export async function claimTriage(input: TriageInput): Promise<{ logId: string } | null> {
  try {
    const claimed = await claimMessage(input);
    return claimed ? { logId: claimed.logId } : null;
  } catch (error) {
    console.error("[Triage] Could not claim a message:", error);
    return null;
  }
}

/** Act on a message claimed earlier with claimTriage. */
export async function resumeTriage(logId: string): Promise<TriageOutcome | null> {
  try {
    return await resume(logId);
  } catch (error) {
    console.error("[Triage] Unexpected failure:", error);
    return null;
  }
}

async function prepare(
  instagramAccountId: string,
  senderId: string,
  /** The message being claimed; "claimed" when it was claimed before. */
  arriving: Arriving | "claimed"
): Promise<Prepared | null> {
  // Read fresh, not through the mode cache: this is the one place where acting
  // on a stale "on" would actually send something.
  const account = await prisma.instagramAccount.findUnique({
    where: { instagramId: instagramAccountId },
    select: {
      id: true,
      instagramId: true,
      accessToken: true,
      triageSetting: { select: { mode: true } },
    },
  });
  if (!account) return null;

  const mode: TriageMode = parseTriageMode(account.triageSetting?.mode);
  if (mode === "off") return null;

  // Eligibility: only people we sent a campaign DM to recently. Checked before
  // anything is written, so an ordinary conversation leaves no trace here.
  const since = new Date(Date.now() - getEligibleDays() * DAY_MS);
  const priorSelect = {
    commenterName: true,
    commentId: true,
    automation: {
      select: {
        id: true,
        isActive: true,
        keywords: true,
        followUpEnabled: true,
        followUpMessage: true,
        trackedLinks: { select: { destinationUrl: true } },
      },
    },
  } as const;
  let priorLogs: PriorLog[] = await prisma.dmLog.findMany({
    where: {
      instagramAccountId: account.id,
      commenterId: senderId,
      status: "SENT",
      dmSentAt: { gte: since },
    },
    orderBy: { dmSentAt: "desc" },
    take: 3,
    select: priorSelect,
  });
  // Someone who commented and whose message Instagram did not deliver is not
  // a stranger either: "I commented but there is nothing in it" (12-27) has to
  // be answered, not left out for want of a message that went through.
  if (priorLogs.length === 0) {
    priorLogs = await prisma.dmLog.findMany({
      where: {
        instagramAccountId: account.id,
        commenterId: senderId,
        status: "FAILED",
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      take: 3,
      select: priorSelect,
    });
  }
  if (priorLogs.length === 0) {
    // The one exception: someone who writes about the owner's paid service,
    // when he has filed a script for it (course.ts), and only where a reply
    // could go out. Without a script this is where everyone else stops, as
    // they always did.
    if (mode !== "full" || !isAiConfigured()) return null;
    if (!(await loadCourseScript(account.id))) return null;
    if (arriving !== "claimed" && !(await opensCourseTalk(account, senderId, arriving))) {
      return null;
    }
    return {
      account: {
        id: account.id,
        instagramId: account.instagramId,
        accessToken: account.accessToken,
      },
      mode,
      priorLogs: [],
      senderName: null,
      asked: null,
      stranger: true,
    };
  }

  // The question the latest campaign asks after delivering its link ("does
  // that make sense?"). A one-word DM is very often the answer to it.
  const latest = priorLogs[0].automation;
  return {
    account: {
      id: account.id,
      instagramId: account.instagramId,
      accessToken: account.accessToken,
    },
    mode,
    priorLogs,
    senderName: priorLogs.find((l) => l.commenterName)?.commenterName ?? null,
    asked:
      latest.followUpEnabled && latest.followUpMessage?.trim()
        ? latest.followUpMessage.trim()
        : null,
    stranger: false,
  };
}

/**
 * Whether a message from someone who was never sent a campaign is taken: they
 * are in a talk about the service, the message may open one, or a message of
 * theirs that may is still waiting its turn (people say one thing in several
 * messages). A picture or a file opens nothing, and nothing is opened with
 * someone the owner is answering by hand. When it cannot be told, the message
 * is not taken.
 */
async function opensCourseTalk(
  account: { id: string; instagramId: string },
  senderId: string,
  arriving: Arriving
): Promise<boolean> {
  try {
    if (await getCourse(account.instagramId, senderId)) return true;
    if (arriving.attachment) return false;
    if (asksAboutCourse(arriving.text, { stranger: true })) {
      return !(await isQuietFor(account.instagramId, senderId));
    }
    const waiting = await prisma.triageLog.count({
      where: {
        instagramAccountId: account.id,
        senderId,
        action: "PENDING",
        createdAt: { gte: new Date(Date.now() - BATCH_WINDOW_SECONDS * 1000) },
      },
    });
    return waiting > 0;
  } catch (error) {
    console.error("[Triage] Could not tell whether a message is about the service:", error);
    return false;
  }
}

async function claimMessage(input: TriageInput): Promise<Claimed | null> {
  if (input.isStoryReply) return null;

  const prepared = await prepare(input.instagramAccountId, input.senderId, {
    text: input.messageText,
    attachment: Boolean(input.attachmentKind),
  });
  if (!prepared) return null;

  // A picture or file has no words; show what it was instead.
  const shownText = input.attachmentKind
    ? ATTACHMENT_LABEL[input.attachmentKind]
    : input.messageText;

  // Claim the message. The unique key on (account, message) makes this the
  // lock: a second run of the same message fails here, before it can send.
  try {
    const claim = await prisma.triageLog.create({
      data: {
        instagramAccountId: prepared.account.id,
        senderId: input.senderId,
        messageId: input.messageId,
        messageText: shownText.slice(0, 2000),
        category: "pending",
        action: "PENDING",
        mode: prepared.mode,
      },
      select: { id: true, createdAt: true },
    });
    const imageUrls = input.attachmentKind === "image" ? input.attachmentUrls ?? [] : [];
    // Kept for the turn that will look at them. If they cannot be kept, the
    // picture is one the model does not get to see, and the owner is told.
    await saveAttachmentUrls(claim.id, imageUrls).catch((error) => {
      const name = error instanceof Error ? error.name : "Error";
      console.error(`[Triage] Could not keep a picture's address (${name})`);
    });
    return {
      prepared,
      senderId: input.senderId,
      logId: claim.id,
      claimedAt: claim.createdAt,
      // A picture has no words: the model is shown its label, and the picture.
      messageText: input.attachmentKind ? shownText : input.messageText,
      shownText,
      attachmentKinds: input.attachmentKind ? [input.attachmentKind] : [],
      imageUrls,
      batchIds: [],
      canYield: false,
    };
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

async function resume(logId: string): Promise<TriageOutcome | null> {
  const row = await prisma.triageLog.findUnique({
    where: { id: logId },
    select: {
      id: true,
      action: true,
      senderId: true,
      messageText: true,
      createdAt: true,
      instagramAccountId: true,
      instagramAccount: { select: { instagramId: true } },
    },
  });
  // Already handled, or merged into a later message.
  if (!row || row.action !== "PENDING") return null;

  // What this person has sent that is still waiting, oldest first.
  const waiting = await prisma.triageLog.findMany({
    where: {
      instagramAccountId: row.instagramAccountId,
      senderId: row.senderId,
      action: "PENDING",
      createdAt: { gte: new Date(row.createdAt.getTime() - BATCH_WINDOW_SECONDS * 1000) },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, messageText: true, createdAt: true },
  });
  // They wrote again after this one: the turn of that later message answers
  // both, so this one waits for it.
  const newest = waiting[waiting.length - 1];
  if (newest && newest.id !== row.id) return null;
  // Everything waiting, this message last. (The list always ends with this
  // row; it is added by hand only so that a missing row cannot lose it.)
  const all = [
    ...waiting.filter((w) => w.id !== row.id),
    { id: row.id, messageText: row.messageText, createdAt: row.createdAt },
  ];
  const stillWaiting = (ids: string[]) => ({ id: { in: ids }, action: "PENDING" });

  const prepared = await prepare(row.instagramAccount.instagramId, row.senderId, "claimed");
  if (!prepared) {
    // Switched off while the message waited: say so, send nothing.
    await prisma.triageLog.updateMany({
      where: stillWaiting(all.map((w) => w.id)),
      data: { category: "other", action: "IGNORED", reason: REASON.switchedOff },
    });
    return null;
  }

  // An away message from the other account can land between two things a
  // person typed. It is set aside on its own, so that it neither gets an
  // answer nor makes the whole batch look like nobody wrote it.
  const noise = all.filter((w) => looksLikeAutoReply(w.messageText));
  if (noise.length > 0) {
    if (prepared.stranger) {
      // From someone who was never sent a campaign, nothing is kept that is
      // not about the service.
      await prisma.triageLog.deleteMany({ where: stillWaiting(noise.map((w) => w.id)) });
    } else {
      await prisma.triageLog.updateMany({
        where: stillWaiting(noise.map((w) => w.id)),
        data: { category: "auto_reply", action: "IGNORED", reason: REASON.autoReply },
      });
    }
  }
  const typed = all.filter((w) => !noise.includes(w));
  const last = typed[typed.length - 1];
  if (!last) return { category: "auto_reply", action: "IGNORED", replyText: null };

  // The earlier ones are answered by this turn. They are marked as merged
  // when the turn is over (see `record`), not now: until then they are still
  // waiting, so that a turn which gives way to a newer message leaves every
  // one of them for that message's turn to read.
  const merged = typed.slice(0, -1);

  // Pictures and files sent along with the words are part of the same turn.
  const kindOf = (w: { messageText: string }) => KIND_OF_LABEL.get(w.messageText.trim());
  const imageUrls = (
    await Promise.all(
      typed
        .filter((w) => kindOf(w) === "image")
        .map((w) => getAttachmentUrls(w.id).catch((): string[] => []))
    )
  ).flat();

  const texts = typed.map((w) => w.messageText);
  return handle({
    prepared,
    senderId: row.senderId,
    logId: last.id,
    claimedAt: last.createdAt,
    messageText: texts.join("\n"),
    shownText: texts.join(" ／ "),
    attachmentKinds: typed.flatMap((w) => kindOf(w) ?? []),
    imageUrls,
    batchIds: merged.map((w) => w.id),
    canYield: true,
  });
}

/**
 * Answer, as one turn, what a person wrote while the automatic replies were
 * held back for them. `logIds` are the rows claimHeldBack took (held-back.ts),
 * oldest first; only those still waiting are answered. Everything a turn
 * checks is checked here too: the mode, the day's limit, whose the message
 * is. A picture whose address has aged out cannot be looked at any more, and
 * the owner is told so. Never throws.
 */
export async function answerHeldBack(logIds: string[]): Promise<TriageOutcome | null> {
  try {
    const rows = await prisma.triageLog.findMany({
      where: { id: { in: logIds }, action: "PENDING" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        senderId: true,
        messageText: true,
        createdAt: true,
        instagramAccount: { select: { instagramId: true } },
      },
    });
    const last = rows[rows.length - 1];
    if (!last) return null;
    // One person's conversation, whatever was asked for.
    const turn = rows.filter((row) => row.senderId === last.senderId);

    const prepared = await prepare(
      last.instagramAccount.instagramId,
      last.senderId,
      "claimed"
    );
    if (!prepared) {
      // Switched off, or the person is no longer one triage looks after.
      await prisma.triageLog.updateMany({
        where: { id: { in: turn.map((row) => row.id) }, action: "PENDING" },
        data: { category: "other", action: "IGNORED", reason: REASON.switchedOff },
      });
      return null;
    }

    const kindOf = (row: { messageText: string }) => KIND_OF_LABEL.get(row.messageText.trim());
    const imageUrls = (
      await Promise.all(
        turn
          .filter((row) => kindOf(row) === "image")
          .map((row) => getAttachmentUrls(row.id).catch((): string[] => []))
      )
    ).flat();
    const texts = turn.map((row) => row.messageText);
    return await handle({
      prepared,
      senderId: last.senderId,
      logId: last.id,
      claimedAt: last.createdAt,
      messageText: texts.join("\n"),
      shownText: texts.join(" ／ "),
      attachmentKinds: turn.flatMap((row) => kindOf(row) ?? []),
      imageUrls,
      batchIds: turn.slice(0, -1).map((row) => row.id),
      // Nothing else would come back for these rows: this turn answers them.
      canYield: false,
    });
  } catch (error) {
    console.error("[Triage] Unexpected failure:", error);
    return null;
  }
}

async function handle(claimed: Claimed): Promise<TriageOutcome> {
  const { prepared, senderId, logId, claimedAt, messageText, shownText, batchIds } = claimed;
  const { attachmentKinds, imageUrls, canYield } = claimed;
  const hasAttachment = attachmentKinds.length > 0;
  const { account, mode, priorLogs, asked, stranger } = prepared;
  let { senderName } = prepared;
  /** The rows that make up the message being handled: never "earlier turns". */
  const ownRows = [logId, ...batchIds];

  // The owner's script for his paid service, and the step this person is at
  // in it (course.ts). Only where a reply could go out, and only when he has
  // filed a script: without one, nothing below does anything new.
  let script: CourseScript | null = null;
  let courseStage: CourseStage | null = null;
  if (mode === "full" && isAiConfigured()) {
    script = (await loadCourseScript(account.id)) ?? null;
    if (script) {
      try {
        courseStage = (await getCourse(account.instagramId, senderId)) ?? null;
      } catch (error) {
        console.error("[Triage] Could not read where a talk about the service stands:", error);
      }
    }
  }
  /** In a talk about the service: what is said is plain, no "～" and no emoji. */
  const inCourse = courseStage !== null;
  /**
   * Never sent a campaign and in no talk about the service: here only because
   * this message may open one. If it does not, it is none of this app's
   * business, and it is forgotten (see `forget`).
   */
  const outsider = stranger && !inCourse;
  /** Asking about the owner's paid service: his notice about them stands out. */
  let isClient = inCourse;

  const record = async (
    category: string,
    action: TriageAction,
    extra: { replyText?: string | null; pageKey?: string | null; reason?: string | null } = {}
  ): Promise<TriageOutcome> => {
    // The earlier messages answered here go first: once this turn's own row
    // is written, nothing of the turn may still look as if it were waiting.
    if (batchIds.length > 0) {
      await prisma.triageLog.updateMany({
        where: { id: { in: batchIds }, action: "PENDING" },
        data: { category: "merged", action: "MERGED", reason: REASON.merged },
      });
    }
    await prisma.triageLog.update({
      where: { id: logId },
      data: {
        category,
        action,
        replyText: extra.replyText ?? null,
        pageKey: extra.pageKey ?? null,
        reason: extra.reason ?? null,
      },
    });
    return { category, action, replyText: extra.replyText ?? null };
  };

  // Take back the claim on a message that is none of this app's business:
  // someone who was never sent a campaign, writing about something other than
  // the service. The rows are deleted, so that a private conversation leaves
  // nothing in the log (the rule at the top of this file). Only rows still
  // waiting: one a newer turn has taken is that turn's.
  const forget = async (): Promise<TriageOutcome> => {
    await prisma.triageLog.deleteMany({ where: { id: { in: ownRows }, action: "PENDING" } });
    return { category: "other", action: "IGNORED", replyText: null };
  };

  // People say one thing in several messages. The wait before a turn catches
  // the ones sent quickly; this catches the ones sent while the model was
  // still reading. A turn that finds the person has written again gives way:
  // it sends nothing, records nothing, and leaves its messages waiting, so
  // that the turn of the newest message reads all of them and answers once
  // (the owner's rule, 11-30). It is asked right after each slow step, before
  // anything is done about what that step found. A turn that has already told
  // the owner or changed what the conversation remembers finishes what it began.
  let committed = false;
  const overtaken = async (): Promise<boolean> => {
    if (!canYield || committed) return false;
    try {
      const [own, newer] = await Promise.all([
        prisma.triageLog.findUnique({ where: { id: logId }, select: { action: true } }),
        prisma.triageLog.findFirst({
          where: {
            instagramAccountId: account.id,
            senderId,
            action: "PENDING",
            id: { notIn: ownRows },
            createdAt: { gte: claimedAt },
          },
          select: { id: true },
        }),
      ]);
      // A newer turn has taken this message already, or is about to.
      return (own != null && own.action !== "PENDING") || newer != null;
    } catch (error) {
      console.error("[Triage] Could not tell whether the person wrote again:", error);
      return false;
    }
  };
  /** What a turn that gave way reports. Nothing was written: see `overtaken`. */
  const GAVE_WAY: TriageOutcome = { category: "merged", action: "MERGED", replyText: null };

  // Tell the owner. A person's messages are stacked into one notice, and the
  // phone rings at most once per person inside the cooldown (see notify.ts);
  // `ring` is for the notice that must not arrive silently. `draft` is left
  // out to keep whatever draft is already waiting under the notice. `handled`
  // is what was answered or done already, and `seen` what a picture showed:
  // with those the notice tells him, and asks nothing of him.
  let nameAsked = false;
  const tellOwner = async (
    reason: string,
    options: {
      ring?: boolean;
      draft?: NoticeDraft | null;
      handled?: Handled;
      seen?: string | null;
    } = {}
  ) => {
    // Someone who was never sent a campaign has no name on file. Instagram is
    // asked, once, when the owner is first told about them.
    if (stranger && !senderName && !nameAsked && account.accessToken) {
      nameAsked = true;
      try {
        senderName = await getUserName(decryptToken(account.accessToken), senderId);
      } catch (error) {
        console.error("[Triage] Could not look up a name:", error);
      }
    }
    return notifyOwner(
      {
        instagramAccountId: account.instagramId,
        senderId,
        senderName,
        messageText: shownText,
        reason,
        // The row the pause button under the notice points at.
        logId,
        ...(isClient ? { client: true } : {}),
        ...(options.draft === undefined ? {} : { draft: options.draft }),
        ...(options.handled ? { handled: options.handled } : {}),
        ...(options.seen ? { seen: options.seen } : {}),
      },
      { ring: options.ring ?? false }
    );
  };

  const notify = (reason: string) => tellOwner(reason);

  // Forget drafts that no longer fit. Housekeeping: a failure here must not
  // keep the message itself from being handled.
  const dropDrafts = (options: { olderThan?: Date } = {}) =>
    dropPendingDrafts({ accountId: account.id, senderId }, options).catch((error) => {
      console.error("[Triage] Could not drop an old draft:", error);
      return 0;
    });

  // The pages this sender was sent, looked up at most once per message.
  let pagesLookup: ReturnType<typeof findPagesForSender> | null = null;
  const loadPages = () =>
    (pagesLookup ??= loadPageSources(account.id, senderId, priorLogs).then((sources) =>
      findPagesForSender(account.id, sources)
    ));

  // What this app saw of the conversation today, oldest first: their
  // messages, and what actually went out in reply. Looked up at most once.
  // Context, not a requirement: if it cannot be read, the message is handled
  // without it rather than not handled.
  let historyLookup: Promise<Turn[]> | null = null;
  const loadHistory = () =>
    (historyLookup ??= Promise.resolve()
      .then(() =>
        prisma.triageLog.findMany({
          where: {
            instagramAccountId: account.id,
            senderId,
            createdAt: { gte: new Date(Date.now() - DAY_MS) },
            id: { notIn: ownRows },
          },
          orderBy: { createdAt: "desc" },
          take: 6,
          select: { messageText: true, action: true, replyText: true },
        })
      )
      .then((rows) =>
        rows.reverse().flatMap((row): Turn[] => [
          { from: "them", text: row.messageText },
          ...(row.replyText && SAID.has(row.action)
            ? [{ from: "us" as const, text: row.replyText }]
            : []),
        ])
      )
      .catch((error): Turn[] => {
        console.error("[Triage] Could not read the earlier turns:", error);
        return [];
      }));

  // Hand the message to the owner: nothing is sent to the person. `draft` is
  // a reply that was written but may not go out by itself; the row is written
  // before the notice goes out, so the buttons under the notice always find
  // the draft they are for.
  const escalate = async (
    category: string,
    reason: string,
    options: {
      draft?: { text: string; offeredKey: string | null };
      seen?: string | null;
    } = {}
  ): Promise<TriageOutcome> => {
    const drafted = options.draft ?? null;
    const seen = options.seen ?? null;
    if (!drafted) {
      await tellOwner(reason, { seen });
      return record(category, "ESCALATED", { reason });
    }
    const { text } = drafted;
    // One draft per person: this message's draft replaces those of earlier ones.
    await dropDrafts({ olderThan: claimedAt });
    let outcome: TriageOutcome;
    try {
      // A draft that offers one of the owner's tutorials is stored with which
      // one, so that sending it opens the offer (see owner-actions.ts).
      outcome = await record(category, "ESCALATED", {
        reason,
        replyText: text,
        pageKey: drafted.offeredKey,
      });
    } catch (error) {
      // The draft could not be stored, so its buttons would have nothing to
      // send. The owner still hears about the message, as a plain notice.
      await notify(reason);
      throw error;
    }
    await tellOwner(reason, { seen, draft: { logId, text, at: claimedAt.getTime() } });
    return outcome;
  };

  // An away message or bot menu from the other account. Nobody wrote it, so it
  // gets no reply and no notice — checked before anything else, because it
  // often arrives seconds after the owner's own reply, in a conversation that
  // would otherwise be flagged to them.
  if (!hasAttachment && looksLikeAutoReply(messageText)) {
    if (outsider) return forget();
    return record("auto_reply", "IGNORED", { reason: REASON.autoReply });
  }
  // A picture or a file opens no talk about the service, and with the script
  // gone there is none to open.
  if (outsider && (hasAttachment || !script)) return forget();

  // Words that came with a picture are about the picture: no phrase rule
  // settles them.
  const canned = hasAttachment ? null : classifyCanned(messageText);
  // "The link never came" and "I followed you" match a phrase list too, but
  // they are no pleasantries: the person is waiting for a link. Wherever a
  // pleasantry would be passed over in silence, these are not.
  const pleasantry = canned !== null && canned !== "missing_link" && canned !== "followed";

  const [ownerActive, handedOff, askedHuman, askedRegion, paused] = await Promise.all([
    ownerRepliedRecently(account.instagramId, senderId),
    handedOffRecently(account.instagramId, senderId),
    wasAskedHuman(account.instagramId, senderId),
    wasAskedRegion(account.instagramId, senderId),
    isPaused(account.instagramId, senderId),
  ]);

  // The owner is already talking with them: nothing to open, nothing to keep.
  if (outsider && (ownerActive || handedOff || paused)) return forget();

  // The conversation is the owner's — they replied by hand, or the sender
  // asked for them. Nothing automatic is sent. A message that is more than a
  // pleasantry is still flagged, so a follow-up question does not get buried
  // under newer DMs.
  if (ownerActive || handedOff || paused) {
    const reason = ownerActive
      ? REASON.ownerActive
      : paused
        ? REASON.paused
        : REASON.handedOff;
    if (ownerActive || paused) {
      // The owner is answering by hand, or has said he will: a draft written
      // before that no longer fits. It is dropped, and taken off the notice.
      await dropDrafts();
      if (!pleasantry) await tellOwner(reason, { draft: null });
    } else if (!pleasantry) {
      await notify(reason);
    }
    return record(canned ?? "other", "SKIPPED_OWNER_ACTIVE", { reason });
  }

  // What counts as "already sent" to this person. A dry run counts its own
  // would-be replies, so it shows the limits exactly as the live modes apply them.
  const sentToSender = {
    instagramAccountId: account.id,
    senderId,
    action: mode === "dry_run" ? { in: ["REPLIED", "DRY_RUN"] } : "REPLIED",
    createdAt: { gte: new Date(Date.now() - DAY_MS) },
  };

  const atDailyCap = async () =>
    (await prisma.triageLog.count({ where: sentToSender })) >= getDailyReplyCap();

  // A reply goes out as it was written, unless it has a link in it and
  // Instagram is refusing links written out (see isRateLimit above; on
  // 12-28 the Google Docs copy for someone whose link would not open never
  // arrived). Then its words go on a card and its link on the card's
  // button. The log keeps the reply as written either way.
  const sendReply = async (token: string, text: string): Promise<void> => {
    const card = asCard(text);
    const sendCard = async (): Promise<void> => {
      if (!card) return;
      await sendDirectMessageWithLinkButton(
        token,
        account.instagramId,
        senderId,
        card.words,
        card.buttons
      );
    };
    if (card && (await linkWordsRefused(account.instagramId))) return sendCard();
    try {
      await sendDirectMessage(token, account.instagramId, senderId, text);
    } catch (error) {
      if (!card || !isRateLimit(error)) throw error;
      await noteLinkWordsRefused(account.instagramId);
      await sendCard();
    }
  };

  // `exact` is for a line of the owner's script (course.ts): his words as
  // he approved them, sent whatever the day's count, which is for replies a
  // model chose to write. The script has a count of its own (sendCourse).
  const deliver = async (
    category: string,
    replyText: string,
    options: { pageKey?: string | null; reason?: string | null; exact?: boolean } = {}
  ): Promise<TriageOutcome> => {
    const { exact = false, ...extra } = options;
    if (!exact && (await atDailyCap())) {
      if (!COURTESY.has(category)) await notify(REASON.cap);
      return record(category, "SKIPPED_CAP", {
        ...extra,
        replyText,
        reason: REASON.cap,
      });
    }
    if (mode === "dry_run") {
      return record(category, "DRY_RUN", { ...extra, replyText });
    }
    // The owner's rules (12-01) for how a reply sounds: "好的", a space for
    // a pause, and not a "～" or a "哦" on every one. Which this reply may
    // keep goes by its number (see inHisVoice). When the count cannot be
    // read, the reply goes out as it was written. In a talk about his
    // service it keeps neither, and no emoji (his rule, 12-07).
    let text = replyText;
    if (inCourse) {
      if (!exact) text = plainVoice(replyText);
    } else if (!exact) {
      try {
        const sent = await takeReplyNumber(account.instagramId);
        if (typeof sent === "number" && Number.isFinite(sent)) {
          text = inHisVoice(replyText, voiceTurn(sent, VOICE_CYCLE));
        }
      } catch (error) {
        console.error("[Triage] Could not count the reply:", error);
      }
    }
    try {
      if (!account.accessToken) throw new Error(REASON.noToken);
      // So the echo of this reply is recognised as ours, not as the owner
      // typing — otherwise our own message would silence triage for a day.
      await markBotActivity(account.instagramId, senderId);
      await sendReply(decryptToken(account.accessToken), text);
    } catch (error) {
      return record(category, "FAILED", {
        ...extra,
        replyText: text,
        reason: error instanceof Error ? error.message.slice(0, 300) : REASON.sendFailed,
      });
    }
    return record(category, "REPLIED", { ...extra, replyText: text });
  };

  // Send a line whose meaning is fixed. Its words are written for this
  // message where a model is there to write them (full and dry run), and are
  // the owner's own sentence otherwise, or when the written line will not do.
  const say = async (
    category: string,
    kind: LineKind,
    reason: string | null = null
  ): Promise<TriageOutcome> => {
    const original = originalLine(kind);
    // At the cap nothing goes out, so there is nothing to write.
    if (mode === "canned" || !isAiConfigured() || (await atDailyCap())) {
      return deliver(category, original, { reason });
    }
    const written = await writeLine({
      kind,
      message: messageText,
      history: await loadHistory(),
      asked,
    });
    if (await overtaken()) return GAVE_WAY;
    const note = written.refused
      ? `AI 寫的句子不能用（${written.refused}），發的是原句`
      : null;
    return deliver(category, written.line, {
      reason: note ? (reason ? `${reason}｜${note}` : note) : reason,
    });
  };

  /** How many lines of these kinds went out to this person in the last day. */
  const saidToday = (kinds: string[]) =>
    prisma.triageLog.count({
      where: { ...sentToSender, category: { in: kinds }, replyText: { notIn: MARKS } },
    });

  // A fixed line is said once. Sending "feel free to ask" again when the
  // sender answers it with "好的" would turn two polite people into a loop.
  // What happens instead depends on the line: a courtesy is just left out; for
  // a line that offered help, saying nothing would strand the sender, so the
  // owner takes over.
  const sayOnce = async (
    category: string,
    kind: LineKind,
    reason: string | null = null,
    whenRepeated: "ignore" | "tell-owner" | "owner-already-told" = "ignore"
  ): Promise<TriageOutcome> => {
    const already = await saidToday(SAME_LINE[category] ?? [category]);
    if (already === 0) return say(category, kind, reason);
    if (whenRepeated === "ignore") {
      return record(category, "IGNORED", { reason: reason ?? REASON.repeated });
    }
    // The line did not help the first time: this one needs an answer.
    if (whenRepeated === "tell-owner") return respond(category, reason ?? REASON.repeated);
    return record(category, "ESCALATED", { reason: reason ?? REASON.repeated });
  };

  // A question handed to the owner stops waiting once something has been
  // said to the person after it: a later message of theirs was answered, so
  // a sign-off is no longer a non sequitur. (On 2026-11-29 a thank-you got
  // nothing because the same question had been handed over twice before it
  // was answered.) When that cannot be told, the question is still waiting.
  const answeredSince = async (handedToOwner: object): Promise<boolean> => {
    const newest = await prisma.triageLog.findFirst({
      where: handedToOwner,
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (!newest?.createdAt) return false;
    const said = await prisma.triageLog.count({
      where: {
        instagramAccountId: account.id,
        senderId,
        action: { in: [...SAID] },
        createdAt: { gt: newest.createdAt },
      },
    });
    return said > 0;
  };

  // A sign-off, a thanks or an "ok". Two things make such a line a non
  // sequitur, and both are checked here. Under a question this person is
  // still waiting on the owner for, "feel free to ask" answers nothing, so
  // nothing is said. And right after a line that already invited questions,
  // the thanks is said without inviting them again.
  const courtesy = async (
    kind: "no_problem" | "thanks" | "ack",
    reason: string | null = null
  ): Promise<TriageOutcome> => {
    const handedToOwner = {
      instagramAccountId: account.id,
      senderId,
      action: "ESCALATED",
      id: { notIn: ownRows },
      createdAt: { gte: new Date(Date.now() - OPEN_QUESTION_SECONDS * 1000) },
    };
    const waitingOnOwner = await prisma.triageLog.count({ where: handedToOwner });
    if (waitingOnOwner > 0 && !(await answeredSince(handedToOwner))) {
      return record(kind, "IGNORED", { reason: REASON.openQuestion });
    }
    // "I will try it first. Thank you." The sign-off line is said once a
    // day and may have gone out a moment ago; the thank-you in the same
    // message is not met with silence (his rule, 12-02). It gets the thanks
    // line, which is said once a day too, so nothing loops.
    const thanked =
      kind !== "thanks" &&
      saysThanks(messageText) &&
      (await saidToday(SAME_LINE[kind] ?? [kind])) > 0;
    if (kind !== "thanks" && !thanked) return sayOnce(kind, "no_problem", reason);

    const invitedJustNow = await prisma.triageLog.count({
      where: {
        ...sentToSender,
        category: { in: INVITING },
        createdAt: { gte: new Date(Date.now() - INVITE_REPEAT_SECONDS * 1000) },
      },
    });
    return sayOnce("thanks", invitedJustNow > 0 ? "thanks_short" : "thanks", reason);
  };

  // "Which step are you stuck on?" is asked once. If the sender still cannot
  // say, the bot has nothing more to offer and the owner hears about it.
  const askWhereStuck = (reason: string | null = null) =>
    saidToday(["stuck"]).then((asked) =>
      sayOnce("stuck", "stuck", asked > 0 ? REASON.stillStuck : reason, "tell-owner")
    );

  // Whether "yes, this is an AI" went out to this person a moment ago. Saying
  // it again under their next message is what a machine does.
  const disclosedJustNow = async () =>
    (await prisma.triageLog.count({
      where: {
        ...sentToSender,
        category: { in: ["asks_if_ai"] },
        createdAt: { gte: new Date(Date.now() - DISCLOSURE_REPEAT_SECONDS * 1000) },
      },
    })) > 0;

  // "Is this an AI?" is always answered with yes, and with the offer of the
  // owner in person. The offer only stays open if the sender actually saw it.
  const disclose = async (reason: string): Promise<TriageOutcome> => {
    const outcome = await say("asks_if_ai", "ai_disclosure", reason);
    if (outcome.action === "REPLIED") {
      await markAskedHuman(account.instagramId, senderId);
    }
    return outcome;
  };

  // The sender wants the owner. The phone rings for this one even if it rang
  // for the same person a minute ago, and from here on the conversation is
  // the owner's.
  const handOff = async (reason: string): Promise<TriageOutcome> => {
    // From here the conversation is the owner's: the turn finishes (see
    // `overtaken`). The mark is set before he is told, so that the notice is
    // drawn with the button that hands the conversation back.
    committed = true;
    if (mode !== "dry_run") {
      await markHandoff(account.instagramId, senderId);
      await clearAskedHuman(account.instagramId, senderId);
    }
    await tellOwner(reason, { ring: true });
    return sayOnce("wants_human", "handoff", reason, "owner-already-told");
  };

  // Whether this person is someone already talked with, or already sent a
  // link. The owner's rule (12-04): their link is simply sent again, with no
  // "follow me first". A link delivered once (a `reveal:` row) means they
  // followed then, or took an offer. A turn of the conversation counts when
  // the owner sent it, or when the bot's reply was about something other than
  // getting the link (NOT_A_CONVERSATION). Looked up at most once. When it
  // cannot be told, they are not: the follow check is the safe side.
  let knownLookup: Promise<boolean> | null = null;
  const isKnown = () =>
    (knownLookup ??= (async () => {
      const [links, turns] = await Promise.all([
        prisma.dmLog.count({
          where: {
            instagramAccountId: account.id,
            commenterId: senderId,
            status: "SENT",
            commentId: { startsWith: "reveal:" },
          },
        }),
        prisma.triageLog.count({
          where: {
            instagramAccountId: account.id,
            senderId,
            id: { notIn: ownRows },
            OR: [
              { action: "SENT_BY_OWNER" },
              { action: "REPLIED", category: { notIn: NOT_A_CONVERSATION } },
            ],
          },
        }),
      ]);
      return links + turns > 0;
    })().catch((error) => {
      console.error("[Triage] Could not tell whether the person is known:", error);
      return false;
    }));

  // Whether Instagram says they follow the account. Asked only where nothing
  // else settles it; unknown counts as no.
  const followsNow = async (): Promise<boolean> => {
    if (!account.accessToken) return false;
    try {
      return (await getUserFollowStatus(decryptToken(account.accessToken), senderId)) === true;
    } catch (error) {
      console.error("[Triage] Could not check a follow:", error);
      return false;
    }
  };

  // Where this person has said they are, the newest word on it first: this
  // message, then what they wrote before, today or earlier (his rule, 12-04:
  // someone who has already said they are in Hong Kong is not asked again).
  // A Google Docs copy sent to them before counts as Hong Kong: that is what
  // they answered then. Null when they never said.
  type Region = "hk" | "not_hk" | "elsewhere";
  const regionOf = (text: string | null | undefined): Region | null =>
    !text
      ? null
      : saysInMacauOrMainland(text)
        ? "elsewhere"
        : saysNotInHongKong(text)
          ? "not_hk"
          : saysInHongKong(text)
            ? "hk"
            : null;
  let regionLookup: Promise<Region | null> | null = null;
  const regionSaid = () =>
    (regionLookup ??= (async (): Promise<Region | null> => {
      const now = regionOf(messageText);
      if (now) return now;
      const earlier = await prisma.triageLog.findMany({
        where: { instagramAccountId: account.id, senderId, id: { notIn: ownRows } },
        orderBy: { createdAt: "desc" },
        take: REGION_MEMORY_TURNS,
        select: { messageText: true, action: true, replyText: true },
      });
      for (const turn of earlier) {
        if (SAID.has(turn.action) && /docs\.google\.com/i.test(turn.replyText ?? "")) return "hk";
        const said = regionOf(turn.messageText);
        if (said) return said;
      }
      return null;
    })().catch((error): Region | null => {
      console.error("[Triage] Could not read where the person said they are:", error);
      return regionOf(messageText);
    }));

  // Send a campaign's link to this person, as plain text, not as the
  // campaign's buttons: Instagram on a computer does not show those, and
  // "I cannot open it on my computer" is one of the reasons to be here.
  //
  // `direct` sends the link as it is, follower or not: a link offered in the
  // conversation and taken, and a link asked for again by someone already
  // talked with or sent a link. Offering someone a link, or chatting with
  // them, and then telling them to follow first is not how the owner talks to
  // people (his rules, 2026-12-04). Anyone else's "it never came" goes
  // through the campaign's follow check: the worker sends a confirmed
  // follower the link, and asks anyone else to follow first and to say so.
  const sendCampaign = async (
    category: string,
    automationId: string,
    mark: string,
    reason: string,
    pageKey: string | null = null,
    direct = false
  ): Promise<TriageOutcome> => {
    if (await atDailyCap()) {
      await notify(REASON.cap);
      return record(category, "SKIPPED_CAP", { replyText: mark, pageKey, reason: REASON.cap });
    }
    if (mode === "dry_run") {
      return record(category, "DRY_RUN", { replyText: mark, pageKey, reason });
    }
    // `reveal:` is the worker's "send the link", with no follow check.
    const send = direct
      ? { payload: `reveal:${automationId}`, plainText: true }
      : { payload: `followcheck:${automationId}`, strictFollow: true, plainText: true };
    try {
      await getDMQueue().add(
        POSTBACK_JOB_NAME,
        { instagramAccountId: account.instagramId, userId: senderId, ...send },
        { jobId: `triage_send_${automationId}_${logId}` }
      );
    } catch (error) {
      console.error("[Triage] Could not queue a campaign message:", error);
      return escalate(category, REASON.queueFailed);
    }
    return record(category, "REPLIED", { replyText: mark, pageKey, reason });
  };

  // "I never got the link", or "I followed you" typed out by someone who did
  // not tap the button again. Sent once; a second time means the re-send did
  // not help, and the owner looks. Someone already talked with, or sent a
  // link before, gets it straight away (his rule, 12-04); anyone else through
  // the follow check.
  const resendLink = async (
    category: "missing_link" | "followed",
    reason: string,
    seen: string | null = null
  ): Promise<TriageOutcome> => {
    const campaign = priorLogs.find((log) => log.automation.isActive)?.automation;
    if (!campaign) return escalate(category, REASON.noCampaign);
    if (
      mode !== "dry_run" &&
      !(await claimResend(account.instagramId, senderId, campaign.id))
    ) {
      return escalate(category, REASON.resentAlready);
    }
    const direct = await isKnown();
    const outcome = await sendCampaign(category, campaign.id, RESEND_MARK, reason, null, direct);
    // Handled, and the owner hears of it all the same: he asked to (11-26).
    if (outcome.action === "REPLIED") {
      const told = direct
        ? category === "followed"
          ? REASON.followedToldDirect
          : REASON.resentToldDirect
        : category === "followed"
          ? REASON.followedTold
          : REASON.resentTold;
      await tellOwner(told, {
        seen,
        handled: { kind: "did", text: direct ? DID.resentDirect : DID.resent },
      });
    }
    return outcome;
  };

  // The Google Docs copy of the page whose link will not open (see
  // region.ts). It is no way around the campaign's follow check: it replaces
  // a link that surely reached them, or goes to someone who follows or is
  // already talked with. `pages` is empty for anyone else, and for a link
  // whose page is not in the library.
  const findCopy = async (): Promise<{
    pages: { key: string; title: string; url: string | null }[];
    copy: { pageKey: string; url: string } | null;
  }> => {
    // The campaign whose link went to them last: that is the link that will
    // not open. A link sent the moment they commented, because they followed
    // already, leaves no row that says it was the link: the newest campaign's
    // row stands for it when they follow, or are someone already talked with.
    // Failing that, the newest link that surely reached them (a `reveal:`
    // row). One campaign can hand out a tutorial in two languages, and the
    // copy of either page will do. The copy of an older campaign's page will
    // not: it is a different tutorial.
    const delivered = (log: PriorLog) => (log.commentId ?? "").startsWith("reveal:");
    const newest = priorLogs[0];
    const latest =
      newest && (delivered(newest) || (await isKnown()) || (await followsNow()))
        ? newest
        : priorLogs.find(delivered);
    const links = new Set(latest?.automation.trackedLinks.map((link) => link.destinationUrl));
    const pages = (await loadPages()).filter((page) => page.url !== null && links.has(page.url));
    for (const page of pages) {
      const docs = await findDocsLink(account.id, page.key);
      if (docs) return { pages, copy: { pageKey: page.key, url: docs } };
    }
    return { pages, copy: null };
  };

  const deliverCopy = async (
    copy: { pageKey: string; url: string },
    reason: string,
    told: string,
    seen: string | null
  ): Promise<TriageOutcome> => {
    const outcome = await deliver("missing_link", `${CANNED_REPLIES.docs_link}\n${copy.url}`, {
      pageKey: copy.pageKey,
      reason,
    });
    if (outcome.action === "REPLIED") {
      await tellOwner(told, { seen, handled: { kind: "did", text: DID.docsSent } });
    }
    return outcome;
  };

  // The copy, with the notice that says why: in Hong Kong, or just "it will
  // not open" (no one is asked where they are any more).
  const giveCopy = async (
    copy: { pageKey: string; url: string },
    seen: string | null
  ): Promise<TriageOutcome> =>
    (await regionSaid()) === "hk"
      ? deliverCopy(copy, REASON.inHongKong, REASON.docsSent, seen)
      : deliverCopy(copy, REASON.docsDirect, REASON.docsSentDirect, seen);

  // Whether the Docs copy of this page has gone to this person already, read
  // from what went out to them (by the bot, or by the owner through it).
  const copySent = async (copy: { url: string }): Promise<boolean> =>
    (await prisma.triageLog.count({
      where: {
        instagramAccountId: account.id,
        senderId,
        action: { in: [...SAID] },
        replyText: { contains: copy.url },
      },
    })) > 0;

  // "My link will not open", however it is said. The owner's rule
  // (2026-12-18): the Google Docs copy of the newest link sent to them goes
  // at once, with no question where they are: Hong Kong, Macau, anywhere, the
  // copy opens where the page on claude.ai does not. They have the copy and
  // it still will not open: how to open it outside Instagram, once a day;
  // after that, the owner. A page with no copy: the link again as plain text
  // (once a day, then the owner), unless they are somewhere it cannot open
  // at all, which is the owner's.
  const linkWontOpen = async (
    reason: string,
    seen: string | null = null,
    saidPlace = false
  ): Promise<TriageOutcome> => {
    const { pages, copy } = await findCopy();
    if (copy) {
      if (!(await copySent(copy))) return giveCopy(copy, seen);
      if ((await saidToday(["docs_tip"])) === 0) {
        const outcome = await deliver("docs_tip", CANNED_REPLIES.docs_tip, {
          pageKey: copy.pageKey,
          reason: REASON.docsTip,
        });
        if (outcome.action === "REPLIED") {
          await tellOwner(REASON.docsTip, {
            seen,
            handled: { kind: "auto", text: CANNED_REPLIES.docs_tip },
          });
        }
        return outcome;
      }
      return escalate("missing_link", REASON.docsStillWontOpen, { seen });
    }
    const region = await regionSaid();
    if (
      pages.length > 0 &&
      (saidPlace ||
        region === "hk" ||
        region === "elsewhere" ||
        saysRegionBlocked(messageText) ||
        saysRegionBlocked(seen ?? ""))
    ) {
      return escalate("missing_link", REASON.noDocs, { seen });
    }
    return resendLink("missing_link", reason, seen);
  };

  // The newest link sent to them, told to the model that writes replies: the
  // page, that it is on claude.ai, and whether its Docs copy has gone to them.
  const describeLink = async (): Promise<string | null> => {
    try {
      const { pages, copy } = await findCopy();
      const page = (copy && pages.find((p) => p.key === copy.pageKey)) || pages[0];
      if (!page) return null;
      const where = /claude\.ai/i.test(page.url ?? "")
        ? "放在 claude.ai，香港、澳門打不開"
        : "是教學頁面";
      const docs = !copy
        ? "這一頁沒有 Google 文件版"
        : (await copySent(copy))
          ? "這一頁的 Google 文件版已經傳給他了"
          : "這一頁有 Google 文件版，還沒傳給他";
      return `《${page.title}》：${where}。${docs}。`;
    } catch {
      return null;
    }
  };

  // Kept for the answer to "are you in Hong Kong?" asked before 12-18: they
  // have said where they are.
  const sendDocs = (reason: string, seen: string | null = null): Promise<TriageOutcome> =>
    linkWontOpen(reason, seen, true);

  // "I cannot get my link" is two things. It never came, or there is no
  // button: sending it again as text settles that. It will not open, in any
  // words (saysLinkTrouble), on a picture (`wontOpen`, the model's reading of
  // it), or from someone who has said they are in Hong Kong: the Google Docs
  // copy (linkWontOpen).
  const cannotGetLink = async (
    reason: string,
    seen: string | null = null,
    wontOpen = false,
    category: "missing_link" | "followed" = "missing_link"
  ): Promise<TriageOutcome> =>
    wontOpen ||
    saysWontOpen(messageText) ||
    saysLinkTrouble(messageText) ||
    (await regionSaid()) === "hk"
      ? linkWontOpen(reason, seen)
      : resendLink(category, reason, seen);

  // The running campaign that delivers a tutorial page, if there is one.
  const findCampaignForPage = async (key: string): Promise<string | null> => {
    const page = await prisma.triagePage.findFirst({
      where: { instagramAccountId: account.id, key },
      select: { url: true },
    });
    if (!page?.url) return null;
    const campaign = await prisma.automation.findFirst({
      where: {
        isActive: true,
        instagramAccountId: account.id,
        trackedLinks: { some: { destinationUrl: page.url } },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    return campaign?.id ?? null;
  };

  // Their Claude quota keeps running out: offer the tutorial, and send it only
  // if they say yes. Someone who already holds that tutorial is not offered it
  // again; the owner hears about them instead.
  const offerTutorial = async (reason: string): Promise<TriageOutcome> => {
    const [campaignId, pages] = await Promise.all([
      findCampaignForPage(QUOTA_TUTORIAL_PAGE_KEY),
      loadPages(),
    ]);
    if (!campaignId || pages.some((page) => page.key === QUOTA_TUTORIAL_PAGE_KEY)) {
      return respond("quota", reason);
    }
    const outcome = await sayOnce("quota", "quota_offer", reason, "tell-owner");
    if (outcome.action === "REPLIED") {
      await markOffered(account.instagramId, senderId, "quota");
      // The offer is now the open question: a "yes" takes it, and is no
      // longer read as wanting the owner in person, or as "in Hong Kong".
      await clearAskedHuman(account.instagramId, senderId);
      await clearAskedRegion(account.instagramId, senderId);
    }
    return outcome;
  };

  // The question an open offer asked, for the model that reads the answer.
  const offerQuestion = async (offered: string): Promise<string> => {
    if (offered === "quota") return CANNED_REPLIES.quota_offer;
    const title = (await loadTutorials(account.id)).find((t) => t.key === offered)?.title;
    return title
      ? `我有做過「${title}」的教學 要的話我把連結傳給你～`
      : "我有做過這個主題的教學 要的話我把連結傳給你～";
  };

  // What the page does not answer. The model answers it itself, in the
  // owner's voice, and he is told afterwards (his rule, 11-29: asked how
  // something works, he asks the model too). It decides first whose the
  // message is: a collaboration, a price, a favour, anything it is not sure
  // of stay his and get no reply. A reply that may not go out by itself is
  // shown to him as a draft, the way every reply once was.
  //
  // `hold` keeps whatever is written from going out by itself: it is the
  // owner's to send. So is everything written for someone who was never sent
  // a campaign: they are here for his service, and what else they ask is
  // between him and them.
  const respond = async (
    category: string,
    reason: string,
    images: FetchedImage[] = [],
    options: { hold?: boolean } = {}
  ): Promise<TriageOutcome> => {
    if (category === "course") isClient = true;
    // Only where a reply could go out. Everywhere else the owner is told.
    if (mode !== "full" || !isAiConfigured()) return escalate(category, reason);
    const held = options.hold === true || stranger;
    // A draft is read by the owner before it goes out, so nothing is taken
    // from it but what his rules take from every reply; in a talk about his
    // service, or in answer to a question about it, that is the "～" and the
    // emoji too.
    const drafted = (text: string) =>
      inCourse || category === "course" ? plainVoice(text) : inHisVoice(text, KEEPS_ALL);

    let written: Awaited<ReturnType<typeof writeReply>> = null;
    try {
      const [pages, history, tutorials] = await Promise.all([
        loadPages(),
        loadHistory(),
        loadTutorials(account.id),
      ]);
      // What the person already holds is not offered to them again.
      const held = new Set(pages.map((p) => p.key));
      written = await writeReply({
        link: await describeLink(),
        message: messageText,
        reason,
        pages: pages.map((p) => ({ title: p.title, url: p.url, content: p.content })),
        history,
        asked,
        tutorials: tutorials.filter((tutorial) => !held.has(tutorial.key)),
        images,
      });
    } catch (error) {
      console.error("[Triage] Could not write a reply:", error);
    }
    if (await overtaken()) return GAVE_WAY;
    if (!written) return escalate(category, reason);

    if (written.client) isClient = true;
    const seen = written.seen || null;
    const why = written.why || reason;
    if (written.resend) {
      // Held: the link they cannot get is not one a campaign sent, so there
      // is none to send again.
      return held ? escalate(category, why, { seen }) : cannotGetLink(why, seen, written.wontOpen);
    }
    if (written.owner || held) {
      // His to answer. The draft the model wrote for him goes under the
      // notice, to send or to change (his rule, 12-02): nothing goes out
      // unless he says so.
      return escalate(category, why, {
        seen,
        ...(written.reply
          ? { draft: { text: drafted(written.reply), offeredKey: written.offeredKey } }
          : {}),
      });
    }
    if (written.hold) {
      return escalate(category, `${why}｜${written.hold}`, {
        seen,
        draft: { text: drafted(written.reply), offeredKey: written.offeredKey },
      });
    }

    const outcome = await deliver(category, written.reply, {
      reason: why,
      pageKey: written.offeredKey,
    });
    if (outcome.action === "REPLIED") {
      if (written.offeredKey) {
        // The offer is the open question now: a "yes" takes it, and is no
        // longer read as wanting the owner in person, or as "in Hong Kong".
        await markOffered(account.instagramId, senderId, written.offeredKey);
        await clearAskedHuman(account.instagramId, senderId);
        await clearAskedRegion(account.instagramId, senderId);
      }
      // What went out, which may be the reply without its "～".
      await tellOwner(why, {
        seen,
        handled: { kind: "auto", text: outcome.replyText ?? written.reply },
      });
    } else if (outcome.action === "FAILED") {
      // Nobody approved this reply, so nobody would know it never arrived.
      await tellOwner(REASON.replyNotSent, { seen });
    }
    return outcome;
  };

  // One line of the owner's script for his paid service goes out, and he is
  // told (his rule, 12-07: every turn of such a talk reaches his phone, and
  // the pause button under the notice takes the conversation from the
  // script). The phone rings for the first one: someone new is asking.
  const sendCourse = async (
    step: { text: string; stage: CourseStage; kind: CourseStepKind },
    why: string
  ): Promise<TriageOutcome> => {
    if ((await saidToday(["course"])) >= COURSE_DAILY_REPLIES) {
      return escalate("course", REASON.courseCap);
    }
    isClient = true;
    const reason = why ? `${COURSE_REASON[step.kind]}｜${why}` : COURSE_REASON[step.kind];
    const outcome = await deliver("course", step.text, { reason, exact: true });
    if (outcome.action === "REPLIED") {
      try {
        await markCourse(account.instagramId, senderId, step.stage);
        // The script's question is the open one now: a "yes" answers it, and
        // is not read as wanting the owner, as "in Hong Kong", or as taking
        // a tutorial that was offered.
        await clearAskedHuman(account.instagramId, senderId);
        await clearAskedRegion(account.instagramId, senderId);
        await clearOffered(account.instagramId, senderId);
      } catch (error) {
        console.error("[Triage] Could not keep where a talk about the service stands:", error);
      }
      await tellOwner(reason, {
        ring: step.kind === "intro",
        handled: { kind: "auto", text: step.text },
      });
    } else if (outcome.action === "FAILED") {
      // Nobody approved this line, so nobody would know it never arrived.
      await tellOwner(REASON.replyNotSent);
    }
    return outcome;
  };

  // The message, read as a step in a talk about the service. An outcome when
  // the script had a line for it or it went to the owner; "not_course" when
  // the message is about something else; "unread" when no model could say.
  // A plain yes or no to "shall we talk online?" needs no model.
  const courseTurn = async (): Promise<TriageOutcome | "not_course" | "unread"> => {
    if (!script || courseStage === "done") return "not_course";
    let read: CourseRead | null =
      courseStage !== "invited"
        ? null
        : answersYes(messageText)
          ? PLAIN_READ.yes
          : answersNo(messageText)
            ? PLAIN_READ.no
            : null;
    if (!read) {
      read = await readCourseTurn({
        stage: courseStage,
        message: messageText,
        history: await loadHistory(),
        script,
      });
      if (await overtaken()) return GAVE_WAY;
      if (!read) return "unread";
    }
    const plan = planCourseReply(courseStage, read, script);
    if (!plan) return "not_course";
    if ("owner" in plan) {
      // About the service, and the script has no line for it: his to answer.
      // What the model would say goes under the notice as a draft.
      return respond(
        "course",
        read.why ? `${REASON.courseOwner}｜${read.why}` : REASON.courseOwner,
        [],
        { hold: true }
      );
    }
    return sendCourse(plan.reply, read.why);
  };

  // Never sent a campaign, and in no talk about the service: the message is
  // read once, to see whether it opens one. If it does not, or cannot be
  // read, it is none of this app's business.
  if (outsider) {
    const turn = await courseTurn();
    return turn === "not_course" || turn === "unread" ? forget() : turn;
  }

  // The link they were sent will not open, however they say it: the owner's
  // rule (2026-12-18). The Google Docs copy of the newest link sent to them
  // goes at once, before any model reads the message, so "香港用不了 Claude"
  // or "地區不能用" is never taken for a question about Claude, and nobody
  // has to write a second time. Only while they do not have the copy yet:
  // after that, what they write is read like anything else (and "still will
  // not open" goes through linkWontOpen).
  if (!inCourse && saysLinkTrouble(messageText)) {
    const { copy } = await findCopy();
    if (copy) {
      if (!(await copySent(copy))) return giveCopy(copy, null);
      // They have it, and it still will not open: how to open it, then the
      // owner. A question ("用其他 AI 可以嗎？") is read like anything else.
      if (!ASKS_SOMETHING.test(messageText)) return linkWontOpen(REASON.docsTip);
    }
  }

  // Pictures, videos, voice notes, files. A picture the model can look at —
  // it is usually the screenshot of whatever went wrong — and the message is
  // then answered like any other the page does not settle. A video, a voice
  // note or a file it cannot open, and nobody but the owner can.
  if (hasAttachment) {
    const onlyPictures = attachmentKinds.every((kind) => kind === "image");
    const images =
      onlyPictures && mode === "full" && isAiConfigured() ? await fetchImages(imageUrls) : [];
    if (images.length === 0) {
      await notify(REASON.attachment);
      return record("attachment", "ESCALATED", { reason: REASON.attachment });
    }
    return respond("attachment", REASON.picture, images);
  }

  // We asked "do you want the owner?" — a plain yes or no answers that question.
  if (askedHuman) {
    if (answersYes(messageText) || asksForHuman(messageText)) {
      return handOff(REASON.wantsHumanYes);
    }
    if (answersNo(messageText)) {
      await clearAskedHuman(account.instagramId, senderId);
      return sayOnce("no_problem", "no_problem", REASON.declinedHuman);
    }
  }

  // Whether a model may be asked to read an answer the lists of ways to say
  // yes and no do not settle (see answer.ts).
  const canReadAnswer =
    (mode === "full" || mode === "dry_run") &&
    isAiConfigured() &&
    messageText.trim().length <= ANSWER_READ_MAX_CHARS;

  // We asked "are you in Hong Kong?", because their link would not open
  // (see region.ts). There: the Google Docs copy of their page. Not there:
  // the link again, as before. Anything else leaves the question open, and
  // the message is handled like any other.
  if (askedRegion) {
    // Macau, mainland China: answered, and neither a yes nor a no. His.
    if (saysInMacauOrMainland(messageText)) {
      await clearAskedRegion(account.instagramId, senderId);
      return sendDocs(REASON.inHongKong);
    }
    let answer: "yes" | "no" | "other" = saysNotInHongKong(messageText)
      ? "no"
      : saysInHongKong(messageText) || answersYes(messageText)
        ? "yes"
        : answersNo(messageText)
          ? "no"
          : "other";
    if (answer === "other" && canReadAnswer) {
      const read = await readAnswer({
        question: CANNED_REPLIES.ask_region,
        message: messageText,
        history: await loadHistory(),
      });
      if (await overtaken()) return GAVE_WAY;
      answer = read.answer;
    }
    if (answer !== "other") {
      await clearAskedRegion(account.instagramId, senderId);
      return answer === "yes"
        ? sendDocs(REASON.inHongKong)
        : resendLink("missing_link", REASON.notInHongKong);
    }
  }

  // A tutorial was offered: the quota one, or one of the owner's that fits
  // what the person asked about. A yes takes it — and so does "I followed"
  // from someone who was asked to follow first. A no closes the offer and the
  // message is handled like any other. The lists settle the plain answers;
  // the model reads the rest, because no list holds every way of saying yes:
  // on 2026-11-30 "好的。麻烦你了" was not on it, nothing was sent, and the
  // reply that went out instead said the link was coming.
  const offered = await getOffered(account.instagramId, senderId);
  if (offered) {
    let takesIt =
      canned === "followed" ||
      answersYes(messageText) ||
      (messageText.trim().length <= OFFER_ANSWER_MAX_CHARS &&
        !/[?？]/.test(messageText) &&
        !NEGATES.test(messageText) &&
        TAKES_OFFER.test(messageText));
    let declines = !takesIt && answersNo(messageText);
    // Whether the same message says something else that still needs a reply.
    let more = false;
    if (!takesIt && !declines && canReadAnswer) {
      const read = await readAnswer({
        question: await offerQuestion(offered),
        message: messageText,
        history: await loadHistory(),
      });
      if (await overtaken()) return GAVE_WAY;
      takesIt = read.answer === "yes";
      declines = read.answer === "no";
      more = read.more;
    }
    if (takesIt) {
      await clearOffered(account.instagramId, senderId);
      if (offered === "quota") {
        const campaignId = await findCampaignForPage(QUOTA_TUTORIAL_PAGE_KEY);
        if (!campaignId) return escalate("quota", REASON.noCampaign);
        const outcome = await sendCampaign(
          "quota",
          campaignId,
          TUTORIAL_MARK,
          REASON.offerTaken,
          null,
          true
        );
        // The rest of what they wrote is the owner's to answer.
        if (more && outcome.action === "REPLIED") await notify(REASON.offerTakenMore);
        return outcome;
      }
      const campaignId = await findCampaignForPage(offered);
      if (!campaignId) return escalate("tutorial", REASON.noCampaign);
      const outcome = await sendCampaign(
        "tutorial",
        campaignId,
        OFFERED_MARK,
        REASON.tutorialTaken,
        offered,
        true
      );
      // The owner asked to hear about everything to do with tutorials. When
      // the message says more than yes, the rest is his to answer.
      if (outcome.action === "REPLIED") {
        if (more) await notify(REASON.tutorialTakenMore);
        else {
          await tellOwner(REASON.tutorialTaken, {
            handled: { kind: "did", text: DID.tutorialSent },
          });
        }
      }
      return outcome;
    }
    if (declines) await clearOffered(account.instagramId, senderId);
  }

  if (asksIfAutomated(messageText)) {
    // Asked again a moment later: it has been answered.
    if (await disclosedJustNow()) {
      return record("asks_if_ai", "IGNORED", { reason: REASON.disclosedJustNow });
    }
    return disclose(REASON.askedIfAi);
  }
  if (asksForHuman(messageText)) return handOff(REASON.wantsHuman);

  // In a talk about the owner's paid service, or a message that may open one
  // (course.ts). A step that could not be read in the middle of such a talk
  // is his; anything that is not about the service goes on as usual.
  if (script && (inCourse || asksAboutCourse(messageText))) {
    const turn = await courseTurn();
    if (turn === "unread") {
      if (inCourse && courseStage !== "done") return escalate("course", REASON.courseUnread);
    } else if (turn !== "not_course") {
      return turn;
    }
  }
  // Someone who was never sent a campaign, here because of that talk. What
  // else they write is not answered by itself: a thank-you gets the usual
  // line, anything more a draft for the owner.
  if (stranger) {
    if (canned === "no_problem" || canned === "thanks" || canned === "ack") {
      return courtesy(canned);
    }
    return respond("course", REASON.courseOther, [], { hold: true });
  }

  // "It never came": sent again, unless they are in Hong Kong, where the link
  // would not open anyway (cannotGetLink).
  if (canned === "missing_link") return cannotGetLink(REASON.missingLink);
  // Someone who types that they followed is waiting for the link the button
  // would have sent: the owner's rule (11-25) is to send it, not to explain
  // the button. Someone who has said they are in Hong Kong gets the copy
  // that opens there.
  if (canned === "followed") {
    return cannotGetLink(REASON.followedTyped, null, false, "followed");
  }
  // A bare "可以" or 👍 is nearly always the answer to "does that make sense?",
  // so it closes the same way as "no questions". Said once: if the line has
  // already gone out, the acknowledgement of it is left alone.
  if (canned === "ack") return courtesy("ack", REASON.ack);
  if (canned === "stuck") return askWhereStuck();
  if (canned) return courtesy(canned);

  // Not one of the fixed cases. The model only runs where its verdict could be
  // used (full) or reviewed (dry_run); in canned mode this goes to the owner.
  let escalationReason: string = REASON.notCanned;
  let modelFailed = false;
  if (mode === "full" || mode === "dry_run") {
    if (!isAiConfigured()) {
      escalationReason = REASON.aiNotConfigured;
    } else {
      try {
        const [pages, history] = await Promise.all([loadPages(), loadHistory()]);
        const verdict = await answerFromPages(
          messageText,
          pages.map((p) => ({ title: p.title, content: p.content })),
          asked,
          history
        );
        if (await overtaken()) return GAVE_WAY;
        // For everything but an answer the model only picks the kind; the
        // text that goes out is ours.
        switch (verdict.category) {
          case "page_question":
            return deliver("page_question", verdict.answer, {
              pageKey: pages[0]?.key ?? null,
              reason: verdict.reason,
            });
          case "missing_link":
            return cannotGetLink(verdict.reason || REASON.missingLink);
          case "quota":
            return offerTutorial(verdict.reason);
          case "tutorial":
            // Answered with an offer of the tutorial he has made on it, if he
            // has one; he hears of every one of these (his rule, 11-26).
            return respond(
              "tutorial",
              verdict.reason ? `問教學的事：${verdict.reason}` : REASON.tutorial
            );
          case "no_question":
          case "thanks": {
            if (isPlainSignOff(messageText)) {
              return courtesy(
                verdict.category === "no_question" ? "no_problem" : "thanks",
                verdict.reason
              );
            }
            escalationReason = REASON.signOffUnsure;
            break;
          }
          case "stuck":
            return askWhereStuck(verdict.reason);
          case "where_to_start":
            return sayOnce("where_to_start", "where_to_start", verdict.reason);
          case "device":
            return sayOnce("use_computer", "use_computer", verdict.reason);
          case "asks_if_ai": {
            const justSaid = await disclosedJustNow();
            // A long message that also asks this has more in it; the owner reads it.
            if (isShort(messageText) && !justSaid) {
              const outcome = await disclose(verdict.reason || REASON.askedIfAi);
              // "Are you an AI? And teach me to edit video": the honest answer
              // goes out either way, and the owner hears about the rest.
              if (verdict.more && outcome.action !== "MERGED") {
                await notify(verdict.reason || REASON.askedIfAi);
              }
              return outcome;
            }
            // Asked again a moment later, and nothing else: it has been answered.
            if (justSaid && isShort(messageText) && !verdict.more) {
              return record("asks_if_ai", "IGNORED", { reason: REASON.disclosedJustNow });
            }
            // Whatever else the message asks is the owner's to answer.
            escalationReason = verdict.reason;
            break;
          }
          case "wants_human":
            return handOff(verdict.reason || REASON.wantsHuman);
          case "auto_reply":
            return record("auto_reply", "IGNORED", {
              reason: verdict.reason || REASON.autoReply,
            });
          default:
            escalationReason = verdict.reason;
        }
      } catch (error) {
        // The model's error text names the model and status only (see ai.ts).
        escalationReason =
          error instanceof Error ? error.message.slice(0, 200) : REASON.aiFailed;
        modelFailed = true;
      }
    }
  }

  // Everything else. A model that has just failed is not asked again: the
  // owner hears about the message as it is.
  if (modelFailed) return escalate("other", escalationReason);
  return respond("other", escalationReason);
}

type PageSource = {
  automation: {
    keywords: string[];
    trackedLinks: { destinationUrl: string }[];
  };
};

// `priorLogs` holds the last three messages sent to someone; the pages they
// may be asking about go further back than that.
const PRIOR_LOG_LIMIT = 3;
const PAGE_SOURCE_LIMIT = 12;
const PAGES_PER_SENDER = 4;

/**
 * The campaigns whose pages this sender holds, newest first. Someone who
 * commented under four posts in one evening and asks next day whether "these
 * four plugins" cost anything means a page they were sent, and it was not
 * one of the last three (12-28): the answer was on a page nobody looked at,
 * and they were asked which video they meant. Only looked up for someone who
 * was sent that many; never allowed to keep a message from being handled.
 */
async function loadPageSources(
  accountId: string,
  senderId: string,
  priorLogs: PageSource[]
): Promise<PageSource[]> {
  if (priorLogs.length < PRIOR_LOG_LIMIT) return priorLogs;
  try {
    const more = await prisma.dmLog.findMany({
      where: {
        instagramAccountId: accountId,
        commenterId: senderId,
        status: "SENT",
        dmSentAt: { gte: new Date(Date.now() - getEligibleDays() * DAY_MS) },
      },
      orderBy: { dmSentAt: "desc" },
      take: PAGE_SOURCE_LIMIT,
      select: {
        automation: {
          select: { keywords: true, trackedLinks: { select: { destinationUrl: true } } },
        },
      },
    });
    return Array.isArray(more) && more.length > priorLogs.length ? more : priorLogs;
  } catch (error) {
    console.error("[Triage] Could not look further back for pages:", error);
    return priorLogs;
  }
}

/**
 * The pages this sender was most likely sent, newest campaign first. A page
 * is matched by its URL (the campaign's tracked link) and, failing that, by
 * the campaign keyword.
 */
export async function findPagesForSender(accountId: string, priorLogs: PageSource[]) {
  const urls = new Set<string>();
  const keywords = new Set<string>();
  for (const log of priorLogs) {
    for (const link of log.automation.trackedLinks) {
      if (link.destinationUrl) urls.add(link.destinationUrl);
    }
    for (const keyword of log.automation.keywords) keywords.add(keyword);
  }
  if (urls.size === 0 && keywords.size === 0) return [];

  const candidates = await prisma.triagePage.findMany({
    where: {
      instagramAccountId: accountId,
      OR: [
        { url: { in: [...urls] } },
        { keywords: { hasSome: [...keywords] } },
      ],
    },
    take: 24,
    select: { key: true, title: true, content: true, url: true, keywords: true },
  });

  // Rank by the most recent campaign that points at the page. A URL match is
  // exact; a keyword match can be shared by several pages, so it ranks behind
  // any URL match from the same campaign.
  const rank = (page: { url: string | null; keywords: string[] }) => {
    for (let i = 0; i < priorLogs.length; i++) {
      const { trackedLinks, keywords: campaignKeywords } = priorLogs[i].automation;
      if (trackedLinks.some((l) => l.destinationUrl === page.url)) return i * 2;
      if (campaignKeywords.some((k) => page.keywords.includes(k))) return i * 2 + 1;
    }
    return priorLogs.length * 2;
  };
  // The two newest, as ever, for someone sent a campaign or two; up to four
  // for someone sent many.
  const limit = priorLogs.length > PRIOR_LOG_LIMIT ? PAGES_PER_SENDER : 2;
  return candidates.sort((x, y) => rank(x) - rank(y)).slice(0, limit);
}
