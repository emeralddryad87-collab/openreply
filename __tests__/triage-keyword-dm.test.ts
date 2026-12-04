import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPrisma,
  mockMode,
  mockOwnerActive,
  mockHandedOff,
  mockPaused,
  mockMarkBotActivity,
  mockSendDirectMessage,
  fakeRedis,
} = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    mockOwnerActive: vi.fn(),
    mockHandedOff: vi.fn(),
    mockPaused: vi.fn(),
    mockMarkBotActivity: vi.fn(),
    mockSendDirectMessage: vi.fn(),
    mockPrisma: {
      instagramAccount: { findUnique: vi.fn() },
      triagePage: { findMany: vi.fn() },
      automation: { findMany: vi.fn(), findFirst: vi.fn() },
      dmLog: { findFirst: vi.fn() },
      triageLog: { findUnique: vi.fn(), create: vi.fn() },
    },
    mockMode: vi.fn(),
    fakeRedis: {
      store,
      async set(key: string, value: string, ...args: (string | number)[]) {
        if (args.includes("NX") && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
    },
  };
});

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => fakeRedis }));
vi.mock("@/lib/triage/settings", () => ({ getTriageModeFor: mockMode }));
vi.mock("@/lib/triage/state", () => ({
  ownerRepliedRecently: mockOwnerActive,
  handedOffRecently: mockHandedOff,
  isPaused: mockPaused,
  markBotActivity: mockMarkBotActivity,
}));
vi.mock("@/lib/meta/client", () => ({ sendDirectMessage: mockSendDirectMessage }));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (token: string) => `plain:${token}` }));

import {
  askToComment,
  commentForIt,
  findKeywordCampaign,
  keywordAsk,
  type KeywordCampaign,
} from "@/lib/triage/keyword-dm";

const KEYWORDS = ["PDF", "外掛", "剪片", "AI", "工具", "教學", "音效", "Open"];

describe("keywordAsk", () => {
  it.each([
    ["PDF", "PDF"],
    ["pdf", "PDF"],
    ["PDF！", "PDF"],
    ["PDF 謝謝", "PDF"],
    ["外掛", "外掛"],
    ["請問外掛呢？", "外掛"],
    ["外掛呢", "外掛"],
    ["我要外掛", "外掛"],
    ["可以給我外掛嗎", "外掛"],
    ["外掛連結", "外掛"],
    ["請問外掛的連結在哪", "外掛"],
    ["留言 剪片", "剪片"],
    ["想要音效 謝謝你", "音效"],
    ["AI", "AI"],
    ["open", "Open"],
  ])("reads %s as asking for %s", (text, keyword) => {
    expect(keywordAsk(text, KEYWORDS)).toBe(keyword);
  });

  // A keyword inside a longer message is a question or a complaint, not a request.
  it.each([
    "PDF 要怎麼轉",
    "外掛打不開",
    "目前的問題是..外掛打不開",
    "這個沒辦法點不開看內容",
    "外掛沒收到",
    "外掛連結打不開",
    "這個 AI 要付費嗎",
    "Ai agent",
    "工具很好用",
    "我想找你合作",
    "外掛要怎麼裝",
    "請問",
    "連結呢",
    "",
    "   ",
  ])("leaves %s alone", (text) => {
    expect(keywordAsk(text, KEYWORDS)).toBeNull();
  });

  it("prefers the longer keyword when one contains another", () => {
    expect(keywordAsk("Claude Code", ["Code", "Claude Code"])).toBe("Claude Code");
  });

  it("treats a keyword as plain text, never as a pattern", () => {
    expect(keywordAsk("aaaa", ["a+"])).toBeNull();
    expect(keywordAsk("abc", ["a.c"])).toBeNull();
    expect(keywordAsk("c++", ["C++"])).toBe("C++");
  });
});

describe("findKeywordCampaign", () => {
  const ask = (messageText: string, senderId = "user_1") =>
    findKeywordCampaign({ instagramAccountId: "ig_1", senderId, messageText });

  beforeEach(() => {
    vi.clearAllMocks();
    fakeRedis.store.clear();
    mockMode.mockResolvedValue("full");
    mockOwnerActive.mockResolvedValue(false);
    mockHandedOff.mockResolvedValue(false);
    mockPaused.mockResolvedValue(false);
    mockPrisma.instagramAccount.findUnique.mockResolvedValue({ id: "acct_row" });
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { url: "https://claude.ai/artifact/pdf", keywords: ["PDF"] },
      { url: "https://claude.ai/artifact/cut-old", keywords: ["剪片"] },
      { url: "https://claude.ai/artifact/cut-new", keywords: ["剪片"] },
      { url: null, keywords: ["顧問"] },
    ]);
    mockPrisma.automation.findMany.mockResolvedValue([{ id: "newest" }, { id: "older" }]);
    mockPrisma.dmLog.findFirst.mockResolvedValue(null);
  });

  it("finds the campaign that sends the keyword's page", async () => {
    expect(await ask("PDF")).toEqual({
      automationId: "newest",
      keyword: "PDF",
      accountId: "acct_row",
      mode: "full",
    });
    expect(mockPrisma.automation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          instagramAccountId: "acct_row",
          trackedLinks: { some: { destinationUrl: { in: ["https://claude.ai/artifact/pdf"] } } },
        },
      })
    );
  });

  it("looks across every page that shares the keyword", async () => {
    await ask("剪片");
    expect(
      mockPrisma.automation.findMany.mock.calls[0][0].where.trackedLinks.some.destinationUrl.in
    ).toEqual(["https://claude.ai/artifact/cut-old", "https://claude.ai/artifact/cut-new"]);
  });

  it("prefers the campaign this person already took part in over the newest one", async () => {
    mockPrisma.dmLog.findFirst.mockResolvedValue({ automationId: "older" });
    expect(await ask("剪片")).toMatchObject({ automationId: "older", keyword: "剪片" });
  });

  it("answers the same keyword once a day; a second ask goes on to triage", async () => {
    expect(await ask("PDF")).not.toBeNull();
    expect(await ask("PDF")).toBeNull();
    expect(await ask("PDF", "user_2")).not.toBeNull();
  });

  it.each(["off", "dry_run"])("does nothing while the switch is %s", async (mode) => {
    mockMode.mockResolvedValue(mode);
    expect(await ask("PDF")).toBeNull();
    expect(mockPrisma.triagePage.findMany).not.toHaveBeenCalled();
  });

  it("stays out of a conversation the owner is having by hand", async () => {
    mockOwnerActive.mockResolvedValue(true);
    expect(await ask("PDF")).toBeNull();
    expect(mockOwnerActive).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockPrisma.automation.findMany).not.toHaveBeenCalled();
  });

  it("stays out once the person has asked for the owner", async () => {
    mockHandedOff.mockResolvedValue(true);
    expect(await ask("PDF")).toBeNull();
  });

  // 2026-12-01: "暫停 AI 回覆" under the person's notice.
  it("stays out for someone the owner paused", async () => {
    mockPaused.mockResolvedValue(true);
    expect(await ask("PDF")).toBeNull();
    expect(mockPaused).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockPrisma.automation.findMany).not.toHaveBeenCalled();
  });

  it("works in fixed-replies-only mode too", async () => {
    mockMode.mockResolvedValue("canned");
    expect(await ask("PDF")).not.toBeNull();
  });

  // Asking someone who did comment to go and comment would be wrong: they are
  // saying the link never came, and triage re-sends it.
  it.each(["我留言了PDF", "我留言 PDF", "PDF 我已經留言了", "有留言PDF", "commented PDF"])(
    "leaves %s to triage: they already commented",
    async (text) => {
      expect(await ask(text)).toBeNull();
      expect(mockMode).not.toHaveBeenCalled();
      expect(fakeRedis.store.size).toBe(0);
    }
  );

  it("still reads 留言 剪片 as a keyword ask: they copied the instruction into a DM", async () => {
    expect(await ask("留言 剪片")).toMatchObject({ keyword: "剪片" });
  });

  it("does nothing for a message that is not a keyword ask", async () => {
    expect(await ask("PDF 要怎麼轉")).toBeNull();
    expect(mockPrisma.automation.findMany).not.toHaveBeenCalled();
  });

  it("does nothing for a keyword whose page has no link on file", async () => {
    expect(await ask("顧問")).toBeNull();
    expect(mockPrisma.automation.findMany).not.toHaveBeenCalled();
  });

  it("does nothing when no active campaign sends that page", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    expect(await ask("PDF")).toBeNull();
    expect(fakeRedis.store.size).toBe(0);
  });

  it("skips long messages without touching the database", async () => {
    expect(await ask("字".repeat(60))).toBeNull();
    expect(mockMode).not.toHaveBeenCalled();
  });

  it("returns nothing, and throws nothing, when a lookup fails", async () => {
    mockPrisma.triagePage.findMany.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(ask("PDF")).resolves.toBeNull();
    spy.mockRestore();
  });
});

// The owner's rule (2026-12-04, 「叫他去留言去拿」): a keyword typed as a DM
// is answered by asking for the comment under the reel, not with the link.
describe("commentForIt", () => {
  it("asks for the comment, with the reel's address on its own line", () => {
    expect(commentForIt("PDF", "https://www.instagram.com/reel/ABC123/")).toBe(
      "麻煩你到這支影片下面留言「PDF」 就會自動收到連結了\nhttps://www.instagram.com/reel/ABC123/"
    );
  });

  it("leaves the tracking parameters off the reel's address", () => {
    expect(
      commentForIt("外掛", "https://www.instagram.com/reel/ABC123/?igsh=xyz&utm_source=ig_web_copy_link#c")
    ).toBe("麻煩你到這支影片下面留言「外掛」 就會自動收到連結了\nhttps://www.instagram.com/reel/ABC123/");
  });

  it.each([null, "", "   ", "not a link", "javascript:alert(1)"])(
    "says 'that video' when there is no usable address (%s)",
    (url) => {
      expect(commentForIt("PDF", url)).toBe("麻煩你到那支影片下面留言「PDF」 就會自動收到連結了");
    }
  );

  it("is written in his voice: no full-width comma", () => {
    expect(commentForIt("PDF", null)).not.toContain("，");
  });
});

describe("askToComment", () => {
  const campaign: KeywordCampaign = {
    automationId: "auto_pdf",
    keyword: "PDF",
    accountId: "acct_row",
    mode: "full",
  };
  const answer = () =>
    askToComment({
      instagramAccountId: "ig_1",
      senderId: "user_1",
      messageId: "mid_1",
      messageText: "請問PDF呢",
      campaign,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.automation.findFirst.mockResolvedValue({
      postUrl: "https://www.instagram.com/reel/ABC123/",
      instagramAccount: { accessToken: "sealed" },
    });
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.triageLog.create.mockResolvedValue({ id: "row_1" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockMarkBotActivity.mockResolvedValue(undefined);
  });

  it("sends the line, marks it as the bot's, and records it as a reply", async () => {
    expect(await answer()).toBe(true);
    expect(mockMarkBotActivity).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockSendDirectMessage).toHaveBeenCalledWith(
      "plain:sealed",
      "ig_1",
      "user_1",
      "麻煩你到這支影片下面留言「PDF」 就會自動收到連結了\nhttps://www.instagram.com/reel/ABC123/"
    );
    expect(mockMarkBotActivity.mock.invocationCallOrder[0]).toBeLessThan(
      mockSendDirectMessage.mock.invocationCallOrder[0]
    );
    expect(mockPrisma.triageLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        messageId: "mid_1",
        messageText: "請問PDF呢",
        category: "keyword",
        action: "REPLIED",
        mode: "full",
        reason: "對方私訊打了留言關鍵字「PDF」：已請他到影片下面留言",
      }),
    });
  });

  it("looks the campaign up on the same account only", async () => {
    await answer();
    expect(mockPrisma.automation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "auto_pdf", instagramAccountId: "acct_row" } })
    );
  });

  it("sends nothing a second time for a message already answered", async () => {
    mockPrisma.triageLog.findUnique.mockResolvedValue({ id: "row_0" });
    expect(await answer()).toBe(true);
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockPrisma.triageLog.create).not.toHaveBeenCalled();
  });

  it("records a send that failed, and keeps triage from answering on top", async () => {
    mockSendDirectMessage.mockRejectedValue(new Error("outside of allowed window"));
    expect(await answer()).toBe(true);
    expect(mockPrisma.triageLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "FAILED", reason: "outside of allowed window" }),
    });
  });

  it("leaves the message to triage when the campaign cannot be found", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    expect(await answer()).toBe(false);
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
  });

  it("leaves the message to triage when a lookup fails before anything is sent", async () => {
    mockPrisma.triageLog.findUnique.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(answer()).resolves.toBe(false);
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("claims the message once it is sent, even if the record cannot be written", async () => {
    mockPrisma.triageLog.create.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(answer()).resolves.toBe(true);
    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("does not mind a record that a parallel run wrote first", async () => {
    mockPrisma.triageLog.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    await expect(answer()).resolves.toBe(true);
  });
});
