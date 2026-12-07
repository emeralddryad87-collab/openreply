/**
 * Tidy text a model wrote into something that could be sent as it stands.
 * Shared by the answers that go out automatically and the drafts the owner
 * approves.
 */

const LABEL = /^(?:草稿|回覆|回复|回答|draft|answer)\s*[:：]\s*/i;
const WRAPPERS: [string, string][] = [
  ["「", "」"],
  ["『", "』"],
  ["“", "”"],
  ['"', '"'],
];
// The owner had the "(auto-reply)" tag dropped; a model that adds one anyway
// (it is all over older conversations) has it removed here.
const AUTO_SUFFIX = /\s*[（(]\s*自動回覆\s*[）)]\s*$/;
const SENTENCE_END = /[。！？!?～~\n]/g;

// Characters that exist only in simplified Chinese. The owner writes
// traditional; a reply in simplified would not read as his.
const SIMPLIFIED_ONLY =
  /[这们吗没问说还过时给对开关个为东见现发经样两办应让种觉试学习进该请谢欢题击链载页图电脑机费号录认识话别帮实际难复杂软装输设须择么]/;

// "I will send you the link." Words a model can write and cannot keep: a
// link goes out only where the code sends one (a campaign, after its follow
// check). On 2026-11-30 a reply said "我把連結傳給你哦" to someone who had just
// said yes to a tutorial, and nothing was sent. The patterns name a thing that
// is sent (a link, a tutorial, a file) so that "我把指令貼給你：…", with the
// command right behind it, is not taken for a promise.
const SENT_THING = "(?:連結|链接|鏈接|網址|网址|教學|教学|檔案|档案|文件|頁面|页面)";
const TO_YOU = "(?:你|您)";
const SAME_SENTENCE = "[^。！？!?\\n]";
const PROMISES_A_LINK = [
  // 我把連結傳給你 / 我等等把教學發你 / 我再把檔案給你
  new RegExp(
    `我${SAME_SENTENCE}{0,8}(?:把|將|将)${SAME_SENTENCE}{0,14}${SENT_THING}${SAME_SENTENCE}{0,4}(?:傳|传|發|发|寄|貼|贴|給|给)(?:給|给)?${TO_YOU}`,
    "u"
  ),
  // 連結我再傳給你 / 教學連結發給你
  new RegExp(`${SENT_THING}${SAME_SENTENCE}{0,6}(?:傳|传|發|发|寄)(?:給|给)${TO_YOU}`, "u"),
  // 馬上傳給你 / 等等發你
  new RegExp(
    `(?:馬上|马上|等等|等一下|稍後|稍后|晚點|晚点|這就|这就)${SAME_SENTENCE}{0,4}(?:傳|传|發|发|寄)(?:給|给)?${TO_YOU}`,
    "u"
  ),
  /\b(?:i(?:'ll| will| can)?|let me) send (?:you|it|that|the link)\b/i,
  /\bsend(?:ing)? you (?:the|a) link\b/i,
];

/** Whether the text says that a link, a tutorial or a file will be sent. */
export function promisesLink(text: string): boolean {
  return PROMISES_A_LINK.some((pattern) => pattern.test(text));
}

// A "～" at the end of a line is how the owner writes, and every sentence he
// gave as an example has one, so every reply the model wrote had one too. His
// rule (2026-12-01): not every reply. The model cannot keep to "now and
// then": each reply is written without knowing the last. So the code decides
// which replies may keep theirs (see voiceTurn below), and this takes them
// out of the others.
//
// Only the decorative ones go. A "~" that is part of a path or a command
// ("~/.claude", "HEAD~1"), or stands between or before numbers ("3~5 天",
// "~20 美金"), means something and stays.
const TILDES = /[~～〜]+[ \t]*/gu;
const PUNCTUATION = /[，。、！？；：,.!?;:）)」』\n]/u;

/** The text without the "～" that only decorate the end of a phrase. */
export function withoutTildes(text: string): string {
  return text.replace(TILDES, (match: string, offset: number, whole: string) => {
    const before = whole[offset - 1] ?? "";
    const after = whole[offset + match.length] ?? "";
    const marks = match.trimEnd();
    // A range, or "about": the number behind it gives it its meaning.
    if (/[0-9０-９]/.test(after) && marks.length === match.length) return match;
    // A path or a command. Only the ASCII form is ever part of one.
    if (marks === "~" && marks.length === match.length) {
      if (/[A-Za-z0-9/._-]/.test(after) || /[A-Za-z0-9/]/.test(before)) return match;
    }
    // At the end, or in front of punctuation that closes the phrase anyway.
    if (!after || PUNCTUATION.test(after)) return "";
    // In front of nothing to separate from.
    if (!before || PUNCTUATION.test(before) || /\s/.test(before)) return "";
    // Between two phrases, where it stood for a pause.
    return "，";
  });
}

// How the owner wants a reply to sound (2026-12-01, after a follower told
// him the replies read like a mainland-Chinese shop's customer service, and
// that in Taiwan one says "好的"):
//
//   - never "好的哦": "好的";
//   - few "哦" and "喔": at most one in a reply, and in most replies none;
//   - a pause is a space, the way he types himself, not a "，";
//   - not every reply ends in a "～" (above).
//
// The guide tells the model all of this, and his own sentences are written
// that way. This holds every reply to it whatever the model wrote, because
// "few" and "not every" are counted across replies, which a model writing one
// reply cannot do. English is left alone: none of these marks is in it.
const OH = /[哦喔]/gu;

/** What the reply about to go out may keep. */
export interface VoiceTurn {
  tildes: boolean;
  oh: boolean;
}

/** Everything kept: for a reply the owner reads before it is sent. */
export const KEEPS_ALL: VoiceTurn = { tildes: true, oh: true };

/**
 * What the `sent`-th reply of an account may keep: of every `cycle` in a
 * row, the first its "～", the second one "哦", the others neither.
 */
export function voiceTurn(sent: number, cycle: number): VoiceTurn {
  return { tildes: sent % cycle === 1, oh: sent % cycle === 2 };
}

/** The reply, said the way the owner says things. */
export function inHisVoice(text: string, keeps: VoiceTurn): string {
  let kept = false;
  let voiced = text
    .replace(/好的[哦喔]/gu, "好的")
    .replace(OH, (oh) => {
      if (!keeps.oh || kept) return "";
      kept = true;
      return oh;
    });
  if (!keeps.tildes) voiced = withoutTildes(voiced);
  return (
    voiced
      // A pause is a space. Whatever stood around the comma is not doubled.
      .replace(/[ \t]*，[ \t]*/gu, " ")
      .replace(/[ \t]{2,}/g, " ")
      // No space is left hanging at either end of a line.
      .replace(/[ \t]+$/gm, "")
      .replace(/^[ \t]+/gm, "")
  );
}

// Emoji, with what can trail one (a variation selector, a skin tone, a joined
// second emoji). The check mark is the one the owner allows himself in a list.
const EMOJI =
  /(?!✅)\p{Extended_Pictographic}[️\u{1F3FB}-\u{1F3FF}]?(?:‍\p{Extended_Pictographic}️?)*/gu;

/** The text without emoji; a check mark stays. */
export function withoutEmoji(text: string): string {
  return text
    .replace(EMOJI, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/^[ \t]+/gm, "");
}

/**
 * How the owner wants to sound when the talk is about his paid service
 * (2026-12-07): no "～", no "哦", no emoji but a check mark. Plainer than his
 * replies to fans, because the person on the other side is a customer.
 */
export function plainVoice(text: string): string {
  return withoutEmoji(inHisVoice(text, { tildes: false, oh: false }));
}

/** Whether the text holds characters only simplified Chinese uses. */
export function hasSimplified(text: string): boolean {
  return SIMPLIFIED_ONLY.test(text);
}

/**
 * No label in front, no quotation marks around the whole text, no
 * "(auto-reply)" tag, and no longer than `limit`. Null when nothing usable is
 * left.
 */
export function cleanReply(raw: string, limit: number): string | null {
  let text = raw.trim().replace(LABEL, "").trim();
  for (const [open, close] of WRAPPERS) {
    if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, -close.length);
      // Only strip a pair that wraps the whole text, not one that merely
      // opens it and another that happens to end it.
      if (!inner.includes(open) && !inner.includes(close)) text = inner.trim();
    }
  }
  text = text.replace(AUTO_SUFFIX, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return null;
  if (text.length <= limit) return text;

  // Too long: keep whole sentences that fit. Half a sentence is worse than
  // nothing, so with no sentence break inside the limit there is no text.
  let cut = -1;
  for (const match of text.slice(0, limit).matchAll(SENTENCE_END)) {
    cut = (match.index ?? 0) + match[0].length;
  }
  const kept = cut > 0 ? text.slice(0, cut).trim() : "";
  return kept || null;
}
