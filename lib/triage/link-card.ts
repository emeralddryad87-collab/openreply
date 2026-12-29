import type { LinkButton } from "@/lib/meta/client";

// A reply with a link in it, as a card: its words, and the link on a button.
// For the hours when Instagram refuses a link written out in words (error
// 368, first seen 2026-12-28) and still delivers a card with a link button.

/** Instagram's limit for the words of a button card. */
const CARD_WORDS_MAX = 640;
/** A card has at most this many buttons. */
const CARD_BUTTONS_MAX = 3;
const LINK = /https?:\/\/[\x21-\x7e]+/g;
const TRAILING = /[.,;:!?)\]]+$/;
const WORDS_WHEN_NONE = "連結在這裡";

const titleOf = (url: string, index: number, count: number): string =>
  /^https?:\/\/(docs|drive)\.google\.com\//i.test(url)
    ? "Google 文件版"
    : count === 1
      ? "打開連結"
      : `連結 ${index + 1}`;

/** The links written out in a reply, each once, in the order they appear. */
export function linksIn(text: string): string[] {
  const found = (text.match(LINK) ?? []).map((url) => url.replace(TRAILING, ""));
  return [...new Set(found)];
}

/**
 * The reply as a card, or null when it cannot be one: no link in it, more
 * links than a card has buttons, or more words than a card holds.
 */
export function asCard(text: string): { words: string; buttons: LinkButton[] } | null {
  const urls = linksIn(text);
  if (urls.length === 0 || urls.length > CARD_BUTTONS_MAX) return null;
  let rest = text;
  for (const url of urls) rest = rest.split(url).join("");
  const words =
    rest
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n") || WORDS_WHEN_NONE;
  if (words.length > CARD_WORDS_MAX) return null;
  return {
    words,
    buttons: urls.map((url, index) => ({ title: titleOf(url, index, urls.length), url })),
  };
}
