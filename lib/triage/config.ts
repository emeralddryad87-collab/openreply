/**
 * DM triage constants and environment-backed settings.
 *
 * The on/off switch is NOT here: the mode is stored per Instagram account
 * (TriageSetting, edited on the Settings page; see lib/triage/settings.ts).
 * What lives in the environment are the worker's secrets and tuning knobs.
 *
 *   off      (default) nothing runs; inbound DMs behave exactly as before
 *   dry_run  classify and log what WOULD be sent; escalations still notify
 *   canned   send only the two fixed replies; everything else escalates
 *   full     canned replies plus AI answers grounded in the sender's page
 */
export const TRIAGE_MODES = ["off", "dry_run", "canned", "full"] as const;
export type TriageMode = (typeof TRIAGE_MODES)[number];

/** Anything unrecognised is treated as off — the safe reading of bad data. */
export function parseTriageMode(value: unknown): TriageMode {
  return TRIAGE_MODES.includes(value as TriageMode) ? (value as TriageMode) : "off";
}

// The owner's own sentences for the situations whose reply is fixed. They are
// written the way he wants every reply to sound since 2026-12-01: a space
// where a pause would be, not a "，"; "好的", never "好的哦"; hardly a "哦". Since
// 11-26 what is fixed is the meaning: where a model is at hand the words are
// written for the message being answered (wording.ts), and these are what
// goes out when there is no model or its line will not do. They are quoted
// in the reply guide too, where the model learns from them; a test keeps the
// two the same.
export const CANNED_REPLIES = {
  // "no questions" / "all clear" / "got it"
  no_problem: "好的 如果有任何問題都歡迎來問我~",
  // The owner's wording (11-25): always followed by the invitation to ask.
  thanks: "不用客氣~ 有問題都可以問我",
  // The same thanks when the invitation to ask went out a moment ago: saying
  // "feel free to ask" twice in a row reads like a machine.
  thanks_short: "不用客氣~",
  // Someone whose Claude quota keeps running out: an offer, not a link. The
  // tutorial is sent only if they say yes.
  quota_offer: "我有做過省額度的教學 如果要的話我可以把連結傳給你～",
  // "I do not know how to use it" / "it is hard", with no word about which part.
  stuck: "請問你是哪一步卡住了呢？可以截圖給我看嘛？",
  // Someone who has just subscribed to an AI tool and asks where to begin.
  where_to_start:
    "你可以先想一下你現在目前遇到最麻煩可是又最繁雜的手頭工作 比如說 email reply 或者是回訊息 或者寫報表 其實這些都是可以用 Claude 自動化的",
  // "Can I do this on my phone?" Every tutorial is done on a computer.
  use_computer: "這個要用電腦才能做 手機目前沒辦法～",
  // Said, as plain text, to someone who asks for their link again and does
  // not follow yet. Plain text because Instagram on a computer does not
  // show the buttons the campaign's own follow prompt relies on. Typing the
  // word back is what a tap on that button was.
  follow_first: "麻煩你先追蹤我～追蹤好了打「已追蹤」給我 我就把連結傳給你",
  // Asked of someone whose link will not open. The pages are on claude.ai,
  // which does not open in Hong Kong, so the same link sent again would not
  // open either: the owner's rule (11-30) is to ask first (see region.ts).
  ask_region: "請問你人在香港嗎？",
  // Said to someone in Hong Kong, in front of the address of the Google Docs
  // copy of their page.
  docs_link: "這是 Google 文件版 香港也打得開～",
  // Said once to someone who has the Docs copy and says it will not open
  // either: Instagram's own browser often cannot show a Google file.
  docs_tip: "IG 裡面的瀏覽器有時候會打不開 你按右上角的「⋯」改用 Safari 或 Chrome 打開 或按下載存到手機就看得到了",
} as const;

// When someone asks whether an AI is replying: always say yes, and ask whether
// they want the owner in person.
export const AI_DISCLOSURE_REPLY = "是的 這是 AI 自動回覆～你是想找本人嗎？";

// When someone asks for the owner in person, after the owner has been told.
export const HANDOFF_REPLY = "好的 已經幫你轉給本人了～";

// AI-written answers go out as they are, with no "(auto-reply)" tag: the owner
// asked for it to be dropped (11-25). Anyone who asks whether an AI is
// replying is still told yes, by the line above.

/** The last clause of a follow prompt that has no button under it. */
const TYPE_FOLLOWED = "追蹤好了打「已追蹤」給我，我馬上把連結傳給您。";

/**
 * A campaign's follow prompt, for a message without its button. Since
 * 2026-12-26 Instagram refuses this account's button messages to anyone who
 * does not follow it, so the prompt goes out as words, and typing the word
 * back is what a tap was. The part that points at the button is replaced;
 * the rest stays the way the owner wrote it.
 */
export function followPromptAsText(prompt: string | null | undefined): string {
  const text = (prompt ?? "").trim();
  if (!text) return CANNED_REPLIES.follow_first;
  const withoutButton = text.replace(/追蹤後(?:請)?(?:點|按)(?:下方|下面)[\s\S]*$/, TYPE_FOLLOWED);
  return withoutButton !== text ? withoutButton : `${text}\n\n${CANNED_REPLIES.follow_first}`;
}

// Said in public, under a comment whose message Instagram refused: the person
// was told there that it had been sent, and found an empty thread. No link
// and no word about following: they write in, and the usual answers follow.
// It names no keyword either: most campaigns answer any comment and have
// none, so whatever the person writes next is taken as the request.
// Several wordings, so that the same sentence is not posted over and over.
const RESCUE_REPLIES = [
  "不好意思 私訊沒有傳成功 麻煩你私訊我一下 我再傳一次給你",
  "抱歉 私訊好像沒有送到你那邊 你私訊我一下 我馬上重傳",
  "系統出了點狀況 私訊沒傳到 麻煩私訊我一下 我再傳給你",
  "抱歉讓你白跑一趟 私訊沒有送成功 你私訊我一下就會重新傳給你",
] as const;

/** One of the wordings: the same one every time for the same log row. */
export function rescueReplyFor(seed: string): string {
  let sum = 0;
  for (const char of seed) sum += char.codePointAt(0) ?? 0;
  return RESCUE_REPLIES[sum % RESCUE_REPLIES.length];
}

/** How long a rescue reply is remembered, so that none is posted twice. */
export const RESCUE_ONCE_SECONDS = 30 * 24 * 60 * 60;

/** Replies that could not be posted before the rest are called off. */
export const RESCUE_MAX_SKIPS = 3;

/** How long a follow prompt sent as words waits for its answer. */
export const TEXT_PROMPT_SECONDS = 7 * 24 * 60 * 60;

/** How long "do you want the owner?" stays open for a yes or a no. */
export const ASKED_HUMAN_SECONDS = 12 * 60 * 60;

/** How long "shall I send you the link?" stays open for a yes or a no. */
export const OFFER_SECONDS = 12 * 60 * 60;

/** How long "are you in Hong Kong?" stays open for a yes or a no. */
export const ASKED_REGION_SECONDS = 12 * 60 * 60;

/**
 * How long a conversation about the owner's paid service remembers which step
 * it is at. Long enough for "I will fill the form in tomorrow", and for the
 * days until the call the form books.
 */
export const COURSE_SECONDS = 7 * 24 * 60 * 60;

/**
 * How many lines of that script one person is sent in a day. The script has
 * four steps; someone who has had this many lines is going round in circles,
 * and the owner takes over.
 */
export const COURSE_DAILY_REPLIES = 8;

/**
 * The page-table key that script is filed under (scripts/triage-sync-course.ts).
 * It is not a page: it has no address, and is not counted as one.
 */
export const COURSE_SCRIPT_KEY = "course::script";

/**
 * The page offered to someone whose Claude quota keeps running out, by its key
 * in the page table. It is sent through the campaign that links to it.
 */
export const QUOTA_TUTORIAL_PAGE_KEY = "K27_CLAUDE.md省額度";

/** "I never got the link" is answered by re-sending once a day; after that the owner looks. */
export const RESEND_ONCE_SECONDS = 24 * 60 * 60;

/**
 * A question handed to the owner counts as still waiting for this long. While
 * it waits, a "thanks" or "ok" from the same person gets no sign-off line:
 * "feel free to ask" under an unanswered question is a non sequitur.
 */
export const OPEN_QUESTION_SECONDS = 30 * 60;

/** Inside this window a second line does not repeat the invitation to ask. */
export const INVITE_REPEAT_SECONDS = 10 * 60;

/** Inside this window "yes, this is an AI" is not said a second time. */
export const DISCLOSURE_REPEAT_SECONDS = 10 * 60;

/** Messages a person sends this close together are answered as one. */
export const BATCH_WINDOW_SECONDS = 5 * 60;

/**
 * The owner's choice (11-25): long enough not to read like a machine, short
 * enough that nobody is left waiting. It began at twenty seconds.
 */
export const DEFAULT_REPLY_DELAY_SECONDS = 5;

/**
 * How long to wait before answering a typed message. A reply that lands the
 * instant someone hits send reads like a machine, and people often finish a
 * thought in a second message: waiting lets both be answered together. The
 * shorter the wait, the closer together two messages must be to be answered
 * as one.
 */
export function getReplyDelaySeconds(): number {
  const raw = env("TRIAGE_REPLY_DELAY_SECONDS");
  // Whole seconds only: "1e9" must not be read as one second.
  if (!/^\d{1,3}$/.test(raw)) return DEFAULT_REPLY_DELAY_SECONDS;
  const n = Number.parseInt(raw, 10);
  return n <= 300 ? n : DEFAULT_REPLY_DELAY_SECONDS;
}

/**
 * A picture, a video, a voice note or a file is nearly always followed by the
 * words that say what it is about, and typing those takes longer than the
 * wait for a typed message. (2026-11-29: a screenshot and the question under
 * it came ten seconds apart, and got two answers.) So these wait longer. The
 * words that follow are answered together with them as soon as their own,
 * shorter wait is over.
 */
export const ATTACHMENT_REPLY_DELAY_SECONDS = 20;

/**
 * How long this message waits for its answer: longer when it is a picture or
 * a file. A wait that is switched off stays switched off.
 */
export function getReplyDelaySecondsFor(hasAttachment: boolean): number {
  const typed = getReplyDelaySeconds();
  if (typed <= 0 || !hasAttachment) return typed;
  return Math.max(typed, ATTACHMENT_REPLY_DELAY_SECONDS);
}

/**
 * The replies an account sends are counted, and the count decides what a
 * reply may carry (the owner's rules, 2026-12-01): of every three in a row,
 * the first may keep its "～", the second may keep one "哦" or "喔", the third
 * keeps neither. See inHisVoice in reply-text.ts.
 */
export const VOICE_CYCLE = 3;

/**
 * How long "暫停 AI 回覆" holds when nobody presses "繼續 AI 回覆". Long enough
 * to mean "until I say so": a real question from a paused person still
 * reaches the owner as a notice, so nothing is lost by the pause being long.
 */
export const PAUSE_SECONDS = 30 * 24 * 60 * 60;

/** After someone asks for the owner, send them nothing more for this long. */
export const HANDOFF_QUIET_SECONDS = 24 * 60 * 60;

/**
 * Max automatic replies to one person per rolling 24 hours. Fixed lines cannot
 * repeat (each is said once a day), so this mostly bounds page answers and
 * chat; past it, a real question goes to the owner instead of being dropped.
 * 20 since 2026-12-29: at 6, people who were simply chatting were left with
 * no answer, and the owner wants chat answered.
 */
export function getDailyReplyCap(): number {
  const n = Number.parseInt(process.env.TRIAGE_DAILY_REPLY_CAP ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 20;
}

/**
 * How recently we must have sent someone a campaign DM for triage to touch
 * their messages. Past this, a DM from them is an ordinary conversation again.
 */
export function getEligibleDays(): number {
  const n = Number.parseInt(process.env.TRIAGE_ELIGIBLE_DAYS ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 14;
}

/** After the owner replies by hand, stay out of that thread for this long. */
export const OWNER_QUIET_SECONDS = 24 * 60 * 60;

/** How long a "the bot just messaged this user" marker lives. */
export const BOT_ACTIVITY_SECONDS = 180;

/** The owner's phone rings at most once per person within this window. */
export const NOTIFY_COOLDOWN_SECONDS = 30 * 60;

/** One person's messages are stacked into one notice for this long. */
export const NOTICE_THREAD_SECONDS = 24 * 60 * 60;

/**
 * How long someone who asked about the owner's paid service is marked as a
 * client in his notices, from the last time they asked.
 */
export const CLIENT_SECONDS = 14 * 24 * 60 * 60;

/** How many of a person's latest lines one notice shows: their messages and what was answered. */
export const NOTICE_MAX_LINES = 12;

/** A reply written by the model is at most this long: a few sentences. */
export const REPLY_CHAR_LIMIT = 400;

/** How long the address of a picture is kept for the turn that will look at it. */
export const ATTACHMENT_URL_SECONDS = 30 * 60;

/** At most this many pictures of one turn are looked at. */
export const ATTACHMENT_MAX_IMAGES = 3;

/**
 * Instagram accepts a reply for 24 hours after the person's message. A draft
 * older than that can no longer be sent from the notice.
 */
export const DRAFT_SEND_WINDOW_SECONDS = 24 * 60 * 60;

/** Instagram's limit on one text message. */
export const DM_CHAR_LIMIT = 1000;

/** How long "reply to this with your own wording" stays answerable. */
export const EDIT_PROMPT_SECONDS = 24 * 60 * 60;

/** The clock the times in a notice are written in. */
export function getNoticeTimeZone(): string {
  return env("TRIAGE_TIMEZONE") || "Asia/Taipei";
}

// Values pasted into a hosting dashboard often arrive with a stray space or
// line break on the end, which silently breaks a key or a URL. Trim them.
const env = (name: string) => (process.env[name] ?? "").trim();

export type AiProvider = "anthropic" | "groq";

/** Used when no Claude model is named in the environment. */
export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

/**
 * Which model answers. Claude is used whenever an Anthropic key is present;
 * without one the worker falls back to Groq, as it ran before. Removing the
 * Anthropic key is therefore all it takes to go back.
 */
export function getAiConfig(): {
  provider: AiProvider | null;
  apiKey: string;
  model: string;
} {
  const anthropicKey = env("ANTHROPIC_API_KEY");
  if (anthropicKey) {
    return {
      provider: "anthropic",
      apiKey: anthropicKey,
      model: env("TRIAGE_CLAUDE_MODEL") || DEFAULT_CLAUDE_MODEL,
    };
  }
  const apiKey = env("GROQ_API_KEY");
  const model = env("TRIAGE_AI_MODEL") || env("GROQ_MODEL");
  return { provider: apiKey && model ? "groq" : null, apiKey, model };
}

/**
 * Where "needs a human" notices go. Telegram is used when both of its values
 * are set; otherwise a generic webhook, if one is configured.
 */
export function getNotifyConfig() {
  return {
    telegramBotToken: env("TRIAGE_TELEGRAM_BOT_TOKEN"),
    telegramChatId: env("TRIAGE_TELEGRAM_CHAT_ID"),
    webhookUrl: env("TRIAGE_NOTIFY_URL"),
    webhookSecret: env("TRIAGE_NOTIFY_SECRET"),
  };
}

export function isNotifyConfigured(): boolean {
  const c = getNotifyConfig();
  return Boolean((c.telegramBotToken && c.telegramChatId) || c.webhookUrl);
}
