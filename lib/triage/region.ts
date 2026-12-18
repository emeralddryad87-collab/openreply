import { prisma } from "@/lib/db/client";

/**
 * A link that will not open in Hong Kong.
 *
 * The owner's pages are published on claude.ai, and claude.ai does not open
 * in Hong Kong. Someone there who writes "the link will not open" used to be
 * sent the same link again, as text, which did not open either. His rule
 * (2026-11-30): ask first whether they are in Hong Kong. If they are not, the
 * link is sent again as before. If they are, they get the copy of the page he
 * keeps as a Google Doc, which does open there.
 *
 * The bot cannot look into his Google Drive: it has no access to it, and
 * should not have. The addresses of the Docs copies are filed in the page
 * table instead, each under its page's key with DOCS_KEY_SUFFIX behind it
 * (scripts/triage-sync-docs.ts files them). A page with no such row has no
 * Docs copy yet, and its reader is the owner's to answer.
 *
 * Whether Claude itself can be used in Hong Kong, Macau or mainland China is
 * a different question, and stays the owner's (see the reply guide).
 */

/** How the Docs copy of a page is filed: the page's key with this behind it. */
export const DOCS_KEY_SUFFIX = "::docs";

// Only an address on Google's own document hosts is ever sent from that row.
const DOCS_ADDRESS = /^https:\/\/(?:docs|drive)\.google\.com\/[\x21-\x7e]+$/;

/** The key a page's Docs copy is filed under. */
export function docsKey(pageKey: string): string {
  return `${pageKey}${DOCS_KEY_SUFFIX}`;
}

/** Whether the address is one that could be a Google Doc's. */
export function isDocsAddress(url: string): boolean {
  return DOCS_ADDRESS.test(url);
}

/** The address of the page's Google Docs copy, or null when it has none. */
export async function findDocsLink(accountId: string, pageKey: string): Promise<string | null> {
  const row = await prisma.triagePage.findFirst({
    where: { instagramAccountId: accountId, key: docsKey(pageKey) },
    select: { url: true },
  });
  const url = row?.url?.trim() ?? "";
  return isDocsAddress(url) ? url : null;
}

// "It will not open", as opposed to "it never came" and "I see no button":
// those two are about the message, and sending the link again settles them.
const WONT_OPEN = new RegExp(
  [
    "打(?:不|唔)(?:開|开)",
    "(?:開|开)(?:不|唔)(?:到|了|起|開|开)",
    "(?:點|点)(?:不|唔)(?:開|开|進|进|入)",
    "(?:進|进|入)(?:不|唔)(?:去|到|了|入|來|来)",
    "(?:一片)?空白|白畫面|白画面|白屏",
    "(?:連|连|上)(?:不|唔)(?:上|到|去|了)",
    "(?:載|载|加載|加载|讀|读|load)\\s*(?:不|唔)(?:到|了|出|入|起)",
    "(?:無法|无法|沒辦法|没办法|不能|未能)(?:開啟|开启|打開|打开|開|开|顯示|显示|載入|加载|訪問|访问|連線|进入|進入)",
    "can(?:'|’)?t\\s+(?:open|load|access)",
    "cannot\\s+(?:open|load|access)",
    "(?:won(?:'|’)?t|doesn(?:'|’)?t|does\\s+not|not)\\s+(?:open|load)(?:ing)?",
    // "The link doesn't work" (12-14: sent the same link again, which did not
    // open either) and "用不了": said of the link, that is it not opening.
    "(?:doesn(?:'|’)?t|does\\s+not|isn(?:'|’)?t|not)\\s+work(?:ing)?",
    "(?:用|使用)(?:不|唔)(?:了|到)",
    "不能用|不能使用|無法使用|无法使用|沒辦法用|没办法用",
    "unable\\s+to\\s+(?:open|load|access)",
    "not\\s+available",
    "unavailable",
    "access\\s+denied",
  ].join("|"),
  "iu"
);

// What will not open is the link, and not a file or a plug-in the page talks about.
const NAMES_THE_LINK = /連結|链接|鏈接|網址|网址|頁面|页面|網頁|网页|link|page|url/i;

const HONG_KONG = "(?:香港|hong\\s*kong|hongkong|\\bhk\\b)";
const NAMES_HONG_KONG = new RegExp(`${HONG_KONG}|港人`, "i");
// The place is named to rule it out: 不在香港, 唔係香港人, not in Hong Kong.
const RULES_OUT_HONG_KONG = new RegExp(
  `(?:不是|不在|沒在|没在|沒有在|没有在|唔係|唔系|唔喺|並非|并非|not\\s+(?:in|from)|isn(?:'|’)?t)[^\\n]{0,6}${HONG_KONG}`,
  "i"
);

// Macau and mainland China: the pages do not open there either, and a
// Google Doc does not open in mainland China. Those stay the owner's.
const NAMES_ELSEWHERE = /澳門|澳门|macau|macao|大陸|大陆|內地|内地|中國|中国|mainland|\bchina\b/i;

/** The person names Macau or mainland China as where they are. */
export function saysInMacauOrMainland(text: string): boolean {
  return NAMES_ELSEWHERE.test(text ?? "");
}

// "I cannot see it" (看不到, 睇唔到): the owner's rule (2026-12-15) is that
// this goes the same way as "it will not open" wherever the page has a
// Google Docs copy. Said of a link, it may also mean it never came, so where
// there is no copy the link is sent again as before.
const CANT_SEE = /(?:看|睇)(?:不|唔)(?:到|了|見|见|倒)|can(?:'|’)?t\s+(?:see|view|read)|cannot\s+(?:see|view|read)|not\s+able\s+to\s+(?:be\s+)?(?:see|seen|view|viewed|read|open|opened)/iu;

// Claude's own screens for a place it does not serve, as people type them
// back: "Unavailable", "App unavailable", "unsupported country", "not
// available in your region".
const REGION_SCREEN = new RegExp(
  [
    "unavailable",
    "not\\s+available",
    "unsupported\\s+(?:country|region|location)",
    "(?:country|region|location)\\s+(?:is\\s+)?not\\s+supported",
    "not\\s+supported\\s+in\\s+your\\s+(?:country|region)",
    "(?:地區|地区|國家|国家)(?:暫|暂)?(?:不支援|不支持|未開放|未开放|不能用)",
    "(?:不支援|不支持)(?:的|此|這個|这个|你的|您的)?(?:地區|地区|國家|国家)",
  ].join("|"),
  "iu"
);

// Said of Hong Kong: "暫不支援", "not supported", "用不了".
const NOT_SUPPORTED = /(?:暫|暂)?(?:不支援|不支持|未開放|未开放)|unsupported|not\s+supported/iu;

// "It will not open", "I cannot see it", Claude's own region screen, or the
// link going to Claude, said in the plainest words: none of these can be
// about anything but the link.
const OPENS_NOT = new RegExp(
  [
    "打(?:不|唔)(?:開|开)",
    "(?:開|开)(?:不|唔)(?:到|了|起|開|开)",
    "(?:點|点)(?:不|唔)(?:開|开|進|进|入)",
    "(?:進|进|入)(?:不|唔)(?:去|到|了|入|來|来)",
    "(?:一片)?空白|白畫面|白画面|白屏",
    "(?:連|连)(?:不|唔)(?:上|到|去|了)",
    "(?:載|载|加載|加载)\\s*(?:不|唔)(?:到|了|出|入|起)",
    "(?:無法|无法|沒辦法|没办法|不能|未能)(?:開啟|开启|打開|打开|開|开|顯示|显示|載入|加载|訪問|访问|連線|进入|進入)",
    "什麼都沒有|什么都没有|沒有內容|没有内容|空的",
    "can(?:'|’)?t\\s+(?:open|load|access)",
    "cannot\\s+(?:open|load|access)",
    "(?:won(?:'|’)?t|doesn(?:'|’)?t|does\\s+not|not)\\s+(?:open|load)(?:ing)?",
    "unable\\s+to\\s+(?:open|load|access)",
    "access\\s+denied",
  ].join("|"),
  "iu"
);

// The link went to Claude, not to the page they expected ("點開去了 Claude 的
// 網站", "點進去是 Claude code", "it goes to Claude").
const GOES_TO_CLAUDE =
  /(?:打開|打开|點開|点开|點進去|点进去|進去|进去|連到|连到|跑到|跳到|去到|開出來|开出来)\s*(?:後|后|之後|之后)?\s*(?:是|係|都是|只有|只係|就是|去了|到了|到)?\s*(?:claude|calude)|(?:goes|go|leads?|redirects?|redirected|opens?)\s+(?:me\s+)?(?:to\s+)?claude/iu;

// Claude, Hong Kong, Macau, the region, or the link, named with it not
// working: "Claude 沒辦法用", "地區不能用", "HK 用不到", "入不到 Claude".
const NAMES_WHAT_FAILS =
  /claude|calude|香港|hong\s*kong|hongkong|港人|\bhk\b|澳門|澳门|macau|macao|地區|地区|國家|国家|區域|区域|region|country|location|連結|链接|鏈接|網址|网址|頁面|页面|網頁|网页|link|page|url/iu;
const NOT_WORKING =
  /(?:不|唔|無法|无法|沒辦法|没办法|不能|不可以|未能|冇得)\s*(?:用|使用|開|开|打開|打开|入|進|进|登入|登录|睇|看|上)|(?:用|開|开|入|睇|看|上|登入|登录)\s*(?:不|唔)\s*(?:了|到|倒|開|开|入|起)|(?:不|唔)(?:支援|支持|行|得)|未開放|未开放|unavailable|not\s+available|unsupported|not\s+supported|blocked|can(?:'|’)?t|cannot|unable|(?:doesn(?:'|’)?t|does\s+not|isn(?:'|’)?t|not)\s+work/iu;

// Something in the tutorial, not the link: a plug-in, a file, a program, a
// payment. That is a question to answer, not a link to send.
const NAMES_OTHER_THING =
  /外掛|外挂|插件|plug-?in|擴充|扩展|extension|檔案|档案|程式|程序|軟體|软件|安裝|安装|install|下載|下载|download|指令|終端|终端|terminal|\bapi\b|金鑰|密钥|付款|訂閱|订阅|信用卡|vpn|翻牆|翻墙/iu;

/**
 * The person says the link they were sent will not open, in any words: the
 * owner's rule (2026-12-18) is that this, and only this, decides it. "It will
 * not open", "I cannot see it", Claude's region screen typed back, the link
 * going to Claude, or Claude / Hong Kong / Macau / the region / the link
 * named with it not working. Not when it is something in the tutorial that
 * will not work (a plug-in, a file, a program): that is a question.
 */
export function saysLinkTrouble(text: string): boolean {
  const said = text ?? "";
  if (NAMES_OTHER_THING.test(said)) return false;
  return (
    OPENS_NOT.test(said) ||
    CANT_SEE.test(said) ||
    REGION_SCREEN.test(said) ||
    GOES_TO_CLAUDE.test(said) ||
    (NAMES_WHAT_FAILS.test(said) && NOT_WORKING.test(said))
  );
}

/** "I cannot see it" / "看不到" / "睇唔到". */
export function saysCantSee(text: string): boolean {
  return CANT_SEE.test(text ?? "");
}

/**
 * Claude will not open where they are: a typed-back "unavailable" /
 * "unsupported country" screen, or Hong Kong named with Claude or the link
 * not opening, not to be seen, or not supported there ("在香港開不到 Claude",
 * "香港不支援"). The owner's rule (2026-12-15): this is the link not
 * opening, and the Google Docs copy goes at once. A question whether Claude
 * can be used in Hong Kong is not this: it says nothing will not open.
 */
export function saysRegionBlocked(text: string): boolean {
  const said = text ?? "";
  if (REGION_SCREEN.test(said)) return true;
  return (
    saysInHongKong(said) &&
    (WONT_OPEN.test(said) || CANT_SEE.test(said) || NOT_SUPPORTED.test(said))
  );
}

/** "It will not open" / "打不開" / "開唔到". */
export function saysWontOpen(text: string): boolean {
  return WONT_OPEN.test(text ?? "");
}

/** The message names the link or the page itself. */
export function namesTheLink(text: string): boolean {
  return NAMES_THE_LINK.test(text ?? "");
}

/** The person says they are in Hong Kong. */
export function saysInHongKong(text: string): boolean {
  return NAMES_HONG_KONG.test(text ?? "") && !RULES_OUT_HONG_KONG.test(text ?? "");
}

/** The person says they are not in Hong Kong. */
export function saysNotInHongKong(text: string): boolean {
  return RULES_OUT_HONG_KONG.test(text ?? "");
}
