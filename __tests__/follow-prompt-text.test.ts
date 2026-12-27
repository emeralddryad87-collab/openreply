import { describe, expect, it } from "vitest";

import { CANNED_REPLIES, followPromptAsText } from "@/lib/triage/config";

describe("followPromptAsText", () => {
  it.each([
    "先追蹤我～我平常都在這裡分享教學，追蹤後點下方按鈕，我馬上把連結傳給您。",
    "先追蹤我～我平常都在這裡分享教學，追蹤後點下方「我已追蹤」即可獲得內容",
  ])("swaps the clause about the button for one about typing: %s", (prompt) => {
    expect(followPromptAsText(prompt)).toBe(
      "先追蹤我～我平常都在這裡分享教學，追蹤好了打「已追蹤」給我，我馬上把連結傳給您。"
    );
  });

  it("keeps a prompt it does not recognise whole, and says what to type after it", () => {
    expect(followPromptAsText("Follow me first")).toBe(
      `Follow me first\n\n${CANNED_REPLIES.follow_first}`
    );
  });

  it.each([null, undefined, "  "])("falls back to the owner's own line: %s", (prompt) => {
    expect(followPromptAsText(prompt)).toBe(CANNED_REPLIES.follow_first);
  });
});
