import { describe, expect, it } from "vitest";

import { asCard, linksIn } from "@/lib/triage/link-card";

describe("a reply with a link, as a card", () => {
  it("puts the words on the card and the Google Docs copy on a button", () => {
    const url = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
    expect(asCard(`這是 Google 文件版 香港也打得開～\n${url}`)).toEqual({
      words: "這是 Google 文件版 香港也打得開～",
      buttons: [{ title: "Google 文件版", url }],
    });
  });

  it("names a Drive file the same way", () => {
    const url = "https://drive.google.com/file/d/1mBa/view?usp=sharing";
    expect(asCard(`文件在這\n${url}`)?.buttons).toEqual([{ title: "Google 文件版", url }]);
  });

  it("names any other single link plainly", () => {
    expect(asCard("麻煩你填一下這份表單\nhttps://example.com/form")).toEqual({
      words: "麻煩你填一下這份表單",
      buttons: [{ title: "打開連結", url: "https://example.com/form" }],
    });
  });

  it("numbers several links, and keeps the lines between them", () => {
    const card = asCard("第一份\nhttps://example.com/a\n第二份\nhttps://example.com/b");
    expect(card).toEqual({
      words: "第一份\n第二份",
      buttons: [
        { title: "連結 1", url: "https://example.com/a" },
        { title: "連結 2", url: "https://example.com/b" },
      ],
    });
  });

  it("leaves the full stop after a link out of it", () => {
    expect(linksIn("看這裡 https://example.com/a.")).toEqual(["https://example.com/a"]);
  });

  it("stops a link at the first character that is not part of one", () => {
    expect(linksIn("https://example.com/a，然後再看")).toEqual(["https://example.com/a"]);
  });

  it("has words of its own when the reply is only a link", () => {
    expect(asCard("https://example.com/a")?.words).toBe("連結在這裡");
  });

  it("counts a link written twice once", () => {
    expect(asCard("https://example.com/a\n再一次 https://example.com/a")?.buttons).toHaveLength(1);
  });

  it("is not a card with no link in it", () => {
    expect(asCard("好的 等你試了有任何問題都歡迎來問我")).toBeNull();
  });

  it("is not a card with more links than a card has buttons", () => {
    expect(
      asCard("https://example.com/1 https://example.com/2 https://example.com/3 https://example.com/4")
    ).toBeNull();
  });

  it("is not a card with more words than a card holds", () => {
    expect(asCard(`${"字".repeat(641)}\nhttps://example.com/a`)).toBeNull();
  });
});
