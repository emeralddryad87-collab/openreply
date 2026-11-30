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
