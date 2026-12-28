import { getRedisConnection } from "@/lib/queue/client";
import {
  ASKED_HUMAN_SECONDS,
  ASKED_REGION_SECONDS,
  ATTACHMENT_MAX_IMAGES,
  ATTACHMENT_URL_SECONDS,
  BOT_ACTIVITY_SECONDS,
  CLIENT_SECONDS,
  COURSE_SECONDS,
  EDIT_PROMPT_SECONDS,
  HANDOFF_QUIET_SECONDS,
  NOTICE_THREAD_SECONDS,
  NOTIFY_COOLDOWN_SECONDS,
  OFFER_SECONDS,
  OWNER_QUIET_SECONDS,
  PAUSE_SECONDS,
  RESCUE_ONCE_SECONDS,
  RESEND_ONCE_SECONDS,
  TEXT_PROMPT_SECONDS,
} from "@/lib/triage/config";

/**
 * Short-lived per-conversation markers, kept in Redis.
 *
 * The problem they solve: Instagram echoes every message the account sends,
 * and an echo looks the same whether the worker sent it or the owner typed it
 * in the app. Triage must go quiet when the owner is talking to someone, so it
 * has to tell the two apart.
 *
 * The worker marks a conversation as "bot is active" whenever it is about to
 * send that user something. An echo that arrives while the marker is alive is
 * the bot's own; any other echo is the owner replying by hand.
 *
 * The marker is tied to sending, not to handling a message: when triage hands
 * a question to the owner it sends nothing, so the owner's answer a minute
 * later is correctly seen as theirs.
 */

const botKey = (accountId: string, userId: string) =>
  `triage:bot:${accountId}:${userId}`;
const ownerKey = (accountId: string, userId: string) =>
  `triage:owner:${accountId}:${userId}`;
const notifyKey = (accountId: string, userId: string) =>
  `triage:notified:${accountId}:${userId}`;
const lastOwnerReplyKey = (accountId: string) => `triage:owner:last:${accountId}`;

const LAST_OWNER_REPLY_TTL_SECONDS = 7 * 24 * 60 * 60;

export async function markBotActivity(
  accountId: string,
  userId: string
): Promise<void> {
  await getRedisConnection().set(
    botKey(accountId, userId),
    String(Date.now()),
    "EX",
    BOT_ACTIVITY_SECONDS
  );
}

/**
 * Record an echo. Returns true when it was treated as a manual owner reply.
 */
export async function recordEcho(
  accountId: string,
  userId: string
): Promise<boolean> {
  const redis = getRedisConnection();
  if (await redis.exists(botKey(accountId, userId))) return false;
  await redis.set(
    ownerKey(accountId, userId),
    String(Date.now()),
    "EX",
    OWNER_QUIET_SECONDS
  );
  await redis.set(
    lastOwnerReplyKey(accountId),
    new Date().toISOString(),
    "EX",
    LAST_OWNER_REPLY_TTL_SECONDS
  );
  return true;
}

/**
 * When a hand-typed reply from the owner was last noticed on this account, or
 * null. Shown on the Settings page: it is the direct evidence that the "owner
 * is replying, stay out" guard can see the owner's messages at all.
 */
export async function getLastOwnerReplyAt(
  accountId: string
): Promise<string | null> {
  return getRedisConnection().get(lastOwnerReplyKey(accountId));
}

export async function ownerRepliedRecently(
  accountId: string,
  userId: string
): Promise<boolean> {
  return (await getRedisConnection().exists(ownerKey(accountId, userId))) === 1;
}

const repliesKey = (accountId: string) => `triage:tilde:${accountId}`;

/**
 * Count the reply about to go out, and say which one it is. The replies of an
 * account are counted across everyone it replies to, because that is how the
 * owner sees them arrive; what the count decides is in reply-text.ts
 * (voiceTurn): which reply may keep its "～", and which its "哦".
 */
export async function takeReplyNumber(accountId: string): Promise<number> {
  return getRedisConnection().incr(repliesKey(accountId));
}

const askedHumanKey = (accountId: string, userId: string) =>
  `triage:asked-human:${accountId}:${userId}`;
const handoffKey = (accountId: string, userId: string) =>
  `triage:handoff:${accountId}:${userId}`;

/**
 * The sender was just asked "do you want the owner in person?". Their next
 * short "yes" or "no" is an answer to that, not an ordinary acknowledgement.
 */
export async function markAskedHuman(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().set(
    askedHumanKey(accountId, userId),
    String(Date.now()),
    "EX",
    ASKED_HUMAN_SECONDS
  );
}

export async function wasAskedHuman(accountId: string, userId: string): Promise<boolean> {
  return (await getRedisConnection().exists(askedHumanKey(accountId, userId))) === 1;
}

export async function clearAskedHuman(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().del(askedHumanKey(accountId, userId));
}

const askedRegionKey = (accountId: string, userId: string) =>
  `triage:asked-region:${accountId}:${userId}`;

/**
 * The sender was just asked "are you in Hong Kong?", because their link
 * would not open. Their next yes or no answers that (see region.ts).
 */
export async function markAskedRegion(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().set(
    askedRegionKey(accountId, userId),
    String(Date.now()),
    "EX",
    ASKED_REGION_SECONDS
  );
}

export async function wasAskedRegion(accountId: string, userId: string): Promise<boolean> {
  return (await getRedisConnection().exists(askedRegionKey(accountId, userId))) === 1;
}

export async function clearAskedRegion(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().del(askedRegionKey(accountId, userId));
}

const offerKey = (accountId: string, userId: string) =>
  `triage:offer:${accountId}:${userId}`;

/**
 * The sender was just offered something ("shall I send you the link?"). Their
 * next short "yes" takes the offer up; `what` says which offer it was.
 */
export async function markOffered(
  accountId: string,
  userId: string,
  what: string
): Promise<void> {
  await getRedisConnection().set(offerKey(accountId, userId), what, "EX", OFFER_SECONDS);
}

/** The offer still open for this sender, or null. */
export async function getOffered(accountId: string, userId: string): Promise<string | null> {
  return getRedisConnection().get(offerKey(accountId, userId));
}

export async function clearOffered(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().del(offerKey(accountId, userId));
}

const courseKey = (accountId: string, userId: string) =>
  `triage:course:${accountId}:${userId}`;

/**
 * Where a conversation about the owner's paid service stands (course.ts):
 *   intro    what the service is was said, and their line of business asked
 *   invited  what could help them was said, and a call online proposed
 *   form     the booking form was sent
 *   done     they booked, or said no
 */
export const COURSE_STAGES = ["intro", "invited", "form", "done"] as const;
export type CourseStage = (typeof COURSE_STAGES)[number];

/** The step just taken with this person. Kept for a week from each step. */
export async function markCourse(
  accountId: string,
  userId: string,
  stage: CourseStage
): Promise<void> {
  await getRedisConnection().set(courseKey(accountId, userId), stage, "EX", COURSE_SECONDS);
}

/** The step the conversation with this person is at, or null when there is none. */
export async function getCourse(accountId: string, userId: string): Promise<CourseStage | null> {
  const stage = await getRedisConnection().get(courseKey(accountId, userId));
  return COURSE_STAGES.includes(stage as CourseStage) ? (stage as CourseStage) : null;
}

const resendKey = (accountId: string, userId: string, automationId: string) =>
  `triage:resend:${accountId}:${userId}:${automationId}`;

/**
 * Claim the one automatic re-send of a campaign's link to this person. False
 * means it was already re-sent today: saying "I never got it" a second time
 * means the re-send did not work, and that is the owner's to look at.
 */
export async function claimResend(
  accountId: string,
  userId: string,
  automationId: string
): Promise<boolean> {
  const result = await getRedisConnection().set(
    resendKey(accountId, userId, automationId),
    "1",
    "EX",
    RESEND_ONCE_SECONDS,
    "NX"
  );
  return result === "OK";
}

/**
 * Give the re-send back: what went out was the request to follow first, not
 * the link, so the person's next "I followed" must still be able to get it.
 */
export async function releaseResend(
  accountId: string,
  userId: string,
  automationId: string
): Promise<void> {
  await getRedisConnection().del(resendKey(accountId, userId, automationId));
}

const textPromptKey = (accountId: string, userId: string) =>
  `triage:textprompt:${accountId}:${userId}`;

/**
 * The campaign whose follow prompt this person was sent as words, with no
 * button to tap: their "已追蹤" is the tap. Forgotten once the link is sent.
 */
export async function markTextPrompt(
  accountId: string,
  userId: string,
  automationId: string
): Promise<void> {
  await getRedisConnection().set(
    textPromptKey(accountId, userId),
    automationId,
    "EX",
    TEXT_PROMPT_SECONDS
  );
}

export async function getTextPrompt(
  accountId: string,
  userId: string
): Promise<string | null> {
  return getRedisConnection().get(textPromptKey(accountId, userId));
}

export async function clearTextPrompt(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().del(textPromptKey(accountId, userId));
}

const waitingKey = (accountId: string, userId: string) =>
  `triage:waiting:${accountId}:${userId}`;
const WAITING_MAX = 8;

const readWaiting = async (key: string): Promise<string[]> =>
  ((await getRedisConnection().get(key)) ?? "").split(",").filter(Boolean);

/**
 * A campaign this person asked for and holds no link to: asked in words to
 * follow first, or sent a message that never went through. Someone who
 * commented under three posts is waiting for three links, and says "已追蹤"
 * once: that answer, or a tap, brings every one of them (see processPostback).
 */
export async function addWaiting(
  accountId: string,
  userId: string,
  automationId: string
): Promise<void> {
  const key = waitingKey(accountId, userId);
  const held = await readWaiting(key);
  const next = [automationId, ...held.filter((id) => id !== automationId)].slice(0, WAITING_MAX);
  await getRedisConnection().set(key, next.join(","), "EX", TEXT_PROMPT_SECONDS);
}

/** The campaigns still waited for, the one asked for last first. */
export async function listWaiting(accountId: string, userId: string): Promise<string[]> {
  return readWaiting(waitingKey(accountId, userId));
}

export async function dropWaiting(
  accountId: string,
  userId: string,
  automationId: string
): Promise<void> {
  const key = waitingKey(accountId, userId);
  const held = await readWaiting(key);
  const next = held.filter((id) => id !== automationId);
  if (next.length === held.length) return;
  if (next.length === 0) await getRedisConnection().del(key);
  else await getRedisConnection().set(key, next.join(","), "EX", TEXT_PROMPT_SECONDS);
}

const redirectKey = (accountId: string, userId: string, tapped: string) =>
  `triage:redirect:${accountId}:${userId}:${tapped}`;
const REDIRECT_SECONDS = 15 * 60;

/**
 * A tap on an older campaign's button was answered with a newer campaign.
 * Kept a short while, so that a second tap on the same button, by someone
 * who taps twice, brings the same thing and not the old campaign.
 */
export async function markRedirect(
  accountId: string,
  userId: string,
  tapped: string,
  sent: string
): Promise<void> {
  await getRedisConnection().set(redirectKey(accountId, userId, tapped), sent, "EX", REDIRECT_SECONDS);
}

export async function getRedirect(
  accountId: string,
  userId: string,
  tapped: string
): Promise<string | null> {
  return getRedisConnection().get(redirectKey(accountId, userId, tapped));
}

// 2026-12-28: after a burst of links written out in words, Instagram answered
// every such message "we limit how often you can post" (368), and went on
// taking the same links on a button card. For this long after such an answer,
// links go out on the card.
const TEXT_LINK_LIMIT_SECONDS = 12 * 60 * 60;
const textLinkLimitKey = (accountId: string) => `triage:textlink:limited:${accountId}`;

/** Notes the refusal. True when it is news: nothing was noted before. */
export async function markTextLinkLimited(accountId: string): Promise<boolean> {
  const redis = getRedisConnection();
  const key = textLinkLimitKey(accountId);
  const first = await redis.set(key, "1", "EX", TEXT_LINK_LIMIT_SECONDS, "NX");
  if (first !== "OK") await redis.set(key, "1", "EX", TEXT_LINK_LIMIT_SECONDS);
  return first === "OK";
}

export async function isTextLinkLimited(accountId: string): Promise<boolean> {
  return (await getRedisConnection().get(textLinkLimitKey(accountId))) !== null;
}

const rescueDoneKey = (dmLogId: string) => `triage:rescue:done:${dmLogId}`;
const rescueStopKey = (accountId: string) => `triage:rescue:stopped:${accountId}`;
const rescueSkipKey = (accountId: string) => `triage:rescue:skips:${accountId}`;

/** True the first time only: a rescue reply is never posted twice for a row. */
export async function claimRescue(dmLogId: string): Promise<boolean> {
  const result = await getRedisConnection().set(
    rescueDoneKey(dmLogId),
    "1",
    "EX",
    RESCUE_ONCE_SECONDS,
    "NX"
  );
  return result === "OK";
}

/** Call off every rescue reply still waiting for this account. */
export async function stopRescue(accountId: string): Promise<void> {
  await getRedisConnection().set(rescueStopKey(accountId), "1", "EX", RESCUE_ONCE_SECONDS);
}

export async function isRescueStopped(accountId: string): Promise<boolean> {
  return (await getRedisConnection().get(rescueStopKey(accountId))) !== null;
}

/** Count a rescue reply that could not be posted; returns the count so far. */
export async function countRescueSkip(accountId: string): Promise<number> {
  const redis = getRedisConnection();
  const count = await redis.incr(rescueSkipKey(accountId));
  await redis.expire(rescueSkipKey(accountId), RESCUE_ONCE_SECONDS);
  return count;
}

const attachmentKey = (logId: string) => `triage:attachment:${logId}`;

/**
 * Where the pictures of a claimed message can be fetched, kept until its turn
 * comes. The addresses are signed and short-lived, and are kept here, for
 * minutes, rather than in the database.
 */
export async function saveAttachmentUrls(logId: string, urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  await getRedisConnection().set(
    attachmentKey(logId),
    JSON.stringify(urls.slice(0, ATTACHMENT_MAX_IMAGES)),
    "EX",
    ATTACHMENT_URL_SECONDS
  );
}

/** The addresses kept for a message; none when there were none or they have aged out. */
export async function getAttachmentUrls(logId: string): Promise<string[]> {
  const raw = await getRedisConnection().get(attachmentKey(logId));
  if (!raw) return [];
  try {
    const urls: unknown = JSON.parse(raw);
    return Array.isArray(urls)
      ? urls.filter((url): url is string => typeof url === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * The sender asked for the owner in person and the owner was told. Until the
 * mark expires nothing automatic is sent to them: the conversation is the
 * owner's now.
 */
export async function markHandoff(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().set(
    handoffKey(accountId, userId),
    String(Date.now()),
    "EX",
    HANDOFF_QUIET_SECONDS
  );
}

export async function handedOffRecently(accountId: string, userId: string): Promise<boolean> {
  return (await getRedisConnection().exists(handoffKey(accountId, userId))) === 1;
}

const pausedKey = (accountId: string, userId: string) =>
  `triage:paused:${accountId}:${userId}`;

/**
 * The owner pressed "暫停 AI 回覆" under this person's notice. Nothing
 * automatic is sent to them until he presses "繼續 AI 回覆" (resumeAutomatic).
 */
export async function markPaused(accountId: string, userId: string): Promise<void> {
  await getRedisConnection().set(
    pausedKey(accountId, userId),
    String(Date.now()),
    "EX",
    PAUSE_SECONDS
  );
}

export async function isPaused(accountId: string, userId: string): Promise<boolean> {
  return (await getRedisConnection().exists(pausedKey(accountId, userId))) === 1;
}

/**
 * Whether nothing automatic is sent to this person right now, whatever the
 * reason: paused from the notice, answered by hand in the last day, or asked
 * for the owner. It decides which of the two buttons a notice shows.
 */
export async function isQuietFor(accountId: string, userId: string): Promise<boolean> {
  const redis = getRedisConnection();
  const [paused, ownerActive, handedOff] = await Promise.all([
    redis.exists(pausedKey(accountId, userId)),
    redis.exists(ownerKey(accountId, userId)),
    redis.exists(handoffKey(accountId, userId)),
  ]);
  return paused === 1 || ownerActive === 1 || handedOff === 1;
}

/**
 * Hand the conversation back to the automatic replies: every reason to stay
 * quiet for this person is taken away. Returns when the owner's last
 * hand-typed reply to them was seen, in ms, or null when none is on record —
 * what came before it he has answered himself (see held-back.ts).
 */
export async function resumeAutomatic(
  accountId: string,
  userId: string
): Promise<number | null> {
  const redis = getRedisConnection();
  const repliedAt = Number(await redis.get(ownerKey(accountId, userId)));
  await redis.del(pausedKey(accountId, userId));
  await redis.del(ownerKey(accountId, userId));
  await redis.del(handoffKey(accountId, userId));
  return Number.isFinite(repliedAt) && repliedAt > 0 ? repliedAt : null;
}

const noticeKey = (accountId: string, userId: string) =>
  `triage:notice:${accountId}:${userId}`;

export interface NoticeLine {
  /** When the sender's message arrived (or the owner's reply went out), in ms. */
  at: number;
  text: string;
  /**
   * Unset for a message from the sender. "out" is a reply the owner sent from
   * the notice; "failed" is one Instagram did not accept. "auto" is a reply
   * the model wrote and sent by itself, "did" is something done without
   * words (a link sent again), and "saw" is what a picture showed. "paused"
   * and "resumed" are the owner's own taps on the button under the notice;
   * their text is empty.
   */
  kind?: "out" | "failed" | "auto" | "did" | "saw" | "paused" | "resumed";
}

/** A reply written for the owner to approve: which log row holds it, and its text. */
export interface NoticeDraft {
  logId: string;
  text: string;
  /** When the message it answers arrived, in ms: the newest draft is the one shown. */
  at: number;
}

/**
 * The one notice in the owner's chat that carries a person's messages: which
 * Telegram message it is, what it shows, and when the phone last rang for it.
 */
export interface NoticeThread {
  messageId: number;
  startedAt: number;
  pingedAt: number;
  lines: NoticeLine[];
  /** Kept so the notice can be redrawn later without looking the person up. */
  senderName?: string | null;
  /** The draft waiting for the owner's decision, if there is one. */
  draft?: NoticeDraft | null;
  /**
   * The newest log row of this person: what the pause button under the notice
   * carries, so that a tap is known to be about them. Without it the notice
   * has no such button.
   */
  logId?: string | null;
  /** The person asked about the owner's paid service: the notice stands out. */
  client?: boolean;
}

export async function getNoticeThread(
  accountId: string,
  userId: string
): Promise<NoticeThread | null> {
  const raw = await getRedisConnection().get(noticeKey(accountId, userId));
  if (!raw) return null;
  try {
    const thread = JSON.parse(raw) as NoticeThread;
    return typeof thread.messageId === "number" && Array.isArray(thread.lines) ? thread : null;
  } catch {
    return null;
  }
}

/**
 * Save the notice. It lives for a day from its first line, not from its last:
 * a person who writes every few hours still gets a fresh notice the next day.
 */
export async function saveNoticeThread(
  accountId: string,
  userId: string,
  thread: NoticeThread
): Promise<void> {
  const remaining = Math.ceil(
    (thread.startedAt + NOTICE_THREAD_SECONDS * 1000 - Date.now()) / 1000
  );
  await getRedisConnection().set(
    noticeKey(accountId, userId),
    JSON.stringify(thread),
    "EX",
    Math.max(remaining, 60)
  );
}

const clientKey = (accountId: string, userId: string) =>
  `triage:client:${accountId}:${userId}`;

/**
 * Someone who asked about the owner's paid service. Kept apart from the
 * notice, which starts afresh every day: the next day's notice is still a
 * client's, and takes the place of the one pinned before it.
 */
export interface ClientMark {
  /** When they last asked about the service, in ms. */
  askedAt: number;
  /** The notice of theirs that is pinned in the owner's chat, if one is. */
  pinned: number | null;
}

export async function getClientMark(
  accountId: string,
  userId: string
): Promise<ClientMark | null> {
  const raw = await getRedisConnection().get(clientKey(accountId, userId));
  if (!raw) return null;
  try {
    const mark = JSON.parse(raw) as ClientMark;
    return typeof mark.askedAt === "number" ? mark : null;
  } catch {
    return null;
  }
}

export async function saveClientMark(
  accountId: string,
  userId: string,
  mark: ClientMark
): Promise<void> {
  const remaining = Math.ceil((mark.askedAt + CLIENT_SECONDS * 1000 - Date.now()) / 1000);
  await getRedisConnection().set(
    clientKey(accountId, userId),
    JSON.stringify(mark),
    "EX",
    Math.max(remaining, 60)
  );
}

const editPromptKey = (chatId: string, messageId: number) =>
  `triage:tg:prompt:${chatId}:${messageId}`;

/**
 * "Reply to this message with your own wording": the message the owner was
 * asked to reply to, and which draft their reply replaces.
 */
export interface EditPrompt {
  logId: string;
  /** The notice whose button was pressed, so its buttons can be cleared. */
  noticeMessageId: number | null;
}

export async function saveEditPrompt(
  chatId: string,
  promptMessageId: number,
  prompt: EditPrompt
): Promise<void> {
  await getRedisConnection().set(
    editPromptKey(chatId, promptMessageId),
    JSON.stringify(prompt),
    "EX",
    EDIT_PROMPT_SECONDS
  );
}

export async function getEditPrompt(
  chatId: string,
  promptMessageId: number
): Promise<EditPrompt | null> {
  const raw = await getRedisConnection().get(editPromptKey(chatId, promptMessageId));
  if (!raw) return null;
  try {
    const prompt = JSON.parse(raw) as EditPrompt;
    return typeof prompt.logId === "string" && prompt.logId ? prompt : null;
  } catch {
    return null;
  }
}

const POLLER_KEY = "triage:tg:poller";

/**
 * Only one process may read the bot's updates: Telegram hands each update to
 * a single reader, and two readers cut each other off. True means this process
 * holds (or just renewed) the right; false means another one does.
 */
export async function holdUpdatesPoller(
  instanceId: string,
  ttlSeconds: number
): Promise<boolean> {
  const redis = getRedisConnection();
  if ((await redis.set(POLLER_KEY, instanceId, "EX", ttlSeconds, "NX")) === "OK") return true;
  if ((await redis.get(POLLER_KEY)) !== instanceId) return false;
  await redis.set(POLLER_KEY, instanceId, "EX", ttlSeconds);
  return true;
}

/** Give the right up at shutdown, so the next process need not wait it out. */
export async function releaseUpdatesPoller(instanceId: string): Promise<void> {
  const redis = getRedisConnection();
  if ((await redis.get(POLLER_KEY)) === instanceId) await redis.del(POLLER_KEY);
}

/**
 * Claim the right to notify the owner about this person. False means a notice
 * already went out inside the cooldown, so this one should be skipped. Used
 * for the webhook channel; Telegram stacks instead (see notify.ts).
 */
export async function claimNotifySlot(
  accountId: string,
  userId: string
): Promise<boolean> {
  const result = await getRedisConnection().set(
    notifyKey(accountId, userId),
    "1",
    "EX",
    NOTIFY_COOLDOWN_SECONDS,
    "NX"
  );
  return result === "OK";
}

/**
 * What the worker is able to do, published by the worker itself on every
 * heartbeat. The page-answer model and the notification channel are configured
 * in the worker's environment, which the web app cannot see; this is how the
 * Settings page can still tell the owner whether each one is ready.
 */
/**
 *   ok            the model's provider accepted the key and knows the model
 *   bad_key       the key is refused: every call fails until it is replaced
 *   bad_model     the model name is not one the key can use
 *   failed        could not be checked just now (network, provider unwell)
 *   unchecked     a model is set that has no check (Groq)
 *   unconfigured  no model is set
 */
export type AiCheck = "ok" | "bad_key" | "bad_model" | "failed" | "unchecked" | "unconfigured";

const aiAlertKey = (what: string) => `triage:ai:alert:${what}`;
const AI_ALERT_SECONDS = 6 * 60 * 60;

/**
 * Claim the one message that tells the owner a model setting is refused.
 * False means they were told about this very setting in the last six hours.
 */
export async function claimAiAlert(what: string): Promise<boolean> {
  const result = await getRedisConnection().set(
    aiAlertKey(what),
    "1",
    "EX",
    AI_ALERT_SECONDS,
    "NX"
  );
  return result === "OK";
}

export interface WorkerCapabilities {
  ai: boolean;
  /** Which model answers, e.g. "Claude（claude-opus-5-5）". Unset on older workers. */
  aiModel?: string | null;
  /** Whether that model was actually proven to answer. Unset on older workers. */
  aiCheck?: AiCheck;
  notify: boolean;
  /** Whether the notification channel was actually proven to deliver. */
  notifyCheck?: NotifyCheck;
  /**
   * Whether this worker is hearing the buttons under a notice. Unset on a
   * worker older than the buttons.
   */
  replyButtons?: boolean;
  checkedAt: string;
}

/**
 *   ok            the test message reached the owner
 *   failed        the test message was rejected; it is retried after a pause
 *   pending       a test message is being sent right now
 *   unchecked     a channel is set that has no test (the generic webhook)
 *   unconfigured  no channel is set
 */
export type NotifyCheck = "ok" | "failed" | "pending" | "unchecked" | "unconfigured";

const helloKey = (fingerprint: string) => `triage:notify:hello:${fingerprint}`;
const HELLO_OK_TTL_SECONDS = 400 * 24 * 60 * 60;
const HELLO_RETRY_SECONDS = 10 * 60;
const HELLO_PENDING_SECONDS = 2 * 60;

/**
 * Claim the one test message for this notification configuration. True means
 * the caller should send it now; false means it was already sent, is being
 * sent, or failed recently and is waiting to be retried.
 */
export async function claimNotifyHello(fingerprint: string): Promise<boolean> {
  const result = await getRedisConnection().set(
    helloKey(fingerprint),
    "pending",
    "EX",
    HELLO_PENDING_SECONDS,
    "NX"
  );
  return result === "OK";
}

export async function setNotifyHelloResult(
  fingerprint: string,
  delivered: boolean
): Promise<void> {
  await getRedisConnection().set(
    helloKey(fingerprint),
    delivered ? "ok" : "failed",
    "EX",
    delivered ? HELLO_OK_TTL_SECONDS : HELLO_RETRY_SECONDS
  );
}

export async function getNotifyHelloState(
  fingerprint: string
): Promise<"ok" | "failed" | "pending" | null> {
  const value = await getRedisConnection().get(helloKey(fingerprint));
  return value === "ok" || value === "failed" || value === "pending" ? value : null;
}

const CAPABILITIES_KEY = "triage:worker:capabilities";
const CAPABILITIES_TTL_SECONDS = 120;

export async function recordWorkerCapabilities(
  capabilities: Omit<WorkerCapabilities, "checkedAt">
): Promise<void> {
  const payload: WorkerCapabilities = {
    ...capabilities,
    checkedAt: new Date().toISOString(),
  };
  await getRedisConnection().set(
    CAPABILITIES_KEY,
    JSON.stringify(payload),
    "EX",
    CAPABILITIES_TTL_SECONDS
  );
}

/** Null when no worker has reported recently (worker down, or an older build). */
export async function getWorkerCapabilities(): Promise<WorkerCapabilities | null> {
  const raw = await getRedisConnection().get(CAPABILITIES_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WorkerCapabilities;
  } catch {
    return null;
  }
}
