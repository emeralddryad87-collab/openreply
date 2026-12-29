import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  mockPrisma,
  mockSendDirectMessage,
  mockSendCard,
  mockSendOwnerAlert,
  mockGetUserFollowStatus,
  mockState,
  mockNotifyOwner,
  mockAnswerFromPages,
  mockIsAiConfigured,
  mockWriteReply,
  mockFetchImages,
  mockDropPendingDrafts,
  mockQueueAdd,
  mockWriteLine,
  mockLoadTutorials,
  mockReadAnswer,
} = vi.hoisted(() => ({
  mockPrisma: {
    instagramAccount: { findUnique: vi.fn() },
    triageLog: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    dmLog: { findMany: vi.fn(), count: vi.fn() },
    // findUnique is the lookup of the owner's course script (course.ts): it
    // finds none here, so every test runs as it did before there was one.
    triagePage: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    automation: { findFirst: vi.fn() },
  },
  mockSendDirectMessage: vi.fn(),
  mockSendCard: vi.fn(),
  mockSendOwnerAlert: vi.fn(),
  mockGetUserFollowStatus: vi.fn(),
  mockState: {
    ownerRepliedRecently: vi.fn(),
    handedOffRecently: vi.fn(),
    wasAskedHuman: vi.fn(),
    markBotActivity: vi.fn(),
    markAskedHuman: vi.fn(),
    clearAskedHuman: vi.fn(),
    markHandoff: vi.fn(),
    getOffered: vi.fn(),
    markOffered: vi.fn(),
    clearOffered: vi.fn(),
    wasAskedRegion: vi.fn(),
    markAskedRegion: vi.fn(),
    clearAskedRegion: vi.fn(),
    takeReplyNumber: vi.fn(),
    isPaused: vi.fn(),
    claimResend: vi.fn(),
    saveAttachmentUrls: vi.fn(),
    getAttachmentUrls: vi.fn(),
    isTextLinkLimited: vi.fn(),
    markTextLinkLimited: vi.fn(),
  },
  mockNotifyOwner: vi.fn(),
  mockAnswerFromPages: vi.fn(),
  mockIsAiConfigured: vi.fn(),
  mockWriteReply: vi.fn(),
  mockFetchImages: vi.fn(),
  mockDropPendingDrafts: vi.fn(),
  mockQueueAdd: vi.fn(),
  mockWriteLine: vi.fn(),
  mockLoadTutorials: vi.fn(),
  mockReadAnswer: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/client", () => ({
  sendDirectMessage: mockSendDirectMessage,
  sendDirectMessageWithLinkButton: mockSendCard,
  getUserFollowStatus: mockGetUserFollowStatus,
}));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (t: string) => `plain:${t}` }));
vi.mock("@/lib/triage/state", () => mockState);
vi.mock("@/lib/triage/notify", () => ({
  notifyOwner: mockNotifyOwner,
  sendOwnerAlert: mockSendOwnerAlert,
}));
vi.mock("@/lib/triage/ai", () => ({
  answerFromPages: mockAnswerFromPages,
  isAiConfigured: mockIsAiConfigured,
}));
vi.mock("@/lib/triage/reply", () => ({ writeReply: mockWriteReply }));
vi.mock("@/lib/triage/answer", () => ({ readAnswer: mockReadAnswer }));
vi.mock("@/lib/triage/attachments", () => ({ fetchImages: mockFetchImages }));
// The owner's own sentences are the real ones; only the writing is stubbed.
vi.mock("@/lib/triage/wording", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/triage/wording")>()),
  writeLine: mockWriteLine,
}));
vi.mock("@/lib/triage/tutorials", () => ({ loadTutorials: mockLoadTutorials }));
vi.mock("@/lib/triage/draft-store", () => ({ dropPendingDrafts: mockDropPendingDrafts }));
vi.mock("@/lib/queue/client", () => ({
  getDMQueue: () => ({ add: mockQueueAdd }),
  POSTBACK_JOB_NAME: "process-postback",
}));

import { answerHeldBack, claimTriage, resumeTriage, runTriage } from "@/lib/triage";
import { originalLine, type LineKind } from "@/lib/triage/wording";

const SIGN_OFF = "好的 如果有任何問題都歡迎來問我~";
const THANKS = "不用客氣~ 有問題都可以問我";
const THANKS_SHORT = "不用客氣~";
const QUOTA_OFFER = "我有做過省額度的教學 如果要的話我可以把連結傳給你～";
const DISCLOSURE = "是的 這是 AI 自動回覆～你是想找本人嗎？";
const HANDOFF = "好的 已經幫你轉給本人了～";

const INPUT = {
  instagramAccountId: "ig_1",
  messageId: "mid_1",
  messageText: "沒有問題",
  senderId: "user_1",
};

const FOLLOW_UP = "到這裏還明白嗎？想問下有什麽東西想學的呢？";
const STUCK = "請問你是哪一步卡住了呢？可以截圖給我看嘛？";
const WHERE_TO_START =
  "你可以先想一下你現在目前遇到最麻煩可是又最繁雜的手頭工作 比如說 email reply 或者是回訊息 或者寫報表 其實這些都是可以用 Claude 自動化的";
const USE_COMPUTER = "這個要用電腦才能做 手機目前沒辦法～";

const PRIOR_LOG = {
  commenterName: "fan",
  automation: {
    id: "auto_1",
    isActive: true,
    keywords: ["音效"],
    followUpEnabled: true,
    followUpMessage: FOLLOW_UP,
    trackedLinks: [{ destinationUrl: "https://example.com/page" }],
  },
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the message under test was claimed. */
const CLAIMED_AT = new Date("2026-11-25T03:00:00Z");

/** The account row as triage reads it, with the given stored mode (null = no setting row). */
function setMode(mode: string | null) {
  mockPrisma.instagramAccount.findUnique.mockResolvedValue({
    id: "acct_row",
    instagramId: "ig_1",
    accessToken: "enc",
    triageSetting: mode === null ? null : { mode },
  });
}

type CountWhere = {
  action?: unknown;
  OR?: unknown[];
  category?: { in: string[] };
  replyText?: unknown;
  createdAt?: { gte: Date };
};

// "Said once" goes by the kind of line, whatever its words were that time.
const KIND_OF_LINE: Record<string, string> = {
  [SIGN_OFF]: "no_problem",
  [THANKS]: "thanks",
  [THANKS_SHORT]: "thanks",
  [QUOTA_OFFER]: "quota",
  [DISCLOSURE]: "asks_if_ai",
  [HANDOFF]: "wants_human",
  [STUCK]: "stuck",
  [WHERE_TO_START]: "where_to_start",
  [USE_COMPUTER]: "use_computer",
};

/**
 * What the log already holds for this sender: how many automatic replies in
 * the last 24h, which fixed lines were among them (by their original
 * sentence, or by kind), how many of their questions are still waiting for
 * the owner, and whether a line that invites questions, or the answer to
 * "is this an AI?", went out a moment ago.
 */
function alreadySent({
  replies = 0,
  lines = [] as string[],
  waitingOnOwner = 0,
  invitedJustNow = false,
  disclosedJustNow = false,
  talkedWith = false,
  copySent = false,
} = {}) {
  const kinds = lines.map((line) => KIND_OF_LINE[line] ?? line);
  mockPrisma.triageLog.count.mockImplementation(async ({ where }: { where: CountWhere }) => {
    // Whether this person was talked with before (isKnown).
    if (where.OR) return talkedWith ? 1 : 0;
    if (where.action === "ESCALATED") return waitingOnOwner;
    // Whether the Google Docs copy has gone to them already (copySent).
    if (where.replyText && typeof where.replyText === "object" && "contains" in where.replyText) {
      return copySent ? 1 : 0;
    }
    // No kind asked for: every automatic reply of the day, for the cap.
    if (!where.category) return replies;
    // Kinds inside a short window: did one of them go out a moment ago?
    if (where.replyText === undefined) {
      const asked = where.category.in.includes("asks_if_ai") ? disclosedJustNow : invitedJustNow;
      return asked ? 1 : 0;
    }
    // "Said once": a line of one of these kinds, today.
    return where.category.in.some((kind) => kinds.includes(kind)) ? 1 : 0;
  });
}

// Every test starts with no model-written line (the owner's own sentence goes
// out, as it did before lines were written), no tutorials, and no offer.
beforeEach(() => {
  // Nobody has been sent a link by button before, or is known to follow,
  // unless a test says so.
  mockPrisma.dmLog.count.mockReset();
  mockPrisma.dmLog.count.mockResolvedValue(0);
  mockGetUserFollowStatus.mockReset();
  mockGetUserFollowStatus.mockResolvedValue(null);
  mockWriteLine.mockReset();
  mockWriteLine.mockImplementation(async ({ kind }: { kind: LineKind }) => ({
    line: originalLine(kind),
    written: false,
  }));
  mockLoadTutorials.mockReset();
  mockLoadTutorials.mockResolvedValue([]);
  // No answer read unless a test says what the model made of it.
  mockReadAnswer.mockReset();
  mockReadAnswer.mockResolvedValue({ answer: "other", more: false });
  mockState.wasAskedRegion.mockReset();
  mockState.wasAskedRegion.mockResolvedValue(false);
  mockState.markAskedRegion.mockReset();
  mockState.markAskedRegion.mockResolvedValue(undefined);
  mockState.clearAskedRegion.mockReset();
  mockState.clearAskedRegion.mockResolvedValue(undefined);
  // No reply is counted unless a test says which one it is: it then goes
  // out exactly as it was written.
  mockState.takeReplyNumber.mockReset();
  mockState.takeReplyNumber.mockResolvedValue(undefined);
  mockState.isPaused.mockReset();
  mockState.isPaused.mockResolvedValue(false);
  // No reply written unless a test asks for one: the message is then the
  // owner's, which is also what a writer that fails looks like.
  mockWriteReply.mockReset();
  mockWriteReply.mockResolvedValue(null);
  mockFetchImages.mockReset();
  mockFetchImages.mockResolvedValue([]);
  mockState.saveAttachmentUrls.mockReset();
  mockState.saveAttachmentUrls.mockResolvedValue(undefined);
  mockState.getAttachmentUrls.mockReset();
  mockState.getAttachmentUrls.mockResolvedValue([]);
});

/** What the reply writer decided, for a test to hand back. */
const wrote = (over: Record<string, unknown> = {}) => ({
  reply: "",
  owner: false,
  resend: false,
  wontOpen: false,
  offeredKey: null,
  seen: "",
  why: "",
  hold: null,
  ...over,
});

/** The count calls that decide the daily cap and "said once": not the other two. */
function replyCounts() {
  return mockPrisma.triageLog.count.mock.calls
    .map((call) => call[0].where as CountWhere)
    .filter((where: CountWhere) => where.action !== "ESCALATED" && !where.OR);
}

/** The row written to claim the message, before any decision is made. */
function claimed() {
  return mockPrisma.triageLog.create.mock.calls[0][0].data;
}

/** The decision written onto the claimed row. */
function logged() {
  return mockPrisma.triageLog.update.mock.calls[0][0].data;
}

function nothingWritten() {
  expect(mockPrisma.triageLog.create).not.toHaveBeenCalled();
  expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
}

const sent = () => mockSendDirectMessage.mock.calls.map((call) => call[3]);
const send = (messageText: string) => runTriage({ ...INPUT, messageText });

describe("runTriage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    // No draft unless a test asks for one, which is also what a model that
    // declines to write one looks like.
    mockDropPendingDrafts.mockResolvedValue(0);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      {
        key: "K36",
        title: "三個音效外掛",
        content: "安裝步驟…",
        url: "https://example.com/page",
        keywords: ["音效"],
      },
    ]);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markAskedHuman.mockResolvedValue(undefined);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.markHandoff.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markOffered.mockResolvedValue(undefined);
    mockState.clearOffered.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("when it must not touch the message", () => {
    it("does nothing when the account's mode is off", async () => {
      setMode("off");
      expect(await runTriage(INPUT)).toBeNull();
      expect(mockPrisma.dmLog.findMany).not.toHaveBeenCalled();
      nothingWritten();
      expect(sent()).toEqual([]);
    });

    it("is off for an account that has never touched the setting", async () => {
      setMode(null);
      expect(await runTriage(INPUT)).toBeNull();
      expect(sent()).toEqual([]);
    });

    it("treats an unrecognised stored mode as off", async () => {
      setMode("banana");
      expect(await runTriage(INPUT)).toBeNull();
      nothingWritten();
    });

    it("does nothing for an account it does not know", async () => {
      mockPrisma.instagramAccount.findUnique.mockResolvedValue(null);
      expect(await runTriage(INPUT)).toBeNull();
      nothingWritten();
    });

    it("leaves a reply to a Story alone, without even looking the account up", async () => {
      expect(await runTriage({ ...INPUT, isStoryReply: true })).toBeNull();
      expect(mockPrisma.instagramAccount.findUnique).not.toHaveBeenCalled();
      nothingWritten();
      expect(sent()).toEqual([]);
    });

    it("never replies to, notifies about, or records someone who was not sent a campaign DM", async () => {
      mockPrisma.dmLog.findMany.mockResolvedValue([]);
      expect(await send("想找你合作")).toBeNull();
      nothingWritten();
      expect(sent()).toEqual([]);
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("only counts campaign DMs that were sent to this person recently", async () => {
      const before = Date.now();
      await runTriage(INPUT);
      const where = mockPrisma.dmLog.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        instagramAccountId: "acct_row",
        commenterId: "user_1",
        status: "SENT",
      });
      const cutoff = where.dmSentAt.gte.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 14 * DAY_MS);
      expect(cutoff).toBeLessThanOrEqual(Date.now() - 14 * DAY_MS);
    });

    // Instagram did not deliver the message their comment should have got.
    it("answers someone whose campaign DM failed", async () => {
      mockPrisma.dmLog.findMany.mockImplementation(async (args: { where: { status: string } }) =>
        args.where.status === "FAILED" ? [PRIOR_LOG] : []
      );
      expect(await send("沒收到連結")).toMatchObject({ category: "missing_link" });
      const where = mockPrisma.dmLog.findMany.mock.calls[1][0].where;
      expect(where).toMatchObject({ commenterId: "user_1", status: "FAILED" });
      expect(Date.now() - where.createdAt.gte.getTime()).toBeLessThan(14 * DAY_MS + 5000);
    });

    it("lets the eligibility window be changed", async () => {
      vi.stubEnv("TRIAGE_ELIGIBLE_DAYS", "3");
      await runTriage(INPUT);
      const cutoff = mockPrisma.dmLog.findMany.mock.calls[0][0].where.dmSentAt.gte.getTime();
      expect(Date.now() - cutoff).toBeLessThan(3 * DAY_MS + 5000);
      expect(Date.now() - cutoff).toBeGreaterThanOrEqual(3 * DAY_MS);
    });
  });

  describe("handling each message once", () => {
    it("claims the message with a pending row before it sends anything", async () => {
      await runTriage(INPUT);
      expect(claimed()).toMatchObject({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        messageId: "mid_1",
        messageText: "沒有問題",
        action: "PENDING",
        mode: "full",
      });
      expect(mockPrisma.triageLog.create.mock.invocationCallOrder[0]).toBeLessThan(
        mockSendDirectMessage.mock.invocationCallOrder[0]
      );
      expect(mockPrisma.triageLog.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "log_1" } })
      );
    });

    it("stops when another run already claimed the same message", async () => {
      mockPrisma.triageLog.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
      );
      expect(await runTriage(INPUT)).toBeNull();
      expect(sent()).toEqual([]);
      expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
    });

    it("sends nothing when the claim fails for any other reason", async () => {
      mockPrisma.triageLog.create.mockRejectedValue(new Error("db down"));
      await expect(runTriage(INPUT)).resolves.toBeNull();
      expect(sent()).toEqual([]);
    });

    it("keeps an over-long message out of the log in full", async () => {
      await send("字".repeat(5000));
      expect(claimed().messageText.length).toBe(2000);
    });
  });

  describe("1. no questions / all clear / got it", () => {
    it.each(["沒有問題", "沒問題", "都很清楚", "都理解", "了解", "目前沒有什麼問題喔 都清楚謝謝你"])(
      "answers %s with the owner's sign-off line",
      async (messageText) => {
        const outcome = await send(messageText);
        expect(outcome?.action).toBe("REPLIED");
        expect(mockSendDirectMessage).toHaveBeenCalledWith("plain:enc", "ig_1", "user_1", SIGN_OFF);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
        expect(mockNotifyOwner).not.toHaveBeenCalled();
        expect(logged()).toMatchObject({ category: "no_problem", action: "REPLIED" });
      }
    );

    // The owner's rule (11-25): someone who followed but did not tap the button
    // again is sent the link, not told about the button.
    it.each(["已追蹤", "我追蹤了喔", "您好! 我已追蹤", "hi 已經追蹤了"])(
      "sends the campaign again to someone who types %s, and lets the worker check the follow",
      async (messageText) => {
        const outcome = await send(messageText);

        expect(outcome).toEqual({
          category: "followed",
          action: "REPLIED",
          replyText: "〔重傳連結〕",
        });
        expect(mockQueueAdd).toHaveBeenCalledWith(
          "process-postback",
          {
            instagramAccountId: "ig_1",
            userId: "user_1",
            payload: "followcheck:auto_1",
            strictFollow: true,
            plainText: true,
          },
          { jobId: "triage_send_auto_1_log_1" }
        );
        // Triage itself types nothing: the campaign's own message goes out.
        expect(sent()).toEqual([]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
        // The owner hears of it all the same, without his phone ringing: his rule (11-26).
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
        expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
          reason: "對方打字說已經追蹤，已經幫他重傳了：有追蹤的拿到連結，沒追蹤的先請他追蹤",
          handled: { kind: "did", text: "已用純文字重傳他那支的連結（還沒追蹤的話，是先請他追蹤）" },
        });
        expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: false });
      }
    );

    it("tells the owner instead when he is in the conversation himself: the person is waiting", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await send("已追蹤");
      expect(outcome).toMatchObject({ category: "followed", action: "SKIPPED_OWNER_ACTIVE" });
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("does that once a day: typed again, the owner looks", async () => {
      mockState.claimResend.mockResolvedValue(false);
      const outcome = await send("追蹤了");
      expect(outcome).toMatchObject({ category: "followed", action: "ESCALATED" });
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("sends someone who followed but got nothing to the owner", async () => {
      const outcome = await send("已追蹤可是沒有收到連結");
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("answers thanks with the thanks line", async () => {
      await send("謝謝你！");
      expect(sent()).toEqual([THANKS]);
    });

    it("sends the sign-off line when the model recognises a sign-off the phrase list missed", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "no_question",
        answer: null,
        reason: "對方表示沒有問題且感謝",
      });
      const outcome = await send("目前沒有問麽問題哦，都清楚。");
      expect(outcome?.action).toBe("REPLIED");
      expect(sent()).toEqual([SIGN_OFF]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
      expect(logged()).toMatchObject({
        category: "no_problem",
        reason: "對方表示沒有問題且感謝",
      });
    });

    it("sends the thanks line when the model recognises a thank-you", async () => {
      mockAnswerFromPages.mockResolvedValue({ category: "thanks", answer: null, reason: "道謝" });
      await send("哇這個超實用 太感動了");
      expect(sent()).toEqual([THANKS]);
      expect(logged().category).toBe("thanks");
    });

    it.each([
      "都清楚了，不過可以再傳一次連結嗎",
      "沒有問題了，請問之後還會出進階版",
      "謝謝你，另外想知道怎麼匯出",
      "謝謝 " + "真的很感謝你的分享".repeat(8),
    ])("hands %s to the owner even if the model calls it a sign-off", async (messageText) => {
      mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "r" });
      const outcome = await send(messageText);
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("says the sign-off line once: a second sign-off within 24h gets no reply", async () => {
      alreadySent({ replies: 1, lines: [SIGN_OFF] });
      const outcome = await send("了解");
      expect(outcome?.action).toBe("IGNORED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("still thanks someone who already got the sign-off line", async () => {
      alreadySent({ replies: 1, lines: [SIGN_OFF] });
      await send("謝謝");
      expect(sent()).toEqual([THANKS]);
    });

    it.each(["可以", "好的", "ok", "👍", "嗯嗯"])(
      "answers a bare %s with the sign-off line too: it is the reply to 'does that make sense?'",
      async (messageText) => {
        const outcome = await send(messageText);
        expect(outcome).toMatchObject({ category: "ack", action: "REPLIED" });
        expect(sent()).toEqual([SIGN_OFF]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
        expect(mockNotifyOwner).not.toHaveBeenCalled();
      }
    );

    it("leaves a bare acknowledgement of the sign-off line itself alone", async () => {
      alreadySent({ replies: 1, lines: [SIGN_OFF] });
      const outcome = await send("好的");
      expect(outcome).toMatchObject({ category: "ack", action: "IGNORED" });
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it.each(["等下才试试", "還沒試", "不會", "還好"])(
      "closes with the sign-off line when the sender says %s",
      async (messageText) => {
        await send(messageText);
        expect(sent()).toEqual([SIGN_OFF]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
      }
    );

    it("marks the conversation bot-active before it sends, so its own echo is not read as the owner", async () => {
      await runTriage(INPUT);
      expect(mockState.markBotActivity).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockState.markBotActivity.mock.invocationCallOrder[0]).toBeLessThan(
        mockSendDirectMessage.mock.invocationCallOrder[0]
      );
    });
  });

  describe("2. a question about what is on the link", () => {
    it("only looks at pages that belong to this account", async () => {
      await send("這個要怎麼裝");
      expect(mockPrisma.triagePage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ instagramAccountId: "acct_row" }),
        })
      );
    });

    it("answers from the page, in the answer's own words and nothing added", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步貼指令就會裝好。",
        reason: "頁面第一步",
      });
      const outcome = await send("這個音效要怎麼裝");
      expect(outcome?.action).toBe("REPLIED");
      expect(sent()).toEqual(["照第一步貼指令就會裝好。"]);
      expect(mockAnswerFromPages).toHaveBeenCalledWith(
        "這個音效要怎麼裝",
        [{ title: "三個音效外掛", content: "安裝步驟…" }],
        FOLLOW_UP,
        []
      );
      expect(logged()).toMatchObject({ category: "page_question", pageKey: "K36" });
    });

    it("answers a second question too: only fixed lines are said once", async () => {
      alreadySent({ replies: 1, lines: ["照第一步貼指令就會裝好。"] });
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步貼指令就會裝好。",
        reason: "頁面第一步",
      });
      expect((await send("所以是貼第一步的指令嗎"))?.action).toBe("REPLIED");
    });

    it("escalates instead of failing when the model call throws", async () => {
      mockAnswerFromPages.mockRejectedValue(new Error("model down"));
      const outcome = await send("這個要怎麼裝");
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(logged().reason).toBe("model down");
    });

    it("escalates without calling the model when no model is configured", async () => {
      mockIsAiConfigured.mockReturnValue(false);
      const outcome = await send("這個音效要怎麼裝");
      expect(outcome?.action).toBe("ESCALATED");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalled();
    });

    it("skips the model in fixed-replies-only mode and escalates real questions", async () => {
      setMode("canned");
      const outcome = await send("這個音效要怎麼裝");
      expect(outcome?.action).toBe("ESCALATED");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalled();
    });
  });

  describe("stuck, new to AI, and phones", () => {
    it.each(["不知道如何使用", "看不懂", "覺得難", "天哪，好複雜", "沒有很清楚"])(
      "asks %s which step they are stuck on, and for a screenshot",
      async (messageText) => {
        const outcome = await send(messageText);
        expect(outcome).toMatchObject({ category: "stuck", action: "REPLIED" });
        expect(sent()).toEqual([STUCK]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
        expect(mockNotifyOwner).not.toHaveBeenCalled();
      }
    );

    it("asks the same when the model sees that a short reply means it was hard", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "stuck",
        answer: null,
        reason: "我們問會不會難，對方回有點",
      });
      await send("有點");
      expect(sent()).toEqual([STUCK]);
      expect(mockAnswerFromPages.mock.calls[0][2]).toBe(FOLLOW_UP);
    });

    it("does not pass on a follow-up question the campaign has switched off", async () => {
      mockPrisma.dmLog.findMany.mockResolvedValue([
        { ...PRIOR_LOG, automation: { ...PRIOR_LOG.automation, followUpEnabled: false } },
      ]);
      await send("有點");
      expect(mockAnswerFromPages.mock.calls[0][2]).toBeNull();
    });

    it("answers a concrete question from the page instead of asking where they are stuck", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "解壓縮後照第二步做。",
        reason: "頁面第二步",
      });
      await send("下載好ZIP然後呢？");
      expect(sent()).toEqual(["解壓縮後照第二步做。"]);
    });

    it("tells someone who has just subscribed where to begin, in the owner's words", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "where_to_start",
        answer: null,
        reason: "剛訂閱，不知道怎麼更進一步運用",
      });
      const outcome = await send("我目前只有訂閱GPT plus\n用了蠻長一段時間\n不太清楚可以怎麼更進一步運用");
      expect(outcome).toMatchObject({ category: "where_to_start", action: "REPLIED" });
      expect(sent()).toEqual([WHERE_TO_START]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("tells someone who asks about using a phone to use a computer", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "device",
        answer: null,
        reason: "問手機能不能用",
      });
      const outcome = await send("这个是必须要有Claude code 才能够用的对吧？如果在电话使用的话呢？");
      expect(outcome).toMatchObject({ category: "use_computer", action: "REPLIED" });
      expect(sent()).toEqual([USE_COMPUTER]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("hands someone who is still stuck after being asked to the owner, rather than going quiet", async () => {
      alreadySent({ replies: 1, lines: [STUCK] });
      const outcome = await send("還是看不懂");
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ messageText: "還是看不懂", reason: "問過哪一步卡住了，對方還是說不會" });
    });

    it("does not repeat the phone line or the where-to-start line to the same person", async () => {
      alreadySent({ replies: 1, lines: [USE_COMPUTER] });
      mockAnswerFromPages.mockResolvedValue({ category: "device", answer: null, reason: "r" });
      const outcome = await send("所以手機真的不行嗎");
      expect(outcome?.action).toBe("IGNORED");
      expect(sent()).toEqual([]);
    });
  });

  describe("pictures and files", () => {
    const picture = { ...INPUT, messageText: "", attachmentKind: "image" as const };

    it("tells the owner about a picture it could not get to look at", async () => {
      const outcome = await runTriage(picture);
      expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
      expect(sent()).toEqual([]);
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ senderName: "fan", messageText: "［圖片］" });
      expect(claimed().messageText).toBe("［圖片］");
    });

    it("does not treat a picture as an acknowledgement, even though it has no words", async () => {
      const outcome = await runTriage(picture);
      expect(outcome?.category).not.toBe("ack");
    });

    it("passes every picture on without forcing the phone to ring each time", async () => {
      await runTriage(picture);
      expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: false });
    });

    it("leaves pictures from people who were not sent a campaign DM alone", async () => {
      mockPrisma.dmLog.findMany.mockResolvedValue([]);
      expect(await runTriage(picture)).toBeNull();
      nothingWritten();
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("still flags a picture in a conversation the owner is handling", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await runTriage(picture);
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });

  describe("the other account's own auto-reply", () => {
    const AWAY = "謝謝你傳送訊息給我們。我們將盡快與你聯絡。";

    it("gets no reply and no notice", async () => {
      const outcome = await send(AWAY);
      expect(outcome).toMatchObject({ category: "auto_reply", action: "IGNORED" });
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
    });

    it("gets no notice even in a conversation the owner is handling by hand", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await send("感謝你送來的訊息，現在不是真人回復");
      expect(outcome).toMatchObject({ category: "auto_reply", action: "IGNORED" });
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("is still written to the log, so the owner can see what was left out", async () => {
      await send(AWAY);
      expect(logged()).toMatchObject({ category: "auto_reply", action: "IGNORED" });
      expect(claimed().messageText).toBe(AWAY);
    });

    it("is also left alone when only the model can tell it is automatic", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "auto_reply",
        answer: null,
        reason: "店家的離線訊息",
      });
      const outcome = await send("本店今日公休，明日恢復服務，造成不便敬請見諒");
      expect(outcome).toMatchObject({ category: "auto_reply", action: "IGNORED" });
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("does not swallow a real person asking whether the replies are automatic", async () => {
      await send("這是自動回覆嗎");
      expect(sent()).toEqual([DISCLOSURE]);
    });
  });

  describe("3. collaboration, courses and everything else", () => {
    it.each(["想找你合作 請問價格是多少", "你有開課嗎 想報名你的課程"])(
      "sends nothing for %s and tells the owner",
      async (messageText) => {
        mockAnswerFromPages.mockResolvedValue({
          category: "other",
          answer: null,
          reason: "合作或課程，要本人回",
        });
        const outcome = await send(messageText);
        expect(outcome?.action).toBe("ESCALATED");
        expect(sent()).toEqual([]);
        expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
            senderId: "user_1",
            senderName: "fan",
            messageText,
            reason: "合作或課程，要本人回",
          });
      }
    );

    it("does not mark the conversation bot-active when it only tells the owner", async () => {
      await send("想找你合作");
      expect(mockState.markBotActivity).not.toHaveBeenCalled();
    });

    it("passes every such message on, and leaves how often the phone rings to the notice", async () => {
      const outcome = await send("想找你合作");
      expect(outcome?.action).toBe("ESCALATED");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: false });
    });
  });

  describe("what the page does not answer", () => {
    const other = (reason = "頁面沒有寫") =>
      mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason });
    const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
      mock.mock.invocationCallOrder[0];
    const ANSWER = "裝好後在終端機打 claude --version，有跳版本號就是成功了哦～";

    beforeEach(() => {
      other();
      mockWriteReply.mockResolvedValue(wrote({ reply: ANSWER, why: "回答怎麼確認安裝" }));
    });

    // The owner's rule (11-29): asked how something works, he asks the model
    // too. So it answers, and he is told afterwards.
    it("is answered by the model, without a draft, and the owner is told what was said", async () => {
      const outcome = await send("裝好之後要怎麼確認有成功");

      expect(outcome).toEqual({ category: "other", action: "REPLIED", replyText: ANSWER });
      expect(sent()).toEqual([ANSWER]);
      expect(logged()).toMatchObject({
        category: "other",
        action: "REPLIED",
        replyText: ANSWER,
        reason: "回答怎麼確認安裝",
      });
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0]).toEqual([
        {
          instagramAccountId: "ig_1",
          senderId: "user_1",
          senderName: "fan",
          messageText: "裝好之後要怎麼確認有成功",
          reason: "回答怎麼確認安裝",
          // The row the pause button under the notice points at.
          logId: "log_1",
          handled: { kind: "auto", text: ANSWER },
        },
        { ring: false },
      ]);
    });

    it("marks the conversation bot-active first, and tells the owner only once the reply is out", async () => {
      await send("裝好之後要怎麼確認有成功");
      expect(order(mockState.markBotActivity)).toBeLessThan(order(mockSendDirectMessage));
      expect(order(mockSendDirectMessage)).toBeLessThan(order(mockNotifyOwner));
    });

    it("gives the writer the message, why it was left, the page, the question we asked and the tutorials", async () => {
      mockLoadTutorials.mockResolvedValue([
        { key: "K26", title: "讓 Claude 幫你剪影片：我的做法" },
        { key: "K36", title: "三個音效外掛" },
      ]);
      await send("裝好之後要怎麼確認有成功");

      expect(mockWriteReply).toHaveBeenCalledTimes(1);
      expect(mockWriteReply.mock.calls[0][0]).toEqual({
        message: "裝好之後要怎麼確認有成功",
        reason: "頁面沒有寫",
        pages: [{ title: "三個音效外掛", url: "https://example.com/page", content: "安裝步驟…" }],
        history: [],
        asked: FOLLOW_UP,
        // Without the one the person already holds.
        tutorials: [{ key: "K26", title: "讓 Claude 幫你剪影片：我的做法" }],
        images: [],
        link: null,
      });
    });

    it("gives the writer today's conversation, oldest first, with only what really went out", async () => {
      // Newest first, as the query returns them.
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "多少錢", action: "ESCALATED", replyText: "一份沒送出的草稿" },
        { messageText: "有課嗎", action: "SENT_BY_OWNER", replyText: "有的～你想學哪方面？" },
        { messageText: "謝謝", action: "REPLIED", replyText: THANKS },
        { messageText: "在嗎", action: "SKIPPED_CAP", replyText: "沒發出去的" },
      ]);
      await send("裝好之後要怎麼確認有成功");

      expect(mockWriteReply.mock.calls[0][0].history).toEqual([
        { from: "them", text: "在嗎" },
        { from: "them", text: "謝謝" },
        { from: "us", text: THANKS },
        { from: "them", text: "有課嗎" },
        { from: "us", text: "有的～你想學哪方面？" },
        { from: "them", text: "多少錢" },
      ]);
      const { where } = mockPrisma.triageLog.findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        id: { notIn: ["log_1"] },
      });
    });

    it("keeps the sorting step's reason when the writer gives none", async () => {
      mockWriteReply.mockResolvedValue(wrote({ reply: ANSWER }));
      await send("裝好之後要怎麼確認有成功");
      expect(logged().reason).toBe("頁面沒有寫");
    });

    it("answers someone who is still stuck after being asked which step", async () => {
      alreadySent({ lines: [STUCK] });
      const outcome = await send("還是看不懂");

      expect(outcome?.action).toBe("REPLIED");
      expect(sent()).toEqual([ANSWER]);
      expect(mockWriteReply.mock.calls[0][0]).toMatchObject({
        message: "還是看不懂",
        reason: "問過哪一步卡住了，對方還是說不會",
      });
    });

    it("counts toward the day's automatic replies: past the limit the owner is told instead", async () => {
      alreadySent({ replies: 20 });
      const outcome = await send("裝好之後要怎麼確認有成功");

      expect(outcome?.action).toBe("SKIPPED_CAP");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
    });

    // Nobody approved the reply, so nobody would know it never arrived.
    it("tells the owner when Instagram refuses the reply, and does not call it handled", async () => {
      mockSendDirectMessage.mockRejectedValue(new Error("Meta said no"));
      const outcome = await send("裝好之後要怎麼確認有成功");

      expect(outcome?.action).toBe("FAILED");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
        reason: "AI 寫了回覆，但 Instagram 沒有送出去，請到 IG 看一下",
      });
      expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
    });

    describe("when the message is the owner's", () => {
      beforeEach(() => {
        mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "對方想談合作，要你本人回" }));
      });

      it("sends nothing, and tells him why", async () => {
        const outcome = await send("想找你合作");

        expect(outcome).toEqual({ category: "other", action: "ESCALATED", replyText: null });
        expect(sent()).toEqual([]);
        expect(mockState.markBotActivity).not.toHaveBeenCalled();
        expect(logged()).toMatchObject({
          action: "ESCALATED",
          replyText: null,
          reason: "對方想談合作，要你本人回",
        });
        expect(mockNotifyOwner.mock.calls[0]).toEqual([
          {
            instagramAccountId: "ig_1",
            senderId: "user_1",
            senderName: "fan",
            messageText: "想找你合作",
            reason: "對方想談合作，要你本人回",
            logId: "log_1",
          },
          { ring: false },
        ]);
      });

      it("leaves a draft already waiting under the notice where it is", async () => {
        await send("想找你合作");
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("draft");
        expect(mockDropPendingDrafts).not.toHaveBeenCalled();
      });
    });

    it("is the owner's when the writer has nothing: it failed, or said nothing usable", async () => {
      mockWriteReply.mockResolvedValue(null);
      const outcome = await send("c");

      expect(outcome).toEqual({ category: "other", action: "ESCALATED", replyText: null });
      expect(logged().reason).toBe("頁面沒有寫");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
    });

    it("is the owner's when the writer blows up", async () => {
      mockWriteReply.mockRejectedValue(new Error("writer blew up"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const outcome = await send("裝好之後要怎麼確認有成功");
      errorSpy.mockRestore();

      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    // A reply that hands out a tutorial page's own address, say: that link is
    // the campaign's to send. It is kept for the owner, as every reply once was.
    describe("a reply that may not go out by itself", () => {
      const HELD = "連結在這裡哦～ https://example.com/page";

      beforeEach(() => {
        mockWriteReply.mockResolvedValue(
          wrote({ reply: HELD, why: "對方要連結", hold: "回覆裡貼了教學頁的連結，要你看過才發" })
        );
      });

      it("is shown to the owner as a draft, and nothing is sent", async () => {
        const outcome = await send("可以再給我一次連結嗎");

        expect(outcome).toEqual({ category: "other", action: "ESCALATED", replyText: HELD });
        expect(sent()).toEqual([]);
        expect(mockState.markBotActivity).not.toHaveBeenCalled();
        expect(logged()).toMatchObject({
          action: "ESCALATED",
          replyText: HELD,
          reason: "對方要連結｜回覆裡貼了教學頁的連結，要你看過才發",
        });
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
        expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
          draft: { logId: "log_1", text: HELD, at: CLAIMED_AT.getTime() },
        });
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
      });

      it("is written onto the row before the notice goes out, so its buttons always find it", async () => {
        await send("可以再給我一次連結嗎");
        expect(order(mockPrisma.triageLog.update)).toBeLessThan(order(mockNotifyOwner));
      });

      it("replaces the drafts of this person's earlier messages, and only earlier ones", async () => {
        await send("可以再給我一次連結嗎");
        expect(mockDropPendingDrafts).toHaveBeenCalledTimes(1);
        expect(mockDropPendingDrafts).toHaveBeenCalledWith(
          { accountId: "acct_row", senderId: "user_1" },
          { olderThan: CLAIMED_AT }
        );
        expect(order(mockDropPendingDrafts)).toBeLessThan(order(mockPrisma.triageLog.update));
      });

      it("still hands the message over when an old draft cannot be dropped", async () => {
        mockDropPendingDrafts.mockRejectedValue(new Error("db blip"));
        const outcome = await send("可以再給我一次連結嗎");
        expect(outcome?.action).toBe("ESCALATED");
        expect(mockNotifyOwner.mock.calls[0][0].draft).toMatchObject({ text: HELD });
      });

      it("still tells the owner, plainly, when the draft cannot be stored", async () => {
        mockPrisma.triageLog.update.mockRejectedValue(new Error("db blip"));
        await expect(send("可以再給我一次連結嗎")).resolves.toBeNull();

        expect(sent()).toEqual([]);
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
        // No buttons for a draft that is not there to be sent.
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("draft");
      });
    });

    describe("the writer is not asked", () => {
      afterEach(() => {
        expect(mockWriteReply).not.toHaveBeenCalled();
      });

      it("in a dry run, where nothing may go out", async () => {
        setMode("dry_run");
        const outcome = await send("裝好之後要怎麼確認有成功");
        expect(outcome?.action).toBe("ESCALATED");
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
      });

      it("in canned mode, which uses no model", async () => {
        setMode("canned");
        await send("裝好之後要怎麼確認有成功");
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      });

      it("when no model is configured", async () => {
        mockIsAiConfigured.mockReturnValue(false);
        await send("裝好之後要怎麼確認有成功");
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      });

      it("when the model has just failed on this message", async () => {
        mockAnswerFromPages.mockRejectedValue(new Error("AI 呼叫失敗（test 回 429）"));
        const outcome = await send("裝好之後要怎麼確認有成功");
        expect(outcome?.action).toBe("ESCALATED");
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      });

      it("when the sender asks for the owner in person: they get the fixed line, the owner a ring", async () => {
        await send("我要找本人");
        expect(sent()).toEqual([HANDOFF]);
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("draft");
        expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: true });
      });

      it("while the owner is answering by hand — and the draft from before is dropped and taken off the notice", async () => {
        mockState.ownerRepliedRecently.mockResolvedValue(true);
        const outcome = await send("那預算大概多少");

        expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
        expect(sent()).toEqual([]);
        expect(mockDropPendingDrafts).toHaveBeenCalledWith(
          { accountId: "acct_row", senderId: "user_1" },
          {}
        );
        expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ draft: null });
      });

      it("after the sender asked for the owner — the draft from before is left for the owner to decide", async () => {
        mockState.handedOffRecently.mockResolvedValue(true);
        const outcome = await send("那預算大概多少");

        expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
        expect(mockDropPendingDrafts).not.toHaveBeenCalled();
        expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("draft");
      });
    });

    it("drops the earlier draft even for a pleasantry the owner is not told about", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      await send("謝謝");
      expect(mockDropPendingDrafts).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("keeps handling the message when the owner is active and the old draft cannot be dropped", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      mockDropPendingDrafts.mockRejectedValue(new Error("db blip"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const outcome = await send("那預算大概多少");
      errorSpy.mockRestore();
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });

  describe("4. is this an AI?", () => {
    it.each(["你是AI嗎", "是機器人嗎？", "這是自動回覆嗎", "是本人回的嗎", "真人嗎"])(
      "always says yes to %s and asks whether they want the owner",
      async (messageText) => {
        const outcome = await send(messageText);
        expect(outcome).toMatchObject({ category: "asks_if_ai", action: "REPLIED" });
        expect(sent()).toEqual([DISCLOSURE]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
        expect(mockState.markAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
      }
    );

    it("says so in fixed-replies-only mode as well", async () => {
      setMode("canned");
      await send("你是機器人嗎");
      expect(sent()).toEqual([DISCLOSURE]);
    });

    it("says so again if asked again: the disclosure is never withheld", async () => {
      alreadySent({ replies: 1, lines: [DISCLOSURE] });
      await send("所以是AI在回嗎");
      expect(sent()).toEqual([DISCLOSURE]);
    });

    it("says so when the model recognises a wording the patterns missed", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "asks_if_ai",
        answer: null,
        reason: "對方在問是不是機器人回覆",
      });
      await send("感覺不像本人在打字欸");
      expect(sent()).toEqual([DISCLOSURE]);
      expect(mockState.markAskedHuman).toHaveBeenCalled();
    });

    it("does not mistake a question about an AI tool for this", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "免費版就可以用。",
        reason: "頁面有寫",
      });
      await send("這個 AI 要付費嗎");
      expect(sent()).toEqual(["免費版就可以用。"]);
      expect(mockState.markAskedHuman).not.toHaveBeenCalled();
    });

    it("tells the owner and says so when the sender answers yes", async () => {
      mockState.wasAskedHuman.mockResolvedValue(true);
      const outcome = await send("要");
      expect(outcome).toMatchObject({ category: "wants_human", action: "REPLIED" });
      expect(sent()).toEqual([HANDOFF]);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ senderName: "fan", messageText: "要" });
      expect(mockState.markHandoff).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockState.clearAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
    });

    it.each(["好", "好的謝謝", "嗯嗯", "麻煩了", "找本人", "ok"])(
      "reads %s as yes only because the question was just asked",
      async (messageText) => {
        mockState.wasAskedHuman.mockResolvedValue(true);
        expect((await send(messageText))?.category).toBe("wants_human");
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      }
    );

    it("makes the phone ring for a yes, even if it rang for this person a minute ago", async () => {
      mockState.wasAskedHuman.mockResolvedValue(true);
      await send("要");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: true });
    });

    it("closes with the sign-off line when the sender answers no", async () => {
      mockState.wasAskedHuman.mockResolvedValue(true);
      const outcome = await send("不用了謝謝");
      expect(outcome).toMatchObject({ category: "no_problem", action: "REPLIED" });
      expect(sent()).toEqual([SIGN_OFF]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
      expect(mockState.clearAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockState.markHandoff).not.toHaveBeenCalled();
    });

    it("carries on as usual when the next message is neither yes nor no", async () => {
      mockState.wasAskedHuman.mockResolvedValue(true);
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步做。",
        reason: "r",
      });
      await send("那這個音效要怎麼裝");
      expect(sent()).toEqual(["照第一步做。"]);
      expect(mockState.markHandoff).not.toHaveBeenCalled();
    });

    it.each(["我要找本人", "可以轉真人嗎", "請本人回覆我"])(
      "hands %s straight to the owner without asking first",
      async (messageText) => {
        const outcome = await send(messageText);
        expect(outcome).toMatchObject({ category: "wants_human", action: "REPLIED" });
        expect(sent()).toEqual([HANDOFF]);
        expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
        expect(mockState.markHandoff).toHaveBeenCalled();
      }
    );

    it("hands over when the model recognises the request", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "wants_human",
        answer: null,
        reason: "對方想跟創作者本人對話",
      });
      await send("有辦法直接跟老師本尊聊嗎");
      expect(sent()).toEqual([HANDOFF]);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ reason: "對方想跟創作者本人對話" });
    });

    it("still tells the owner, without repeating the line, when they ask for the owner twice", async () => {
      alreadySent({ replies: 1, lines: [HANDOFF] });
      const outcome = await send("我要找本人");
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("sends nothing more to someone who asked for the owner", async () => {
      mockState.handedOffRecently.mockResolvedValue(true);
      const outcome = await send("沒有問題");
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("flags a real question from someone who is waiting for the owner", async () => {
      mockState.handedOffRecently.mockResolvedValue(true);
      await send("這個音效要怎麼裝");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });

  describe("staying out of the way", () => {
    it("stays quiet when the owner replied by hand in the last 24h", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockState.ownerRepliedRecently).toHaveBeenCalledWith("ig_1", "user_1");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("does not answer a question while the owner is in the conversation, but still flags it", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await send("這個音效要怎麼裝");
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("does not answer 'is this an AI?' for the owner, who is right there", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      await send("你是AI嗎");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("does not force a ring for that follow-up", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      await send("這個音效要怎麼裝");
      expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: false });
    });

    it("stops at the daily cap", async () => {
      alreadySent({ replies: 20 });
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("SKIPPED_CAP");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("hands a real question that hits the cap to the owner instead of dropping it", async () => {
      alreadySent({ replies: 20 });
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步做。",
        reason: "r",
      });
      const outcome = await send("那第三步的指令要貼在哪");
      expect(outcome?.action).toBe("SKIPPED_CAP");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("counts only real replies toward the cap in the live modes", async () => {
      await runTriage(INPUT);
      expect(replyCounts().length).toBeGreaterThan(0);
      for (const where of replyCounts()) {
        expect(where).toMatchObject({
          instagramAccountId: "acct_row",
          senderId: "user_1",
          action: "REPLIED",
        });
      }
    });

    it("honours a changed daily cap", async () => {
      vi.stubEnv("TRIAGE_DAILY_REPLY_CAP", "1");
      alreadySent({ replies: 1 });
      expect((await runTriage(INPUT))?.action).toBe("SKIPPED_CAP");
    });
  });

  describe("dry run", () => {
    beforeEach(() => setMode("dry_run"));

    it("sends nothing but logs what it would have sent", async () => {
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("DRY_RUN");
      expect(sent()).toEqual([]);
      expect(mockState.markBotActivity).not.toHaveBeenCalled();
      expect(claimed().mode).toBe("dry_run");
      expect(logged()).toMatchObject({ action: "DRY_RUN", replyText: SIGN_OFF });
    });

    it("shows the would-be page answer without sending it", async () => {
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步貼指令就會裝好。",
        reason: "頁面第一步",
      });
      const outcome = await send("這個音效要怎麼裝");
      expect(outcome?.action).toBe("DRY_RUN");
      expect(sent()).toEqual([]);
      expect(logged().replyText).toBe("照第一步貼指令就會裝好。");
    });

    it("does not open the 'want the owner?' question, since the sender never saw it", async () => {
      const outcome = await send("你是AI嗎");
      expect(outcome?.action).toBe("DRY_RUN");
      expect(mockState.markAskedHuman).not.toHaveBeenCalled();
    });

    it("tells the owner about a handover but does not take the conversation over", async () => {
      await send("我要找本人");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockState.markHandoff).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    it("still tells the owner about messages that need them", async () => {
      await send("想找你合作");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("applies the limits by counting its own would-be replies", async () => {
      alreadySent({ replies: 20 });
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("SKIPPED_CAP");
      expect(replyCounts()[0].action).toEqual({
        in: ["REPLIED", "DRY_RUN"],
      });
    });
  });

  describe("when something breaks", () => {
    it("logs a failed send instead of throwing", async () => {
      mockSendDirectMessage.mockRejectedValue(new Error("window closed"));
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("FAILED");
      expect(logged()).toMatchObject({ action: "FAILED", reason: "window closed" });
    });

    it("does not open the 'want the owner?' question when the disclosure failed to send", async () => {
      mockSendDirectMessage.mockRejectedValue(new Error("window closed"));
      await send("你是AI嗎");
      expect(mockState.markAskedHuman).not.toHaveBeenCalled();
    });

    it("does not send when the account has no access token", async () => {
      mockPrisma.instagramAccount.findUnique.mockResolvedValue({
        id: "acct_row",
        instagramId: "ig_1",
        accessToken: null,
        triageSetting: { mode: "canned" },
      });
      const outcome = await runTriage(INPUT);
      expect(outcome?.action).toBe("FAILED");
      expect(sent()).toEqual([]);
    });

    it("swallows unexpected errors so the job never retries", async () => {
      mockPrisma.instagramAccount.findUnique.mockRejectedValue(new Error("db down"));
      await expect(runTriage(INPUT)).resolves.toBeNull();
    });

    it("sends nothing when the conversation markers cannot be read", async () => {
      mockState.ownerRepliedRecently.mockRejectedValue(new Error("redis down"));
      await expect(runTriage(INPUT)).resolves.toBeNull();
      expect(sent()).toEqual([]);
    });

    it("swallows a failure to write the decision, after the reply already went out", async () => {
      mockPrisma.triageLog.update.mockRejectedValue(new Error("db blip"));
      await expect(runTriage(INPUT)).resolves.toBeNull();
      expect(sent()).toEqual([SIGN_OFF]);
    });
  });
});

describe("runTriage — the conversation so far", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      {
        key: "K36",
        title: "三個音效外掛",
        content: "安裝步驟…",
        url: "https://example.com/page",
        keywords: ["音效"],
      },
    ]);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markAskedHuman.mockResolvedValue(undefined);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.markHandoff.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markOffered.mockResolvedValue(undefined);
    mockState.clearOffered.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("what the model is shown", () => {
    it("gets today's earlier turns, oldest first, with only what really went out", async () => {
      // Newest first, as the query returns them.
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "欸…尚未嘗試", action: "MERGED", replyText: null },
        { messageText: "免費版的也支援嗎", action: "SENT_BY_OWNER", replyText: "不太確定呢，方便截圖嗎？" },
        { messageText: "在嗎", action: "SKIPPED_CAP", replyText: "沒發出去的" },
      ]);
      await send("所以免費版到底行不行");

      expect(mockAnswerFromPages).toHaveBeenCalledWith(
        "所以免費版到底行不行",
        [{ title: "三個音效外掛", content: "安裝步驟…" }],
        FOLLOW_UP,
        [
          { from: "them", text: "在嗎" },
          { from: "them", text: "免費版的也支援嗎" },
          { from: "us", text: "不太確定呢，方便截圖嗎？" },
          { from: "them", text: "欸…尚未嘗試" },
        ]
      );
      const { where, take } = mockPrisma.triageLog.findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        id: { notIn: ["log_1"] },
      });
      expect(Date.now() - where.createdAt.gte.getTime()).toBeLessThan(DAY_MS + 5000);
      expect(take).toBe(6);
    });

    it("looks the earlier turns up once, for the step that sorts and the one that answers", async () => {
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "多少錢", action: "ESCALATED", replyText: null },
      ]);
      await send("想找你合作");

      expect(mockPrisma.triageLog.findMany).toHaveBeenCalledTimes(1);
      expect(mockAnswerFromPages.mock.calls[0][3]).toEqual([{ from: "them", text: "多少錢" }]);
      expect(mockWriteReply.mock.calls[0][0].history).toEqual([{ from: "them", text: "多少錢" }]);
    });

    it("is still asked when the earlier turns cannot be read: it just sees none", async () => {
      mockPrisma.triageLog.findMany.mockRejectedValue(new Error("db blip"));
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步做。",
        reason: "頁面第一步",
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const outcome = await send("這個要怎麼裝");
      errorSpy.mockRestore();

      expect(outcome?.action).toBe("REPLIED");
      expect(mockAnswerFromPages.mock.calls[0][3]).toEqual([]);
      expect(sent()).toEqual(["照第一步做。"]);
    });

    it("is not asked to sort a phrase with a fixed answer; only the line's writer reads the turns", async () => {
      await send("謝謝");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockPrisma.triageLog.findMany).toHaveBeenCalledTimes(1);
      expect(mockWriteLine).toHaveBeenCalledTimes(1);
    });

    it("reads no earlier turns in canned mode, where nothing is written", async () => {
      setMode("canned");
      await send("謝謝");
      expect(mockPrisma.triageLog.findMany).not.toHaveBeenCalled();
    });
  });

  describe("a sign-off under a question that is still waiting for the owner", () => {
    it.each(["謝謝", "好的", "還沒試", "沒有問題"])("says nothing to %s", async (messageText) => {
      alreadySent({ waitingOnOwner: 1 });
      const outcome = await send(messageText);

      expect(outcome?.action).toBe("IGNORED");
      expect(sent()).toEqual([]);
      expect(logged().reason).toBe("他前面的問題還在等你回，先不發收尾句");
      // The owner already has the question in front of them.
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("says nothing either when it is the model that calls the message a sign-off", async () => {
      alreadySent({ waitingOnOwner: 1 });
      mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "還沒試" });
      const outcome = await send("欸…尚未嘗試");

      expect(outcome).toMatchObject({ category: "no_problem", action: "IGNORED" });
      expect(sent()).toEqual([]);
    });

    it("looks only at this person's questions handed over in the last half hour, not at this message", async () => {
      await send("謝謝");
      const where = mockPrisma.triageLog.count.mock.calls
        .map((call) => call[0].where as CountWhere & Record<string, unknown>)
        .find((w: CountWhere) => w.action === "ESCALATED") as Record<string, unknown> & {
        createdAt: { gte: Date };
      };
      expect(where).toMatchObject({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        action: "ESCALATED",
        id: { notIn: ["log_1"] },
      });
      const age = Date.now() - where.createdAt.gte.getTime();
      expect(age).toBeGreaterThanOrEqual(30 * 60 * 1000);
      expect(age).toBeLessThan(30 * 60 * 1000 + 5000);
    });

    it("still answers a real question from someone who is waiting on another", async () => {
      alreadySent({ waitingOnOwner: 1 });
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步做。",
        reason: "頁面第一步",
      });
      expect((await send("那這個要怎麼裝"))?.action).toBe("REPLIED");
      expect(sent()).toEqual(["照第一步做。"]);
    });

    it("still sends the link to someone who typed that they followed", async () => {
      alreadySent({ waitingOnOwner: 1 });
      const outcome = await send("已追蹤");
      expect(outcome).toMatchObject({ category: "followed", action: "REPLIED" });
      expect(mockQueueAdd).toHaveBeenCalledTimes(1);
    });
  });

  describe("not inviting questions twice in a row", () => {
    it("thanks without the invitation when a line that invites questions just went out", async () => {
      alreadySent({ replies: 1, lines: [SIGN_OFF], invitedJustNow: true });
      const outcome = await send("好的 謝謝");

      expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
      expect(sent()).toEqual([THANKS_SHORT]);
    });

    it("thanks with the invitation the rest of the time", async () => {
      alreadySent({ replies: 1, lines: [SIGN_OFF] });
      await send("謝謝");
      expect(sent()).toEqual([THANKS]);
    });

    it("asks about the kinds of line that invite questions, sent in the last ten minutes", async () => {
      await send("謝謝");
      const where = mockPrisma.triageLog.count.mock.calls
        .map((call) => call[0].where as CountWhere & Record<string, unknown>)
        .find(
          (w: CountWhere) => w.category !== undefined && w.replyText === undefined
        ) as Record<string, unknown> & {
        createdAt: { gte: Date };
      };
      expect(where).toMatchObject({
        senderId: "user_1",
        action: "REPLIED",
        category: { in: ["no_problem", "ack", "thanks"] },
      });
      const age = Date.now() - where.createdAt.gte.getTime();
      expect(age).toBeGreaterThanOrEqual(10 * 60 * 1000);
      expect(age).toBeLessThan(10 * 60 * 1000 + 5000);
    });

    it("says the short thanks once, too", async () => {
      alreadySent({ replies: 2, lines: [SIGN_OFF, THANKS_SHORT], invitedJustNow: true });
      const outcome = await send("謝謝你");
      expect(outcome?.action).toBe("IGNORED");
      expect(sent()).toEqual([]);
    });
  });
});

describe("the conversation the owner complained about (2026-11-25)", () => {
  // What went out on the day:
  //   them  免費版的也支援嗎
  //   us    頁面有寫到不需要另外申請 API key，但免費版是否支援還不太確定呢，你方便截圖給我看一下嗎？
  //   them  欸…尚未嘗試
  //   us    好的 如果有任何問題都歡迎來問我~
  //   them  好的 謝謝
  //   us    不用客氣~ 有問題都可以問我
  // A question nobody answered, closed twice with "feel free to ask".
  const FREE_PLAN = "免費版沒辦法 這個要用到 Claude Code 要 Pro 以上才有～";

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K14", title: "Claudex", content: "不需要另外申請 API key…", url: "https://example.com/page", keywords: [] },
    ]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  it("answers the question, in one sentence, with nothing tacked on and no screenshot asked for", async () => {
    mockAnswerFromPages.mockResolvedValue({
      category: "page_question",
      answer: FREE_PLAN,
      reason: "常見問題：免費版",
    });
    const outcome = await send("免費版的也支援嗎");

    expect(outcome).toMatchObject({ category: "page_question", action: "REPLIED" });
    expect(sent()).toEqual([FREE_PLAN]);
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });

  it("shows the model the unanswered question when the next message comes, so it can still be answered", async () => {
    mockPrisma.triageLog.findMany.mockResolvedValue([
      {
        messageText: "免費版的也支援嗎",
        action: "SENT_BY_OWNER",
        replyText: "頁面有寫到不需要另外申請 API key，但免費版是否支援還不太確定呢，你方便截圖給我看一下嗎？",
      },
    ]);
    mockAnswerFromPages.mockResolvedValue({
      category: "page_question",
      answer: FREE_PLAN,
      reason: "前面的問題還沒被回答",
    });
    await send("欸…尚未嘗試");

    expect(mockAnswerFromPages.mock.calls[0][3]).toEqual([
      { from: "them", text: "免費版的也支援嗎" },
      {
        from: "us",
        text: "頁面有寫到不需要另外申請 API key，但免費版是否支援還不太確定呢，你方便截圖給我看一下嗎？",
      },
    ]);
    // Not the sign-off line.
    expect(sent()).toEqual([FREE_PLAN]);
  });

  it("closes once, not twice: the thanks that follows a sign-off does not repeat the invitation", async () => {
    // "好的 那我之後買了再做嘗試" has just been answered with the sign-off line.
    alreadySent({ replies: 2, lines: [FREE_PLAN, SIGN_OFF], invitedJustNow: true });
    await send("好的 謝謝");

    expect(sent()).toEqual([THANKS_SHORT]);
  });

  it("says nothing at all to that thanks while the question is still with the owner", async () => {
    alreadySent({ waitingOnOwner: 1 });
    const outcome = await send("好的 謝謝");

    expect(outcome?.action).toBe("IGNORED");
    expect(sent()).toEqual([]);
  });
});

describe("runTriage — the link never came", () => {
  const RESEND_JOB = [
    "process-postback",
    {
      instagramAccountId: "ig_1",
      userId: "user_1",
      payload: "followcheck:auto_1",
      strictFollow: true,
      plainText: true,
    },
    { jobId: "triage_send_auto_1_log_1" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
  });

  it.each(["沒收到", "沒有收到連結", "沒有按鈕", "找不到連結", "還沒收到 謝謝"])(
    "sends the campaign again when the sender writes %s, and lets the worker check the follow",
    async (messageText) => {
      const outcome = await send(messageText);

      expect(outcome).toEqual({
        category: "missing_link",
        action: "REPLIED",
        replyText: "〔重傳連結〕",
      });
      expect(mockQueueAdd).toHaveBeenCalledTimes(1);
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
      // Triage itself types nothing: the campaign's own message is what goes out.
      expect(sent()).toEqual([]);
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      // The owner hears of it all the same, without his phone ringing: his rule (11-26).
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
        reason: "對方說沒收到連結，已經幫他重傳了：有追蹤的拿到連結，沒追蹤的先請他追蹤",
        handled: { kind: "did", text: "已用純文字重傳他那支的連結（還沒追蹤的話，是先請他追蹤）" },
      });
      expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: false });
      expect(mockState.claimResend).toHaveBeenCalledWith("ig_1", "user_1", "auto_1");
    }
  );

  it("does the same when it takes the model to see that this is what the sender means", async () => {
    mockAnswerFromPages.mockResolvedValue({
      category: "missing_link",
      answer: null,
      reason: "對方說已追蹤但沒收到連結",
    });
    const outcome = await send("已追蹤可是沒有收到連結");

    expect(outcome?.category).toBe("missing_link");
    expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    expect(logged()).toMatchObject({ action: "REPLIED", reason: "對方說已追蹤但沒收到連結" });
  });

  it("hands the second 'I never got it' of the day to the owner: the re-send did not help", async () => {
    mockState.claimResend.mockResolvedValue(false);
    const outcome = await send("還是沒收到");

    expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(logged().reason).toBe("今天已經重傳過一次，對方還是說沒收到");
    // Nothing more is tried: sending the same thing again did not help.
    expect(mockWriteReply).not.toHaveBeenCalled();
    expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
  });

  it("re-sends the newest campaign that is still running", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([
      { ...PRIOR_LOG, automation: { ...PRIOR_LOG.automation, id: "auto_off", isActive: false } },
      { ...PRIOR_LOG, automation: { ...PRIOR_LOG.automation, id: "auto_older" } },
    ]);
    await send("沒收到");
    expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({ payload: "followcheck:auto_older" });
  });

  it("hands the message to the owner when no campaign of theirs is running any more", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([
      { ...PRIOR_LOG, automation: { ...PRIOR_LOG.automation, isActive: false } },
    ]);
    const outcome = await send("沒收到");

    expect(outcome?.action).toBe("ESCALATED");
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockState.claimResend).not.toHaveBeenCalled();
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("hands the message to the owner when the re-send cannot be queued", async () => {
    mockQueueAdd.mockRejectedValue(new Error("redis down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await send("沒收到");
    errorSpy.mockRestore();

    expect(outcome?.action).toBe("ESCALATED");
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("works in fixed-replies-only mode: it needs no model", async () => {
    setMode("canned");
    expect((await send("沒收到"))?.action).toBe("REPLIED");
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("only records what it would do in a dry run, and does not use up the day's re-send", async () => {
    setMode("dry_run");
    const outcome = await send("沒收到");

    expect(outcome).toMatchObject({ action: "DRY_RUN", replyText: "〔重傳連結〕" });
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockState.claimResend).not.toHaveBeenCalled();
  });

  it("tells the owner instead when the day's replies to this person are used up", async () => {
    alreadySent({ replies: 20 });
    const outcome = await send("沒收到");

    expect(outcome?.action).toBe("SKIPPED_CAP");
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("stays out, but tells the owner, when the owner is in the conversation", async () => {
    mockState.ownerRepliedRecently.mockResolvedValue(true);
    const outcome = await send("沒收到");

    expect(outcome).toMatchObject({ category: "missing_link", action: "SKIPPED_OWNER_ACTIVE" });
    expect(mockQueueAdd).not.toHaveBeenCalled();
    // Not a pleasantry: it must not be passed over in silence.
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("is not held back by a question that is waiting for the owner", async () => {
    alreadySent({ waitingOnOwner: 1 });
    expect((await send("沒收到"))?.action).toBe("REPLIED");
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
  });
});

describe("runTriage — the quota tutorial", () => {
  const offerStanding = () => mockState.getOffered.mockResolvedValue("quota");

  /** The tutorial page is on file and a running campaign sends it. */
  function tutorialAvailable() {
    mockPrisma.triagePage.findFirst.mockResolvedValue({ url: "https://example.com/quota" });
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_quota" });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K36", title: "三個音效外掛", content: "安裝步驟…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markOffered.mockResolvedValue(undefined);
    mockState.clearOffered.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({
      category: "quota",
      answer: null,
      reason: "對方說額度很快用完",
    });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  describe("the offer", () => {
    it("offers the tutorial, in the owner's words, and waits for a yes", async () => {
      tutorialAvailable();
      const outcome = await send("最近 token 一下就用完");

      expect(outcome).toMatchObject({ category: "quota", action: "REPLIED" });
      expect(sent()).toEqual([QUOTA_OFFER]);
      expect(mockState.markOffered).toHaveBeenCalledWith("ig_1", "user_1", "quota");
      // The offer is the open question now, not "do you want the owner?".
      expect(mockState.clearAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
      // The link itself is not sent yet.
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("looks for the tutorial page by its key, and for a running campaign that sends it", async () => {
      tutorialAvailable();
      await send("最近 token 一下就用完");

      expect(mockPrisma.triagePage.findFirst.mock.calls[0][0].where).toEqual({
        instagramAccountId: "acct_row",
        key: "K27_CLAUDE.md省額度",
      });
      expect(mockPrisma.automation.findFirst.mock.calls[0][0].where).toEqual({
        isActive: true,
        instagramAccountId: "acct_row",
        trackedLinks: { some: { destinationUrl: "https://example.com/quota" } },
      });
    });

    it("hands the message to the owner when there is no tutorial to offer", async () => {
      const outcome = await send("最近 token 一下就用完");

      expect(outcome).toMatchObject({ category: "quota", action: "ESCALATED" });
      expect(sent()).toEqual([]);
      expect(mockState.markOffered).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("hands the message to the owner when the tutorial's campaign is switched off", async () => {
      mockPrisma.triagePage.findFirst.mockResolvedValue({ url: "https://example.com/quota" });
      const outcome = await send("最近 token 一下就用完");
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
    });

    it("does not offer the tutorial to someone who already holds it", async () => {
      tutorialAvailable();
      mockPrisma.triagePage.findMany.mockResolvedValue([
        { key: "K27_CLAUDE.md省額度", title: "省額度", content: "…", url: "https://example.com/quota", keywords: [] },
      ]);
      const outcome = await send("照做了額度還是很快用完");

      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("makes the offer once: asked again, the owner hears about it", async () => {
      tutorialAvailable();
      alreadySent({ replies: 1, lines: [QUOTA_OFFER] });
      const outcome = await send("額度真的不夠用");

      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(mockState.markOffered).not.toHaveBeenCalled();
    });

    it("does not leave the offer open when the offer was not actually sent", async () => {
      tutorialAvailable();
      setMode("dry_run");
      const outcome = await send("最近 token 一下就用完");
      expect(outcome?.action).toBe("DRY_RUN");
      expect(mockState.markOffered).not.toHaveBeenCalled();
    });
  });

  describe("the answer to it", () => {
    it.each(["要", "好啊", "好的 謝謝", "可以", "傳給我", "我要", "麻煩了"])(
      "sends the tutorial's campaign when the sender says %s",
      async (messageText) => {
        offerStanding();
        tutorialAvailable();
        const outcome = await send(messageText);

        expect(outcome).toEqual({
          category: "quota",
          action: "REPLIED",
          replyText: "〔傳省額度教學〕",
        });
        expect(mockQueueAdd).toHaveBeenCalledWith(
          "process-postback",
          // Sent as it was offered: no follow check (the owner's rule, 12-04).
          {
            instagramAccountId: "ig_1",
            userId: "user_1",
            payload: "reveal:auto_quota",
            plainText: true,
          },
          { jobId: "triage_send_auto_quota_log_1" }
        );
        expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
        // The yes is not also answered with a sign-off line.
        expect(sent()).toEqual([]);
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
      }
    );

    it("closes the offer on a no, and answers the no like any other message", async () => {
      offerStanding();
      tutorialAvailable();
      mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "不用" });
      await send("不用了");

      expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("keeps the offer open through a message that is neither a yes nor a no", async () => {
      offerStanding();
      tutorialAvailable();
      mockAnswerFromPages.mockResolvedValue({
        category: "page_question",
        answer: "照第一步做。",
        reason: "頁面第一步",
      });
      await send("先問一下這個要怎麼裝");

      expect(mockState.clearOffered).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(sent()).toEqual(["照第一步做。"]);
    });

    it.each(["不想要", "先不要給我", "不用傳給我", "我不要", "沒有想要"])(
      "does not read %s as a yes: the same words with a not in them mean the opposite",
      async (messageText) => {
        offerStanding();
        tutorialAvailable();
        mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "不要" });
        await send(messageText);
        expect(mockQueueAdd).not.toHaveBeenCalled();
      }
    );

    it("does not read a question as a yes", async () => {
      offerStanding();
      tutorialAvailable();
      await send("可以給我嗎？是免費的嗎");
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("hands the yes to the owner if the campaign has been switched off meanwhile", async () => {
      offerStanding();
      const outcome = await send("要");

      expect(outcome?.action).toBe("ESCALATED");
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(logged().reason).toBe("找不到可以重傳的活動");
    });

    it("sends nothing in a dry run", async () => {
      offerStanding();
      tutorialAvailable();
      setMode("dry_run");
      const outcome = await send("要");
      expect(outcome).toMatchObject({ action: "DRY_RUN", replyText: "〔傳省額度教學〕" });
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("means nothing when no offer is standing: a bare 要 is just an acknowledgement", async () => {
      tutorialAvailable();
      mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
      await send("要");
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });
});

describe("claimTriage and resumeTriage — answering after a wait", () => {
  const ROW = {
    id: "log_2",
    action: "PENDING",
    senderId: "user_1",
    messageText: "謝謝",
    createdAt: new Date("2026-11-25T03:00:20Z"),
    instagramAccountId: "acct_row",
    instagramAccount: { instagramId: "ig_1" },
  };

  /** What is still waiting from this person, oldest first; the claimed row is last. */
  function waiting(...earlier: { id: string; messageText: string }[]) {
    mockPrisma.triageLog.findUnique.mockResolvedValue(ROW);
    mockPrisma.triageLog.findMany.mockImplementation(
      async ({ where }: { where: { action?: string } }) =>
        where.action === "PENDING" ? [...earlier, { id: ROW.id, messageText: ROW.messageText }] : []
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_2", createdAt: ROW.createdAt });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  describe("claiming", () => {
    it("writes the pending row and decides nothing yet", async () => {
      expect(await claimTriage(INPUT)).toEqual({ logId: "log_2" });

      expect(claimed()).toMatchObject({ messageId: "mid_1", messageText: "沒有問題", action: "PENDING" });
      expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).not.toHaveBeenCalled();
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
    });

    it.each([
      ["triage is off", () => setMode("off")],
      ["the sender was never sent a campaign", () => mockPrisma.dmLog.findMany.mockResolvedValue([])],
      [
        "the message was already claimed",
        () =>
          mockPrisma.triageLog.create.mockRejectedValue(
            Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
          ),
      ],
    ])("claims nothing when %s", async (_why, arrange) => {
      arrange();
      expect(await claimTriage(INPUT)).toBeNull();
      expect(sent()).toEqual([]);
    });

    it("claims nothing for a reply to a Story, without even looking the account up", async () => {
      expect(await claimTriage({ ...INPUT, isStoryReply: true })).toBeNull();
      expect(mockPrisma.instagramAccount.findUnique).not.toHaveBeenCalled();
    });

    it("never throws", async () => {
      mockPrisma.instagramAccount.findUnique.mockRejectedValue(new Error("db down"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(claimTriage(INPUT)).resolves.toBeNull();
      errorSpy.mockRestore();
    });
  });

  describe("coming back to it", () => {
    it("handles the message exactly as it would have at once", async () => {
      waiting();
      const outcome = await resumeTriage("log_2");

      expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
      expect(sent()).toEqual([THANKS]);
      expect(mockPrisma.triageLog.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "log_2" } })
      );
      // The row was claimed before the wait: nothing is claimed again.
      expect(mockPrisma.triageLog.create).not.toHaveBeenCalled();
    });

    it("reads the mode and the owner's presence when the wait is over, not when it began", async () => {
      waiting();
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await resumeTriage("log_2");

      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(sent()).toEqual([]);
    });

    it("does nothing for a row that is no longer waiting", async () => {
      mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, action: "MERGED" });
      expect(await resumeTriage("log_2")).toBeNull();
      expect(sent()).toEqual([]);
      expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
    });

    it("does nothing for a row that does not exist", async () => {
      expect(await resumeTriage("nope")).toBeNull();
      expect(sent()).toEqual([]);
    });

    it("sends nothing and says why when triage was switched off during the wait", async () => {
      waiting({ id: "log_1", messageText: "好的" });
      setMode("off");
      expect(await resumeTriage("log_2")).toBeNull();

      expect(sent()).toEqual([]);
      expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["log_1", "log_2"] }, action: "PENDING" },
        data: { category: "other", action: "IGNORED", reason: "處理之前自動分流被關掉了" },
      });
    });

    it("never throws", async () => {
      mockPrisma.triageLog.findUnique.mockRejectedValue(new Error("db down"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(resumeTriage("log_2")).resolves.toBeNull();
      errorSpy.mockRestore();
    });
  });

  describe("several messages in a row", () => {
    it("leaves a message alone when the sender has written again since: the later turn answers both", async () => {
      mockPrisma.triageLog.findUnique.mockResolvedValue(ROW);
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { id: "log_2", messageText: "謝謝" },
        { id: "log_3", messageText: "對了想問一下" },
      ]);
      expect(await resumeTriage("log_2")).toBeNull();

      expect(sent()).toEqual([]);
      expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
      expect(mockPrisma.triageLog.updateMany).not.toHaveBeenCalled();
      expect(mockNotifyOwner).not.toHaveBeenCalled();
    });

    it("answers them together, once, from the turn of the last one", async () => {
      waiting({ id: "log_1", messageText: "好的" });
      const outcome = await resumeTriage("log_2");

      // "好的" + "謝謝" is one thank-you, not a sign-off line and then a thanks line.
      expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
      expect(sent()).toEqual([THANKS]);
      expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["log_1"] }, action: "PENDING" },
        data: { category: "merged", action: "MERGED", reason: "對方接著又傳了新的，跟下一則一起回" },
      });
    });

    it("gives the model the whole of what was said, a line each", async () => {
      mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, messageText: "600多那個" });
      mockPrisma.triageLog.findMany.mockImplementation(
        async ({ where }: { where: { action?: string } }) =>
          where.action === "PENDING"
            ? [
                { id: "log_1", messageText: "claud用到pro夠嗎" },
                { id: "log_2", messageText: "600多那個" },
              ]
            : []
      );
      await resumeTriage("log_2");

      expect(mockAnswerFromPages.mock.calls[0][0]).toBe("claud用到pro夠嗎\n600多那個");
      // Its own parts are not also shown to it as "earlier turns".
      const history = mockPrisma.triageLog.findMany.mock.calls
        .map((call) => call[0].where as { id?: unknown })
        .find((where: { id?: unknown }) => where.id !== undefined);
      expect(history).toMatchObject({ id: { notIn: ["log_2", "log_1"] } });
    });

    it("shows the owner all of it in one line of the notice", async () => {
      mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, messageText: "多少錢" });
      mockPrisma.triageLog.findMany.mockImplementation(
        async ({ where }: { where: { action?: string } }) =>
          where.action === "PENDING"
            ? [
                { id: "log_1", messageText: "想找你合作" },
                { id: "log_2", messageText: "多少錢" },
              ]
            : []
      );
      await resumeTriage("log_2");

      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0].messageText).toBe("想找你合作 ／ 多少錢");
    });

    it("only gathers what this person sent in the last few minutes and has not been handled", async () => {
      waiting();
      await resumeTriage("log_2");

      const { where, orderBy } = mockPrisma.triageLog.findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        instagramAccountId: "acct_row",
        senderId: "user_1",
        action: "PENDING",
      });
      expect(ROW.createdAt.getTime() - where.createdAt.gte.getTime()).toBe(5 * 60 * 1000);
      expect(orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    });

    describe("with the other account's away message among them", () => {
      const AWAY = "謝謝你傳送訊息給我們。我們將盡快與你聯絡。";
      const at = (seconds: number) => new Date(ROW.createdAt.getTime() + seconds * 1000);
      const pending = (...rows: { id: string; messageText: string; createdAt: Date }[]) =>
        mockPrisma.triageLog.findMany.mockImplementation(
          async ({ where }: { where: { action?: string } }) => (where.action === "PENDING" ? rows : [])
        );

      it("sets the away message aside and answers what the person typed", async () => {
        mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, messageText: AWAY });
        pending(
          { id: "log_1", messageText: "謝謝", createdAt: at(-8) },
          { id: "log_2", messageText: AWAY, createdAt: at(0) }
        );
        const outcome = await resumeTriage("log_2");

        expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
        expect(sent()).toEqual([THANKS]);
        expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ["log_2"] }, action: "PENDING" },
          data: { category: "auto_reply", action: "IGNORED", reason: "對方帳號的自動回覆，不用處理" },
        });
        // The decision is written on the message it is about.
        expect(mockPrisma.triageLog.update).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: "log_1" } })
        );
      });

      it("does not let it join two typed messages into something nobody wrote", async () => {
        mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, messageText: "多少錢" });
        pending(
          { id: "log_0", messageText: "想找你合作", createdAt: at(-15) },
          { id: "log_1", messageText: AWAY, createdAt: at(-9) },
          { id: "log_2", messageText: "多少錢", createdAt: at(0) }
        );
        await resumeTriage("log_2");

        expect(mockAnswerFromPages.mock.calls[0][0]).toBe("想找你合作\n多少錢");
        expect(mockNotifyOwner.mock.calls[0][0].messageText).toBe("想找你合作 ／ 多少錢");
      });

      it("answers nothing, and tells nobody, when away messages are all there is", async () => {
        mockPrisma.triageLog.findUnique.mockResolvedValue({ ...ROW, messageText: AWAY });
        pending({ id: "log_2", messageText: AWAY, createdAt: at(0) });
        const outcome = await resumeTriage("log_2");

        expect(outcome).toEqual({ category: "auto_reply", action: "IGNORED", replyText: null });
        expect(sent()).toEqual([]);
        expect(mockNotifyOwner).not.toHaveBeenCalled();
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
      });
    });

    it("does not count the merged parts as a question waiting for the owner", async () => {
      waiting({ id: "log_1", messageText: "好的" });
      await resumeTriage("log_2");
      const where = mockPrisma.triageLog.count.mock.calls
        .map((call) => call[0].where as CountWhere & Record<string, unknown>)
        .find((w: CountWhere) => w.action === "ESCALATED");
      expect(where).toMatchObject({ id: { notIn: ["log_2", "log_1"] } });
    });
  });
});

describe("runTriage — asking whether it is an AI, and something else besides", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  it("says yes, as always, and tells the owner about the rest", async () => {
    mockAnswerFromPages.mockResolvedValue({
      category: "asks_if_ai",
      answer: null,
      reason: "問是哪個 AI 模型；後半想學影片剪輯，要本人處理",
      more: true,
    });
    const outcome = await send("先說一下妳是opus 還是haiku 模型？然後一步一步教我影片剪輯");

    expect(outcome).toMatchObject({ category: "asks_if_ai", action: "REPLIED" });
    expect(sent()).toEqual([DISCLOSURE]);
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      messageText: "先說一下妳是opus 還是haiku 模型？然後一步一步教我影片剪輯",
      reason: "問是哪個 AI 模型；後半想學影片剪輯，要本人處理",
    });
    // The question "do you want the owner?" is open as usual.
    expect(mockState.markAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
  });

  it("tells the owner nothing when that was all the message asked", async () => {
    mockAnswerFromPages.mockResolvedValue({
      category: "asks_if_ai",
      answer: null,
      reason: "問回覆的是不是 Claude",
    });
    await send("你是Claude回覆嗎？如果是的話是opus or haiku");

    expect(sent()).toEqual([DISCLOSURE]);
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });
});

describe("runTriage — a fixed line, in words written for the message", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markAskedHuman.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  const written = (line: string) => mockWriteLine.mockResolvedValue({ line, written: true });

  it("sends what the writer wrote, for a phrase the list knows", async () => {
    written("不客氣哦～有問題再跟我說");
    const outcome = await send("謝謝你！");

    expect(outcome).toEqual({
      category: "thanks",
      action: "REPLIED",
      replyText: "不客氣哦～有問題再跟我說",
    });
    expect(sent()).toEqual(["不客氣哦～有問題再跟我說"]);
    // With the question the campaign asked: a short message is often its answer.
    expect(mockWriteLine).toHaveBeenCalledWith({
      kind: "thanks",
      message: "謝謝你！",
      history: [],
      asked: FOLLOW_UP,
    });
    // The phrase list settled the kind: the model that sorts is not asked.
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
  });

  it("does the same when it was the model that sorted the message", async () => {
    mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "還沒試" });
    written("好的哦，試了有問題再來問我～");
    await send("未有時間試，但今晚會試下");

    expect(sent()).toEqual(["好的哦，試了有問題再來問我～"]);
    expect(mockWriteLine.mock.calls[0][0]).toMatchObject({ kind: "no_problem" });
  });

  it("shows the writer the earlier turns, so it does not say the same thing twice", async () => {
    mockPrisma.triageLog.findMany.mockResolvedValue([
      { messageText: "沒問題", action: "REPLIED", replyText: SIGN_OFF },
    ]);
    await send("謝謝");
    expect(mockWriteLine.mock.calls[0][0].history).toEqual([
      { from: "them", text: "沒問題" },
      { from: "us", text: SIGN_OFF },
    ]);
  });

  it("sends the owner's own sentence when the written line will not do, and says why", async () => {
    mockWriteLine.mockResolvedValue({ line: SIGN_OFF, written: false, refused: "帶了問句" });
    await send("沒有問題");

    expect(sent()).toEqual([SIGN_OFF]);
    expect(logged().reason).toBe("AI 寫的句子不能用（帶了問句），發的是原句");
  });

  it("keeps the reason for the reply, and adds why the written line was not used", async () => {
    mockAnswerFromPages.mockResolvedValue({ category: "thanks", answer: null, reason: "稱讚" });
    mockWriteLine.mockResolvedValue({ line: THANKS, written: false, refused: "帶了數字" });
    await send("寫得很用心");
    expect(logged().reason).toBe("稱讚｜AI 寫的句子不能用（帶了數字），發的是原句");
  });

  it("asks no writer in canned mode: there the owner's own sentences are all that is sent", async () => {
    setMode("canned");
    await send("謝謝");
    expect(sent()).toEqual([THANKS]);
    expect(mockWriteLine).not.toHaveBeenCalled();
  });

  it("asks no writer when no model is set up", async () => {
    mockIsAiConfigured.mockReturnValue(false);
    await send("謝謝");
    expect(sent()).toEqual([THANKS]);
    expect(mockWriteLine).not.toHaveBeenCalled();
  });

  it("asks no writer at the daily cap: nothing will be sent", async () => {
    alreadySent({ replies: 20 });
    const outcome = await send("謝謝");
    expect(outcome?.action).toBe("SKIPPED_CAP");
    expect(mockWriteLine).not.toHaveBeenCalled();
  });

  it("asks no writer for a kind already said today, whatever its words were", async () => {
    alreadySent({ replies: 1, lines: ["thanks"] });
    const outcome = await send("感謝");
    expect(outcome?.action).toBe("IGNORED");
    expect(sent()).toEqual([]);
    expect(mockWriteLine).not.toHaveBeenCalled();
  });

  it("treats a bare ok and 'no questions' as the same line", async () => {
    alreadySent({ replies: 1, lines: ["ack"] });
    const outcome = await send("沒有問題");
    expect(outcome?.action).toBe("IGNORED");
    expect(sent()).toEqual([]);
  });

  it("asks for a thanks without the invitation right after a line that invited questions", async () => {
    alreadySent({ replies: 1, invitedJustNow: true });
    written("不客氣哦～");
    await send("謝謝");
    expect(mockWriteLine.mock.calls[0][0]).toMatchObject({ kind: "thanks_short" });
    expect(sent()).toEqual(["不客氣哦～"]);
  });

  it("has every other fixed line written too", async () => {
    const kindFor = async (category: string, messageText: string) => {
      mockWriteLine.mockClear();
      mockAnswerFromPages.mockResolvedValue({ category, answer: null, reason: "r" });
      await send(messageText);
      return mockWriteLine.mock.calls[0]?.[0].kind;
    };
    expect(await kindFor("stuck", "我看了還是做不出來耶")).toBe("stuck");
    expect(await kindFor("where_to_start", "我剛訂閱，不知道能拿來做什麼")).toBe("where_to_start");
    expect(await kindFor("device", "這個可以用 iPad 做嗎")).toBe("use_computer");
    expect(await kindFor("wants_human", "可以請他本人看一下嗎")).toBe("handoff");
  });
});

describe("runTriage — 'is this an AI?' is not answered twice in a row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markAskedHuman.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  it("answers in words written for the question, and opens 'do you want the owner?'", async () => {
    mockWriteLine.mockResolvedValue({ line: "是 AI 在回哦～你想找本人嗎？", written: true });
    const outcome = await send("你是AI嗎");

    expect(outcome).toMatchObject({ category: "asks_if_ai", action: "REPLIED" });
    expect(sent()).toEqual(["是 AI 在回哦～你想找本人嗎？"]);
    expect(mockWriteLine.mock.calls[0][0]).toMatchObject({ kind: "ai_disclosure" });
    expect(mockState.markAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
  });

  it("says nothing when the same question comes again a moment later", async () => {
    alreadySent({ replies: 1, disclosedJustNow: true });
    const outcome = await send("你是AI嗎");

    expect(outcome).toMatchObject({ category: "asks_if_ai", action: "IGNORED" });
    expect(logged().reason).toBe("剛剛才回答過是 AI 在回，不重複");
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });

  it("looks ten minutes back for the answer it gave", async () => {
    await send("你是AI嗎");
    const where = mockPrisma.triageLog.count.mock.calls
      .map((call) => call[0].where as CountWhere & Record<string, unknown>)
      .find((w: CountWhere) => w.category?.in.includes("asks_if_ai")) as Record<string, unknown> & {
      createdAt: { gte: Date };
    };
    expect(where).toMatchObject({ senderId: "user_1", action: "REPLIED" });
    const age = Date.now() - where.createdAt.gte.getTime();
    expect(age).toBeGreaterThanOrEqual(10 * 60 * 1000);
    expect(age).toBeLessThan(10 * 60 * 1000 + 5000);
  });

  // The conversation of 2026-11-26: the model was asked twice in a minute, and
  // the second message went on to ask for a tutorial.
  it("hands the rest to the owner when the second message asks for more", async () => {
    alreadySent({ replies: 1, disclosedJustNow: true });
    mockAnswerFromPages.mockResolvedValue({
      category: "asks_if_ai",
      answer: null,
      reason: "又問是哪個模型；後半想學影片剪輯",
      more: true,
    });
    const outcome = await send("先說一下妳是opus 還是haiku 模型？然後一步一步教我影片剪輯");

    expect(outcome).toMatchObject({ category: "other", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0].reason).toBe("又問是哪個模型；後半想學影片剪輯");
  });

  it("says nothing when the model reads a second question that asks nothing else", async () => {
    alreadySent({ replies: 1, disclosedJustNow: true });
    mockAnswerFromPages.mockResolvedValue({ category: "asks_if_ai", answer: null, reason: "又問一次" });
    const outcome = await send("所以真的是機器在回我喔");

    expect(outcome).toMatchObject({ category: "asks_if_ai", action: "IGNORED" });
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });
});

describe("runTriage — questions about tutorials", () => {
  const OFFER = "我有做過剪片的教學哦，要的話我把連結傳給你～";
  // A tutorial offered in the conversation and taken is sent, follower or
  // not: no follow check, no "follow me first" (the owner's rule, 12-04).
  const SEND_K26 = [
    "process-postback",
    {
      instagramAccountId: "ig_1",
      userId: "user_1",
      payload: "reveal:auto_k26",
      plainText: true,
    },
    { jobId: "triage_send_auto_k26_log_1" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K36", title: "三個音效外掛", content: "安裝步驟…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockResolvedValue({ url: "https://example.com/k26" });
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_k26" });
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.clearOffered.mockResolvedValue(undefined);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "tutorial", answer: null, reason: "想學影片剪輯" });
    mockLoadTutorials.mockResolvedValue([
      { key: "K26", title: "讓 Claude 幫你剪影片：我的做法" },
      { key: "K36", title: "三個音效外掛" },
    ]);
    mockWriteReply.mockResolvedValue(
      wrote({ reply: OFFER, offeredKey: "K26", why: "對方想學剪片，你有做過這支" })
    );
  });

  it("offers the tutorial the owner has made on it, and tells him", async () => {
    const outcome = await send("可以教我影片剪輯嗎？");

    expect(outcome).toEqual({ category: "tutorial", action: "REPLIED", replyText: OFFER });
    expect(sent()).toEqual([OFFER]);
    // The link itself is not sent yet.
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(logged()).toMatchObject({ category: "tutorial", action: "REPLIED", pageKey: "K26" });
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方想學剪片，你有做過這支",
      handled: { kind: "auto", text: OFFER },
    });
  });

  it("opens the offer, so the person's yes gets that tutorial and is not read as wanting the owner", async () => {
    await send("可以教我影片剪輯嗎？");
    expect(mockState.markOffered).toHaveBeenCalledWith("ig_1", "user_1", "K26");
    expect(mockState.clearAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
  });

  it("tells the writer what the message is about, and gives it the tutorials the person does not hold", async () => {
    await send("可以教我影片剪輯嗎？");
    expect(mockWriteReply.mock.calls[0][0]).toMatchObject({
      reason: "問教學的事：想學影片剪輯",
      tutorials: [{ key: "K26", title: "讓 Claude 幫你剪影片：我的做法" }],
    });
  });

  it("opens no offer for a reply that offers none", async () => {
    mockWriteReply.mockResolvedValue(wrote({ reply: "你是想做出什麼樣的東西呢？", why: "還沒有這個主題的教學" }));
    const outcome = await send("可以出一集教 Gemini 嗎？");

    expect(outcome?.action).toBe("REPLIED");
    expect(logged()).toMatchObject({ pageKey: null });
    expect(mockState.markOffered).not.toHaveBeenCalled();
    // He hears of every question about tutorials, offer or not.
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("opens no offer when the reply did not go out", async () => {
    mockSendDirectMessage.mockRejectedValue(new Error("Meta said no"));
    await send("可以教我影片剪輯嗎？");
    expect(mockState.markOffered).not.toHaveBeenCalled();
  });

  it("is still the owner's when the writer says so: nothing is sent", async () => {
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "對方想跟你一對一學，是教學服務" }));
    const outcome = await send("可以一對一教我嗎");

    expect(outcome).toMatchObject({ category: "tutorial", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner.mock.calls[0][0].reason).toBe("對方想跟你一對一學，是教學服務");
  });

  describe("after a tutorial was offered", () => {
    beforeEach(() => {
      mockState.getOffered.mockResolvedValue("K26");
    });

    it.each(["要", "好啊", "傳給我", "好的謝謝"])("sends that tutorial when the person says %s", async (yes) => {
      const outcome = await send(yes);

      expect(outcome).toEqual({ category: "tutorial", action: "REPLIED", replyText: "〔傳教學〕" });
      expect(mockPrisma.triagePage.findFirst.mock.calls[0][0].where).toMatchObject({ key: "K26" });
      // As plain text, and with the offer named: someone who has to follow
      // first is offered it again by the worker.
      expect(mockQueueAdd).toHaveBeenCalledWith(...SEND_K26);
      expect(logged()).toMatchObject({ pageKey: "K26" });
      expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockWriteReply).not.toHaveBeenCalled();
    });

    // Asked to follow first, they follow and say so: that is their yes.
    it("sends it when the person types that they followed", async () => {
      const outcome = await send("已追蹤");
      expect(outcome).toEqual({ category: "tutorial", action: "REPLIED", replyText: "〔傳教學〕" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...SEND_K26);
    });

    it("tells the owner it was sent: he asked to hear of everything about tutorials", async () => {
      await send("要");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
        reason: "你問過要不要這支教學，對方說要，已經傳給他了",
        handled: { kind: "did", text: "已把那支教學傳給他" },
      });
    });

    it("hands it to the owner when no running campaign delivers that tutorial any more", async () => {
      mockPrisma.automation.findFirst.mockResolvedValue(null);
      const outcome = await send("要");
      expect(outcome).toMatchObject({ category: "tutorial", action: "ESCALATED" });
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("closes the offer on a no, and sends no tutorial", async () => {
      mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
      mockWriteReply.mockResolvedValue(null);
      await send("不用了");
      expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("does not take 'not now' for a yes", async () => {
      mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
      mockWriteReply.mockResolvedValue(null);
      await send("先不要給我");
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });
});

describe("runTriage — a picture the model can look at", () => {
  const URL = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1";
  const IMAGE = { mediaType: "image/jpeg", data: "aGVsbG8=" };
  const picture = {
    ...INPUT,
    messageText: "",
    attachmentKind: "image" as const,
    attachmentUrls: [URL],
  };
  const ANSWER = "這是 Node 還沒裝好哦，先到頁面第一步把它裝起來就可以了～";

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.claimResend.mockResolvedValue(true);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockFetchImages.mockResolvedValue([IMAGE]);
    mockWriteReply.mockResolvedValue(
      wrote({ reply: ANSWER, seen: "終端機顯示 node: command not found", why: "截圖是 Node 沒裝，請他先裝" })
    );
  });

  it("keeps where the picture is, for the turn that will look at it", async () => {
    await runTriage(picture);
    expect(mockState.saveAttachmentUrls).toHaveBeenCalledWith("log_1", [URL]);
  });

  it("fetches it, shows it to the writer, and sends what the writer answers", async () => {
    const outcome = await runTriage(picture);

    expect(mockFetchImages).toHaveBeenCalledWith([URL]);
    expect(mockWriteReply.mock.calls[0][0]).toMatchObject({
      message: "［圖片］",
      reason: "對方傳了圖片",
      images: [IMAGE],
    });
    expect(outcome).toEqual({ category: "attachment", action: "REPLIED", replyText: ANSWER });
    expect(sent()).toEqual([ANSWER]);
    // No phrase rule and no sorting step: a picture is not words.
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
  });

  it("tells the owner what the picture showed and what was answered", async () => {
    await runTriage(picture);
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      messageText: "［圖片］",
      reason: "截圖是 Node 沒裝，請他先裝",
      seen: "終端機顯示 node: command not found",
      handled: { kind: "auto", text: ANSWER },
    });
  });

  // The conversation of 2026-11-29: "电脑开不到吗", then a screenshot of the
  // button message that Instagram on a computer does not show.
  it("sends the link again, as text, when the picture shows the link cannot be opened", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({ resend: true, seen: "電腦版 IG，那則訊息顯示 No longer available", why: "電腦版看不到按鈕" })
    );
    const outcome = await runTriage(picture);

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: "〔重傳連結〕" });
    expect(sent()).toEqual([]);
    expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({
      payload: "followcheck:auto_1",
      strictFollow: true,
      plainText: true,
    });
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      seen: "電腦版 IG，那則訊息顯示 No longer available",
      handled: { kind: "did", text: "已用純文字重傳他那支的連結（還沒追蹤的話，是先請他追蹤）" },
    });
  });

  it("leaves a picture that is the owner's to him, with what it showed", async () => {
    mockWriteReply.mockResolvedValue(wrote({ owner: true, seen: "一張合作提案的截圖", why: "對方傳來合作提案" }));
    const outcome = await runTriage(picture);

    expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方傳來合作提案",
      seen: "一張合作提案的截圖",
    });
    expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
  });

  describe("is not looked at", () => {
    afterEach(() => {
      expect(mockWriteReply).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    it("when it cannot be fetched: the owner is told there is a picture", async () => {
      mockFetchImages.mockResolvedValue([]);
      const outcome = await runTriage(picture);
      expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
      expect(logged().reason).toBe("對方傳了圖片或檔案，AI 看不到內容");
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it.each(["video", "audio", "file"] as const)("when it is a %s, which the model cannot open", async (kind) => {
      const outcome = await runTriage({ ...INPUT, messageText: "", attachmentKind: kind });
      expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
      expect(mockFetchImages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("in a dry run, where nothing may go out", async () => {
      setMode("dry_run");
      await runTriage(picture);
      expect(mockFetchImages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });

    it("when no model is set up", async () => {
      mockIsAiConfigured.mockReturnValue(false);
      await runTriage(picture);
      expect(mockFetchImages).not.toHaveBeenCalled();
    });

    it("while the owner is in the conversation himself", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      const outcome = await runTriage(picture);
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockFetchImages).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });

  it("still handles the message when the picture's address cannot be kept", async () => {
    mockState.saveAttachmentUrls.mockRejectedValue(new Error("redis down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await runTriage(picture);
    errorSpy.mockRestore();
    expect(outcome?.action).toBe("REPLIED");
  });

  describe("sent with a line of text, and answered after the wait", () => {
    const at = (seconds: number) => new Date(CLAIMED_AT.getTime() + seconds * 1000);
    const TEXT_ROW = { id: "log_1", messageText: "他顯示這個頁面", createdAt: at(0) };
    const PICTURE_ROW = { id: "log_2", messageText: "［圖片］", createdAt: at(2) };

    beforeEach(() => {
      mockPrisma.triageLog.findUnique.mockResolvedValue({
        ...PICTURE_ROW,
        action: "PENDING",
        senderId: "user_1",
        instagramAccountId: "acct_row",
        instagramAccount: { instagramId: "ig_1" },
      });
      // The first read is the messages still waiting; the second, the earlier turns.
      mockPrisma.triageLog.findMany.mockResolvedValueOnce([TEXT_ROW, PICTURE_ROW]).mockResolvedValue([]);
      mockState.getAttachmentUrls.mockImplementation(async (logId: string) =>
        logId === "log_2" ? [URL] : []
      );
    });

    it("is one question: the words and the picture go to the writer together", async () => {
      const outcome = await resumeTriage("log_2");

      expect(mockState.getAttachmentUrls).toHaveBeenCalledWith("log_2");
      expect(mockFetchImages).toHaveBeenCalledWith([URL]);
      expect(mockWriteReply.mock.calls[0][0]).toMatchObject({
        message: "他顯示這個頁面\n［圖片］",
        images: [IMAGE],
      });
      expect(outcome).toMatchObject({ category: "attachment", action: "REPLIED" });
      expect(sent()).toEqual([ANSWER]);
    });

    it("is answered once: the text is marked as answered together with the picture", async () => {
      await resumeTriage("log_2");
      expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ["log_1"] }, action: "PENDING" },
          data: expect.objectContaining({ action: "MERGED" }),
        })
      );
      expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    });

    it("shows the owner both parts", async () => {
      await resumeTriage("log_2");
      expect(mockNotifyOwner.mock.calls[0][0].messageText).toBe("他顯示這個頁面 ／ ［圖片］");
    });

    it("is the owner's when the picture's address has aged out", async () => {
      mockState.getAttachmentUrls.mockResolvedValue([]);
      mockFetchImages.mockResolvedValue([]);
      const outcome = await resumeTriage("log_2");

      expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
      expect(mockWriteReply).not.toHaveBeenCalled();
    });
  });
});

// ─── 2026-11-30 ───────────────────────────────────────────────────────────────
//
// A person said yes to a tutorial with "好的。麻烦你了" and a "谢谢你" after it.
// The list of ways to say yes held both halves and not the two together, so
// nothing was sent, and the reply that went out instead said the link was
// coming. What follows is that morning, and the three rules the owner set
// after it: a yes is a yes however it is said, every line is read before
// anything is answered, and a link that will not open is not simply sent again.

describe("runTriage — a yes to an offered tutorial, however it is said (2026-11-30)", () => {
  const SEND_K35 = [
    "process-postback",
    {
      instagramAccountId: "ig_1",
      userId: "user_1",
      payload: "reveal:auto_k35",
      plainText: true,
    },
    { jobId: "triage_send_auto_k35_log_1" },
  ];
  const QUESTION = "我有做過「Claude 6 個隱藏功能」的教學 要的話我把連結傳給你～";
  const SENT = { category: "tutorial", action: "REPLIED", replyText: "〔傳教學〕" };

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K36", title: "三個音效外掛", content: "安裝步驟…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockResolvedValue({ url: "https://example.com/k35" });
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_k35" });
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue("K35");
    mockState.clearOffered.mockResolvedValue(undefined);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "tutorial", answer: null, reason: "x" });
    mockLoadTutorials.mockResolvedValue([{ key: "K35", title: "Claude 6 個隱藏功能" }]);
    // What the model wrote that morning, when the message got as far as it.
    mockWriteReply.mockResolvedValue(
      wrote({ reply: "不用客氣～我把連結傳給你哦，有問題都可以問我", why: "對方答應要教學" })
    );
  });

  it("sends the tutorial for the message that went wrong: a yes in two pieces and a thank-you", async () => {
    const outcome = await send("好的。麻烦你了\n谢谢你");

    expect(outcome).toEqual(SENT);
    expect(mockQueueAdd).toHaveBeenCalledWith(...SEND_K35);
    expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
    // Nothing was written in place of sending it.
    expect(mockWriteReply).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it.each(["好啊 麻煩了", "好的👌 感謝", "可以，麻煩你", "ok please"])(
    "takes %s for a yes without asking a model",
    async (yes) => {
      expect(await send(yes)).toEqual(SENT);
      expect(mockReadAnswer).not.toHaveBeenCalled();
    }
  );

  it("asks the model when the lists do not settle it, and sends on its yes", async () => {
    mockReadAnswer.mockResolvedValue({ answer: "yes", more: false });
    const outcome = await send("那就拜託你囉");

    expect(mockReadAnswer).toHaveBeenCalledTimes(1);
    expect(mockReadAnswer.mock.calls[0][0]).toMatchObject({
      question: QUESTION,
      message: "那就拜託你囉",
    });
    expect(outcome).toEqual(SENT);
    expect(mockQueueAdd).toHaveBeenCalledWith(...SEND_K35);
    expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "你問過要不要這支教學，對方說要，已經傳給他了",
      handled: { kind: "did", text: "已把那支教學傳給他" },
    });
    expect(mockWriteReply).not.toHaveBeenCalled();
  });

  // 11-28: "好，以上那些是要收費的嗎？" The yes gets the tutorial; the question
  // after it is not the bot's to drop.
  it("sends it and gives the rest to the owner when the yes comes with a question", async () => {
    mockReadAnswer.mockResolvedValue({ answer: "yes", more: true });
    const outcome = await send("好，以上那些是要收費的嗎？");

    expect(outcome).toEqual(SENT);
    expect(mockQueueAdd).toHaveBeenCalledWith(...SEND_K35);
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    const notice = mockNotifyOwner.mock.calls[0][0];
    expect(notice.reason).toBe(
      "你問過要不要這支教學，對方說要，已經傳給他了；他同一則還說了別的，請你看一下"
    );
    // Not a "handled, nothing asked of you" notice: he is asked to look.
    expect(notice.handled).toBeUndefined();
  });

  it("closes the offer on the model's no, and sends nothing", async () => {
    mockReadAnswer.mockResolvedValue({ answer: "no", more: false });
    mockWriteReply.mockResolvedValue(null);
    await send("我先看看現在這個就好");

    expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("keeps the offer open, and sends nothing, when the model cannot tell", async () => {
    mockReadAnswer.mockResolvedValue({ answer: "other", more: false });
    mockWriteReply.mockResolvedValue(null);
    await send("對了你是用哪一台電腦");

    expect(mockState.clearOffered).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
    // The message is then handled like any other.
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
  });

  it("does not ask the model about a message too long to be just an answer", async () => {
    mockWriteReply.mockResolvedValue(null);
    await send("我".repeat(121));
    expect(mockReadAnswer).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("does not ask a model where none may answer (canned mode)", async () => {
    setMode("canned");
    await send("那就拜託你囉");
    expect(mockReadAnswer).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("reads the answer to the quota offer the same way", async () => {
    mockState.getOffered.mockResolvedValue("quota");
    mockReadAnswer.mockResolvedValue({ answer: "yes", more: true });
    const outcome = await send("那就拜託你囉，另外想問要付費嗎");

    expect(mockReadAnswer.mock.calls[0][0].question).toBe(QUOTA_OFFER);
    expect(outcome).toMatchObject({ category: "quota", action: "REPLIED" });
    expect(mockNotifyOwner.mock.calls[0][0].reason).toBe(
      "問過要不要省額度的教學，對方說要，已經傳給他了；他同一則還說了別的，請你看一下"
    );
  });
});

describe("runTriage — a sign-off after a question that was answered in the end (2026-11-29)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  // The same question was handed to the owner twice and then answered. The
  // thank-you that followed got nothing, because two rows still said "waiting".
  it("says the thanks line once something was said to the person after the hand-over", async () => {
    alreadySent({ waitingOnOwner: 2, replies: 1 });
    mockPrisma.triageLog.findFirst.mockResolvedValue({ createdAt: new Date(CLAIMED_AT.getTime() - 60_000) });

    const outcome = await send("謝謝");
    expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
    expect(sent()).toEqual([THANKS]);

    const asked = mockPrisma.triageLog.findFirst.mock.calls[0][0];
    expect(asked.where).toMatchObject({ senderId: "user_1", action: "ESCALATED" });
    expect(asked.orderBy).toEqual({ createdAt: "desc" });
  });

  it("still says nothing while the question is waiting and nothing has been said since", async () => {
    alreadySent({ waitingOnOwner: 1, replies: 0 });
    mockPrisma.triageLog.findFirst.mockResolvedValue({ createdAt: new Date(CLAIMED_AT.getTime() - 60_000) });

    const outcome = await send("謝謝");
    expect(outcome).toMatchObject({ category: "thanks", action: "IGNORED" });
    expect(sent()).toEqual([]);
  });

  it("still says nothing when it cannot tell", async () => {
    alreadySent({ waitingOnOwner: 1, replies: 3 });
    mockPrisma.triageLog.findFirst.mockResolvedValue(null);

    expect(await send("謝謝")).toMatchObject({ action: "IGNORED" });
    expect(sent()).toEqual([]);
  });
});

describe("resumeTriage — the person writes again while the turn is at work (2026-11-30)", () => {
  const ROW = {
    id: "log_2",
    action: "PENDING",
    senderId: "user_1",
    messageText: "GG",
    createdAt: new Date("2026-11-30T01:39:33Z"),
    instagramAccountId: "acct_row",
    instagramAccount: { instagramId: "ig_1" },
  };
  const GAVE_WAY = { category: "merged", action: "MERGED", replyText: null };
  const NEWER = { id: "log_3" };

  /** What is still waiting from this person, oldest first; the claimed row is last. */
  function waiting(row = ROW, ...earlier: { id: string; messageText: string }[]) {
    mockPrisma.triageLog.findUnique.mockResolvedValue(row);
    mockPrisma.triageLog.findMany.mockImplementation(
      async ({ where }: { where: { action?: string } }) =>
        where.action === "PENDING" ? [...earlier, { id: row.id, messageText: row.messageText }] : []
    );
  }

  function nothingDone() {
    expect(sent()).toEqual([]);
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
    expect(mockPrisma.triageLog.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.triageLog.findFirst.mockResolvedValue(null);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.markHandoff.mockResolvedValue(undefined);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "stuck", answer: null, reason: "x" });
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  // "GG", then "我在香港" seven seconds later, then "看不到Claude". The first
  // was answered alone with "which step are you stuck on?".
  it("gives way after the message is sorted: nothing is sent, recorded or told", async () => {
    waiting();
    mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    nothingDone();
    expect(mockWriteLine).not.toHaveBeenCalled();
  });

  it("looks for a message of the same person that came after this one and is still waiting", async () => {
    waiting();
    mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);
    await resumeTriage("log_2");

    expect(mockPrisma.triageLog.findFirst.mock.calls[0][0].where).toEqual({
      instagramAccountId: "acct_row",
      senderId: "user_1",
      action: "PENDING",
      id: { notIn: ["log_2"] },
      createdAt: { gte: ROW.createdAt },
    });
  });

  it("gives way after a reply is written, before it is sent", async () => {
    waiting();
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockImplementation(async () => {
      // The person writes again while the reply is being written.
      mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);
      return wrote({ reply: "怎麼了嗎？是哪一步卡住了呢～", why: "x" });
    });

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    expect(mockWriteReply).toHaveBeenCalledTimes(1);
    nothingDone();
  });

  it("gives way after a fixed line is written, before it is sent", async () => {
    waiting({ ...ROW, messageText: "謝謝" });
    mockWriteLine.mockImplementation(async ({ kind }: { kind: LineKind }) => {
      mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);
      return { line: originalLine(kind), written: false };
    });

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    expect(mockWriteLine).toHaveBeenCalledTimes(1);
    nothingDone();
  });

  it("gives way after an answer is read, before anything is sent on it", async () => {
    waiting({ ...ROW, messageText: "那就拜託你囉" });
    mockState.getOffered.mockResolvedValue("K35");
    mockReadAnswer.mockImplementation(async () => {
      mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);
      return { answer: "yes", more: false };
    });

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    expect(mockState.clearOffered).not.toHaveBeenCalled();
    nothingDone();
  });

  // The newer turn was quicker: it read this message too, and answered both.
  it("gives way when a newer turn has already taken this message", async () => {
    waiting();
    mockPrisma.triageLog.findUnique
      .mockResolvedValueOnce(ROW)
      .mockResolvedValue({ action: "MERGED" });

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    nothingDone();
  });

  it("leaves the earlier messages waiting too, for the newer turn to read", async () => {
    waiting(ROW, { id: "log_1", messageText: "嗨" });
    mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);

    expect(await resumeTriage("log_2")).toEqual(GAVE_WAY);
    // Not marked as merged: they are still this person's unanswered messages.
    expect(mockPrisma.triageLog.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.triageLog.findFirst.mock.calls[0][0].where.id).toEqual({
      notIn: ["log_2", "log_1"],
    });
  });

  it("answers as before when nobody wrote again", async () => {
    waiting();
    const outcome = await resumeTriage("log_2");

    expect(outcome).toMatchObject({ category: "stuck", action: "REPLIED" });
    expect(sent()).toEqual([STUCK]);
  });

  it("marks the earlier messages as merged when the turn is over, before its own row", async () => {
    waiting(ROW, { id: "log_1", messageText: "嗨" });
    await resumeTriage("log_2");

    expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["log_1"] }, action: "PENDING" },
      data: { category: "merged", action: "MERGED", reason: "對方接著又傳了新的，跟下一則一起回" },
    });
    expect(mockPrisma.triageLog.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrisma.triageLog.update.mock.invocationCallOrder[0]
    );
    // And not before the reply went out.
    expect(mockSendDirectMessage.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrisma.triageLog.updateMany.mock.invocationCallOrder[0]
    );
  });

  it("finishes what it began once the owner has been told (they asked for him)", async () => {
    waiting({ ...ROW, messageText: "我要找本人" });
    mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);

    const outcome = await resumeTriage("log_2");
    expect(outcome).toMatchObject({ category: "wants_human", action: "REPLIED" });
    expect(sent()).toEqual([HANDOFF]);
    expect(mockState.markHandoff).toHaveBeenCalledWith("ig_1", "user_1");
  });

  it("carries on when it cannot tell whether the person wrote again", async () => {
    waiting();
    mockPrisma.triageLog.findFirst.mockRejectedValue(new Error("db down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await resumeTriage("log_2")).toMatchObject({ category: "stuck", action: "REPLIED" });
    errors.mockRestore();
  });

  // With the wait switched off there is no later turn to give way to.
  it("never gives way when the message is handled on the spot", async () => {
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_2", createdAt: ROW.createdAt });
    mockPrisma.triageLog.findFirst.mockResolvedValue(NEWER);

    const outcome = await runTriage({ ...INPUT, messageText: "GG" });
    expect(outcome).toMatchObject({ category: "stuck", action: "REPLIED" });
    expect(sent()).toEqual([STUCK]);
  });
});

describe("runTriage — a link that will not open (2026-11-30)", () => {
  const ASK = "請問你人在香港嗎？";
  const DOCS = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
  const DOCS_MESSAGE = `這是 Google 文件版 香港也打得開～\n${DOCS}`;
  // The row that records the link itself being sent, and the opening DM before it.
  const REVEAL_LOG = { ...PRIOR_LOG, commentId: "reveal:user_1" };
  const OPENING_LOG = { ...PRIOR_LOG, commentId: "comment_9" };
  const RESEND_JOB = [
    "process-postback",
    {
      instagramAccountId: "ig_1",
      userId: "user_1",
      payload: "followcheck:auto_1",
      strictFollow: true,
      plainText: true,
    },
    { jobId: "triage_send_auto_1_log_1" },
  ];
  const cannotOpen = (reason = "對方說連結打不開") =>
    mockAnswerFromPages.mockResolvedValue({ category: "missing_link", answer: null, reason });

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([REVEAL_LOG, OPENING_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K36", title: "三個音效外掛", content: "安裝步驟…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockImplementation(
      async ({ where }: { where: { key?: string } }) =>
        where.key === "K36::docs" ? { url: DOCS } : null
    );
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
  });

  // Since 2026-12-13 the question is asked only about a page with no Google
  // Docs copy; a page with one gets the copy at once (see below).
  describe("said for the first time, about a page with no Google Docs copy", () => {
    beforeEach(() => {
      mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    });

    // His rule of 12-18: nobody is asked where they are any more. With no
    // copy to send, the link goes again as plain text.
    it("sends the link again as text, and asks nothing about where they are", async () => {
      cannotOpen();
      const outcome = await send("連結打不開");

      expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
      expect(sent()).toEqual([]);
      expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    });

    it.each(["開不到鏈接", "链接点不进去", "頁面無法開啟", "the link won't open", "can't open it"])(
      "does so for %s",
      async (message) => {
        cannotOpen();
        await send(message);
        expect(sent()).not.toContain(ASK);
        expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
      }
    );

    it("does so when it is the reply writer that sees what the person means", async () => {
      mockWriteReply.mockResolvedValue(wrote({ resend: true, why: "對方說連結點不開" }));
      await send("你傳的那個我這邊一直開不了欸");

      expect(sent()).toEqual([]);
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    });

    // The same link would not open where they are: there is nothing to send.
    it("is the owner's when they say they are in Hong Kong or Macau", async () => {
      for (const message of ["我在香港，連結打不開", "澳門開不到"]) {
        vi.mocked(mockPrisma.triageLog.create).mockClear();
        mockQueueAdd.mockClear();
        cannotOpen();
        const outcome = await send(message);
        expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
        expect(logged().reason).toBe("對方人在香港、連結打不開，可是這一頁還沒有 Google 文件版");
        expect(mockQueueAdd).not.toHaveBeenCalled();
      }
    });

    // "It never came" is about the message, not the page: sending it again settles it.
    it("sends the link again, as before, when the link never came", async () => {
      cannotOpen("對方說沒有拿到東西");
      const outcome = await send("我這邊什麼都沒有欸");

      expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
      expect(sent()).toEqual([]);
      expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    });

    it("sends the link again, as before, for the phrases that mean it never came", async () => {
      const outcome = await send("沒收到連結");
      expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    });

    it("does not ask twice in a day: the second time the link is sent again", async () => {
      alreadySent({ lines: ["ask_region"] });
      cannotOpen();
      await send("連結打不開");

      expect(sent()).toEqual([]);
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    });
  });

  describe("someone who has said where they are", () => {
    it("gets the Google Docs copy at once, with no model asked", async () => {
      const outcome = await send("我在香港，連結打不開");

      expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(logged()).toMatchObject({ pageKey: "K36" });
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    });

    it("gets it when they said so earlier the same day", async () => {
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "我在香港😂", action: "ESCALATED", replyText: null },
      ]);
      cannotOpen();
      await send("那個連結開不到");

      expect(sent()).toEqual([DOCS_MESSAGE]);
    });

    it("tells the owner it was sent", async () => {
      await send("我在香港，連結打不開");
      expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
        reason: "對方人在香港、連結打不開，已經把 Google 文件版傳給他了",
        handled: { kind: "did", text: "已把那一頁的 Google 文件版連結傳給他" },
      });
    });

    it("is not asked when they said they are somewhere else: the link is sent again", async () => {
      mockPrisma.triagePage.findFirst.mockResolvedValue(null);
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "我不在香港", action: "REPLIED", replyText: "〔重傳連結〕" },
      ]);
      cannotOpen();
      await send("還是打不開");

      expect(sent()).toEqual([]);
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    });

    it("gets the copy all the same when they said they are somewhere else and the page has one (12-13)", async () => {
      mockPrisma.triageLog.findMany.mockResolvedValue([
        { messageText: "我不在香港", action: "REPLIED", replyText: "〔重傳連結〕" },
      ]);
      cannotOpen();
      await send("還是打不開");

      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    // His rule of 12-18: Macau gets the copy like Hong Kong.
    it("gets the copy in Macau too", async () => {
      cannotOpen();
      const outcome = await send("我人在澳門，連結打不開");

      expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });
  });

  describe("the answer to the question", () => {
    beforeEach(() => {
      mockState.wasAskedRegion.mockResolvedValue(true);
    });

    it.each(["是", "對", "係呀", "我在香港", "香港人", "yes", "對，在香港"])(
      "sends the Google Docs copy of their page when they say %s",
      async (yes) => {
        const outcome = await send(yes);

        expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
        expect(sent()).toEqual([DOCS_MESSAGE]);
        expect(mockPrisma.triagePage.findFirst.mock.calls[0][0].where).toEqual({
          instagramAccountId: "acct_row",
          key: "K36::docs",
        });
        expect(mockState.clearAskedRegion).toHaveBeenCalledWith("ig_1", "user_1");
        expect(mockQueueAdd).not.toHaveBeenCalled();
        expect(mockAnswerFromPages).not.toHaveBeenCalled();
      }
    );

    it.each(["不是", "不在香港", "我不是香港人", "唔係", "no"])(
      "sends the link again, as before, when they say %s",
      async (no) => {
        const outcome = await send(no);

        expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
        expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
        expect(sent()).toEqual([]);
        expect(mockState.clearAskedRegion).toHaveBeenCalledWith("ig_1", "user_1");
      }
    );

    it("asks the model when the answer is neither, and goes by what it reads", async () => {
      mockReadAnswer.mockResolvedValue({ answer: "no", more: false });
      await send("我在台北啦");

      expect(mockReadAnswer.mock.calls[0][0]).toMatchObject({ question: ASK, message: "我在台北啦" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
    });

    it("leaves the question open when the message is about something else", async () => {
      mockReadAnswer.mockResolvedValue({ answer: "other", more: false });
      mockWriteReply.mockResolvedValue(null);
      await send("對了這個要付費嗎？");

      expect(mockState.clearAskedRegion).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
    });

    it("sends the copy when they say it will not open again instead of answering", async () => {
      cannotOpen();
      const outcome = await send("還是打不開");

      expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    });

    it("sends the copy when they answer Macau (12-18)", async () => {
      const outcome = await send("我在澳門");

      expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
      expect(mockState.clearAskedRegion).toHaveBeenCalledWith("ig_1", "user_1");
    });
  });

  describe("the Google Docs copy", () => {
    beforeEach(() => {
      mockState.wasAskedRegion.mockResolvedValue(true);
    });

    it("is the owner's to answer when the page has none yet", async () => {
      mockPrisma.triagePage.findFirst.mockResolvedValue(null);
      const outcome = await send("是");

      expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
      expect(logged().reason).toBe("對方人在香港、連結打不開，可是這一頁還沒有 Google 文件版");
      expect(sent()).toEqual([]);
    });

    it.each([
      "https://evil.example/document/d/1",
      "http://docs.google.com/document/d/1",
      "https://docs.google.com.evil.example/d/1",
      "",
    ])("never sends %s: only an address on Google's own hosts goes out", async (url) => {
      mockPrisma.triagePage.findFirst.mockResolvedValue({ url });
      const outcome = await send("是");

      expect(outcome).toMatchObject({ action: "ESCALATED" });
      expect(sent()).toEqual([]);
    });

    // The Docs copy must not be a way around the follow check.
    it("goes only to someone the link itself was sent to; anyone else gets the campaign's own message", async () => {
      mockPrisma.dmLog.findMany.mockResolvedValue([OPENING_LOG]);
      const outcome = await send("是");

      expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
      expect(mockQueueAdd).toHaveBeenCalledWith(...RESEND_JOB);
      expect(sent()).toEqual([]);
    });

    it("is of the page they were sent most recently", async () => {
      mockPrisma.triagePage.findMany.mockResolvedValue([
        { key: "K35", title: "六個隱藏功能", content: "…", url: "https://example.com/page", keywords: [] },
      ]);
      mockPrisma.triagePage.findFirst.mockResolvedValue({ url: DOCS });
      await send("是");

      expect(mockPrisma.triagePage.findFirst.mock.calls[0][0].where.key).toBe("K35::docs");
      expect(logged()).toMatchObject({ pageKey: "K35" });
    });

    // One campaign, the same tutorial in two languages: either copy will do.
    it("is the copy of the campaign's other page when the first has none", async () => {
      const both = {
        ...REVEAL_LOG,
        automation: {
          ...PRIOR_LOG.automation,
          trackedLinks: [
            { destinationUrl: "https://example.com/page-en" },
            { destinationUrl: "https://example.com/page" },
          ],
        },
      };
      mockPrisma.dmLog.findMany.mockResolvedValue([both]);
      mockPrisma.triagePage.findMany.mockResolvedValue([
        { key: "K36_EN", title: "3 Sound Plugins", content: "…", url: "https://example.com/page-en", keywords: [] },
        { key: "K36", title: "三個音效外掛", content: "…", url: "https://example.com/page", keywords: [] },
      ]);
      await send("是");

      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(logged()).toMatchObject({ pageKey: "K36" });
    });

    // The link that will not open is the newest one. An older campaign's
    // copy is a different tutorial, and is not what they asked for.
    it("is never the copy of an older campaign's page", async () => {
      const newest = {
        ...REVEAL_LOG,
        automation: {
          ...PRIOR_LOG.automation,
          id: "auto_2",
          trackedLinks: [{ destinationUrl: "https://example.com/newest" }],
        },
      };
      mockPrisma.dmLog.findMany.mockResolvedValue([newest, REVEAL_LOG]);
      mockPrisma.triagePage.findMany.mockResolvedValue([
        { key: "K35", title: "六個隱藏功能", content: "…", url: "https://example.com/newest", keywords: [] },
        { key: "K36", title: "三個音效外掛", content: "…", url: "https://example.com/page", keywords: [] },
      ]);
      const outcome = await send("是");

      expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
      expect(logged().reason).toBe("對方人在香港、連結打不開，可是這一頁還沒有 Google 文件版");
      expect(sent()).toEqual([]);
    });

    it("counts towards the day's replies like any other", async () => {
      alreadySent({ replies: 20 });
      const outcome = await send("是");

      expect(outcome).toMatchObject({ action: "SKIPPED_CAP" });
      expect(sent()).toEqual([]);
    });

    it("is only logged, not sent, in a dry run", async () => {
      setMode("dry_run");
      const outcome = await send("是");

      expect(outcome).toMatchObject({ action: "DRY_RUN", replyText: DOCS_MESSAGE });
      expect(sent()).toEqual([]);
    });
  });

  it("reads which rows of the campaign log delivered the link", async () => {
    await send("沒有問題");
    expect(mockPrisma.dmLog.findMany.mock.calls[0][0].select).toMatchObject({ commentId: true });
  });
});

// ─── 2026-12-01 ───────────────────────────────────────────────────────────────
//
// Two wishes of the owner's. Not every reply ends in a "～". And under each
// notice a button that pauses the automatic replies for that one person, or
// hands the conversation back, with what they wrote meanwhile answered then.

describe("runTriage — someone the owner paused from the notice (2026-12-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.isPaused.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
  });

  it("is sent nothing, and the log says why", async () => {
    const outcome = await send("裝好之後要怎麼確認有成功？");

    expect(outcome).toMatchObject({ category: "other", action: "SKIPPED_OWNER_ACTIVE" });
    expect(logged().reason).toBe("你按了「暫停 AI 回覆」，這個人先不自動回");
    expect(sent()).toEqual([]);
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
    expect(mockWriteReply).not.toHaveBeenCalled();
    expect(mockState.isPaused).toHaveBeenCalledWith("ig_1", "user_1");
  });

  // A pause must not swallow a real question: he still hears of it.
  it("still tells the owner about a real question from them", async () => {
    await send("裝好之後要怎麼確認有成功？");

    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      messageText: "裝好之後要怎麼確認有成功？",
      reason: "你按了「暫停 AI 回覆」，這個人先不自動回",
      logId: "log_1",
      draft: null,
    });
  });

  it("says nothing to the owner about a pleasantry", async () => {
    const outcome = await send("謝謝");
    expect(outcome).toMatchObject({ category: "thanks", action: "SKIPPED_OWNER_ACTIVE" });
    expect(mockNotifyOwner).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it("drops a draft that was waiting for them: the owner has said he will answer", async () => {
    await send("裝好之後要怎麼確認有成功？");
    expect(mockDropPendingDrafts).toHaveBeenCalledTimes(1);
  });

  it("is not re-sent their link either", async () => {
    await send("沒收到連結");
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});

describe("runTriage — handing over, and the notice that offers to hand back (2026-12-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.markHandoff.mockResolvedValue(undefined);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
  });

  // The notice is drawn with "繼續 AI 回覆" only if the conversation is already
  // marked as the owner's when it is drawn.
  it("marks the conversation as the owner's before it tells him", async () => {
    await send("我要找本人");

    expect(mockState.markHandoff.mock.invocationCallOrder[0]).toBeLessThan(
      mockNotifyOwner.mock.invocationCallOrder[0]
    );
    expect(mockNotifyOwner.mock.calls[0][1]).toEqual({ ring: true });
    expect(sent()).toEqual([HANDOFF]);
  });

  it("names, in every notice, the row its button is about", async () => {
    await send("我要找本人");
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({ logId: "log_1" });
  });
});

describe("runTriage — a reply said the way the owner says things (2026-12-01)", () => {
  // Of every three replies the first may keep its "～", the second one "哦",
  // the third neither. What that does to a sentence is tested with inHisVoice.
  const FIRST = 1;
  const SECOND = 2;
  const THIRD = 3;

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.takeReplyNumber.mockResolvedValue(THIRD);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
  });

  const WRITTEN = "不是電腦壞掉哦，重新安裝一次就可以了～";

  it("goes out without the ～ when it is not this reply's turn to keep one", async () => {
    const outcome = await send("謝謝");

    expect(sent()).toEqual(["不用客氣 有問題都可以問我"]);
    // What is logged is what was sent.
    expect(outcome).toMatchObject({ action: "REPLIED", replyText: "不用客氣 有問題都可以問我" });
    expect(logged().replyText).toBe("不用客氣 有問題都可以問我");
  });

  it("keeps the ～ on the first reply of three", async () => {
    mockState.takeReplyNumber.mockResolvedValue(FIRST);
    await send("謝謝");
    expect(sent()).toEqual([THANKS]);
  });

  it("is counted for the account, once per reply that goes out", async () => {
    await send("謝謝");
    expect(mockState.takeReplyNumber).toHaveBeenCalledTimes(1);
    expect(mockState.takeReplyNumber).toHaveBeenCalledWith("ig_1");
  });

  it.each([
    [FIRST, "不是電腦壞掉 重新安裝一次就可以了～"],
    [SECOND, "不是電腦壞掉哦 重新安裝一次就可以了"],
    [THIRD, "不是電腦壞掉 重新安裝一次就可以了"],
  ])("holds what the model writes to it: reply %i of three", async (number, heard) => {
    mockState.takeReplyNumber.mockResolvedValue(number);
    mockWriteReply.mockResolvedValue(wrote({ reply: WRITTEN, why: "回答安裝問題" }));
    await send("這是不是我電腦的問題");
    expect(sent()).toEqual([heard]);
  });

  // "好的哦" is what the follower pointed at.
  it("never lets 好的哦 out, on any reply", async () => {
    for (const number of [FIRST, SECOND, THIRD]) {
      mockSendDirectMessage.mockClear();
      mockPrisma.triageLog.create.mockResolvedValue({ id: `log_${number}`, createdAt: CLAIMED_AT });
      mockState.takeReplyNumber.mockResolvedValue(number);
      mockWriteReply.mockResolvedValue(wrote({ reply: "好的哦，明天試的時候有問題再跟我說", why: "x" }));
      await runTriage({ ...INPUT, messageId: `mid_${number}`, messageText: "那我明天再弄弄看好了" });
      expect(sent()).toEqual(["好的 明天試的時候有問題再跟我說"]);
    }
  });

  it("shows the owner what actually went out", async () => {
    mockWriteReply.mockResolvedValue(wrote({ reply: WRITTEN, why: "回答安裝問題" }));
    await send("這是不是我電腦的問題");
    expect(mockNotifyOwner.mock.calls[0][0].handled).toEqual({
      kind: "auto",
      text: "不是電腦壞掉 重新安裝一次就可以了",
    });
  });

  it("never touches a path or a range in the same reply", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({ reply: "把它放到 ~/.claude/skills/，大概等 3~5 分鐘就好了～", why: "x" })
    );
    await send("要放在哪裡");
    expect(sent()).toEqual(["把它放到 ~/.claude/skills/ 大概等 3~5 分鐘就好了"]);
  });

  it("leaves a reply in English as it is", async () => {
    const english = "Sure, just follow step one, and you're set!";
    mockWriteReply.mockResolvedValue(wrote({ reply: english, why: "x" }));
    await send("how do I start");
    expect(sent()).toEqual([english]);
  });

  // He reads a draft before it goes out: nothing is taken from it but what
  // he never says.
  it("writes a draft his way too, keeping its ～ and its 哦", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({
        reply: "好的哦，連結在這裡哦～ https://evil.example/x",
        why: "對方要連結",
        hold: "回覆裡有你沒發過的連結（https://evil.example/x），要你看過才發",
      })
    );
    const outcome = await send("可以再給我一次連結嗎");

    expect(outcome).toMatchObject({ action: "ESCALATED" });
    expect(logged().replyText).toBe("好的 連結在這裡哦～ https://evil.example/x");
    expect(mockNotifyOwner.mock.calls[0][0].draft).toMatchObject({
      text: "好的 連結在這裡哦～ https://evil.example/x",
    });
    // Nothing went out, so nothing was counted.
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();
  });

  it("goes out as written when the count cannot be read", async () => {
    mockState.takeReplyNumber.mockRejectedValue(new Error("redis down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mockWriteReply.mockResolvedValue(wrote({ reply: WRITTEN, why: "x" }));

    await send("這是不是我電腦的問題");
    expect(sent()).toEqual([WRITTEN]);
    errors.mockRestore();
  });

  it("is not counted for a reply that is only logged, or that the day's limit holds back", async () => {
    setMode("dry_run");
    await send("謝謝");
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();

    setMode("full");
    alreadySent({ replies: 20 });
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_2", createdAt: CLAIMED_AT });
    await runTriage({ ...INPUT, messageId: "mid_2", messageText: "謝謝" });
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();
  });
});

describe("answerHeldBack — the owner hands a conversation back (2026-12-01)", () => {
  const at = (minutes: number) => new Date(CLAIMED_AT.getTime() + minutes * 60_000);
  const row = (id: string, messageText: string, minutes: number) => ({
    id,
    senderId: "user_1",
    messageText,
    createdAt: at(minutes),
    instagramAccount: { instagramId: "ig_1" },
  });
  const FIRST = row("log_1", "现在是出现这个", 0);
  const LAST = row("log_2", "这个是不是我电脑问题", 10);
  const ANSWER = "不是電腦壞掉哦，重新安裝一次就可以了";

  /** The rows of the hand-back that are still waiting; every other read finds nothing. */
  function waiting(...rows: ReturnType<typeof row>[]) {
    mockPrisma.triageLog.findMany.mockImplementation(
      async ({ where }: { where: { id?: { in?: string[] }; action?: string } }) =>
        where.id?.in && where.action === "PENDING" ? rows : []
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.triageLog.findFirst.mockResolvedValue(null);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockResolvedValue(wrote({ reply: ANSWER, why: "回答安裝問題" }));
    waiting(FIRST, LAST);
  });

  it("answers, once, everything the person wrote meanwhile", async () => {
    const outcome = await answerHeldBack(["log_1", "log_2"]);

    expect(outcome).toMatchObject({ category: "other", action: "REPLIED", replyText: ANSWER });
    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([ANSWER]);
    // The model reads all of it, a line each, however far apart it was written.
    expect(mockAnswerFromPages.mock.calls[0][0]).toBe("现在是出现这个\n这个是不是我电脑问题");
  });

  it("writes the outcome onto the last message, and marks the earlier ones as answered with it", async () => {
    await answerHeldBack(["log_1", "log_2"]);

    expect(mockPrisma.triageLog.update.mock.calls[0][0]).toMatchObject({
      where: { id: "log_2" },
      data: { action: "REPLIED", replyText: ANSWER },
    });
    expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["log_1"] }, action: "PENDING" },
      data: { category: "merged", action: "MERGED", reason: "對方接著又傳了新的，跟下一則一起回" },
    });
  });

  it("reads only the rows it was given, and of those only the ones still waiting", async () => {
    await answerHeldBack(["log_1", "log_2"]);

    const { where, orderBy } = mockPrisma.triageLog.findMany.mock.calls[0][0];
    expect(where).toEqual({ id: { in: ["log_1", "log_2"] }, action: "PENDING" });
    expect(orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
  });

  it("tells the owner what was answered, with all of what the person wrote", async () => {
    await answerHeldBack(["log_1", "log_2"]);

    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      messageText: "现在是出现这个 ／ 这个是不是我电脑问题",
      logId: "log_2",
      handled: { kind: "auto", text: ANSWER },
    });
  });

  // Nothing else would come back for these rows.
  it("never gives way to a newer message", async () => {
    mockPrisma.triageLog.findFirst.mockResolvedValue({ id: "log_9" });
    const outcome = await answerHeldBack(["log_1", "log_2"]);

    expect(outcome).toMatchObject({ action: "REPLIED" });
    expect(sent()).toEqual([ANSWER]);
  });

  it("checks what every turn checks: paused again in the meantime, nothing is sent", async () => {
    mockState.isPaused.mockResolvedValue(true);
    const outcome = await answerHeldBack(["log_1", "log_2"]);

    expect(outcome).toMatchObject({ action: "SKIPPED_OWNER_ACTIVE" });
    expect(sent()).toEqual([]);
  });

  it("leaves a message that is the owner's to him", async () => {
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "對方想談合作" }));
    const outcome = await answerHeldBack(["log_1", "log_2"]);

    expect(outcome).toMatchObject({ action: "ESCALATED" });
    expect(sent()).toEqual([]);
  });

  it("is nothing when none of the rows is waiting any more", async () => {
    waiting();
    expect(await answerHeldBack(["log_1", "log_2"])).toBeNull();
    expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it("marks the rows as ignored when triage was switched off in the meantime", async () => {
    setMode("off");
    expect(await answerHeldBack(["log_1", "log_2"])).toBeNull();

    expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["log_1", "log_2"] }, action: "PENDING" },
      data: { category: "other", action: "IGNORED", reason: "處理之前自動分流被關掉了" },
    });
    expect(sent()).toEqual([]);
  });

  describe("with a picture among the messages", () => {
    const PICTURE = row("log_1", "［圖片］", 0);
    const IMAGE = { mediaType: "image/png" as const, data: "aGVsbG8=" };
    const URL = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1";

    it("looks at it when its address is still kept", async () => {
      waiting(PICTURE, LAST);
      mockState.getAttachmentUrls.mockImplementation(async (logId: string) =>
        logId === "log_1" ? [URL] : []
      );
      mockFetchImages.mockResolvedValue([IMAGE]);
      const outcome = await answerHeldBack(["log_1", "log_2"]);

      expect(mockFetchImages).toHaveBeenCalledWith([URL]);
      expect(mockWriteReply.mock.calls[0][0]).toMatchObject({
        message: "［圖片］\n这个是不是我电脑问题",
        images: [IMAGE],
      });
      expect(outcome).toMatchObject({ category: "attachment", action: "REPLIED" });
    });

    // The address is kept for half an hour. After that nobody but the owner
    // can open the picture, and he is told so instead of the model guessing.
    it("is the owner's when the picture's address has aged out", async () => {
      waiting(PICTURE, LAST);
      mockState.getAttachmentUrls.mockResolvedValue([]);
      const outcome = await answerHeldBack(["log_1", "log_2"]);

      expect(outcome).toMatchObject({ category: "attachment", action: "ESCALATED" });
      expect(mockWriteReply).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });

  it("never throws", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPrisma.triageLog.findMany.mockRejectedValue(new Error("db down"));
    expect(await answerHeldBack(["log_1"])).toBeNull();
    errors.mockRestore();
  });
});
// ─── 2026-12-02 ───────────────────────────────────────────────────────────────
//
// A notice said "needs you" and had one button under it, "暫停 AI 回覆": the
// model had handed the message over and written nothing. The owner asked for
// a draft there, with 送出 and 修改 under it. The same morning a thank-you got
// no answer because the sign-off line had gone out half a minute before.

describe("runTriage — a message that is the owner's comes with a draft (2026-12-02)", () => {
  const DRAFT = "是同一頁哦，兩支影片給的都是 Mailerfind 的教學";

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockResolvedValue(
      wrote({ owner: true, reply: DRAFT, why: "不確定兩個頁面是不是同一頁" })
    );
  });

  it("sends the person nothing", async () => {
    const outcome = await send("請問老師兩個找客戶的網頁都是一樣的嗎？");

    expect(outcome).toMatchObject({ category: "other", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();
  });

  it("puts the draft under the notice, written the way he says things", async () => {
    await send("請問老師兩個找客戶的網頁都是一樣的嗎？");

    // "哦" is kept, as in every draft: he reads it first. The comma is not.
    const written = "是同一頁哦 兩支影片給的都是 Mailerfind 的教學";
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      messageText: "請問老師兩個找客戶的網頁都是一樣的嗎？",
      logId: "log_1",
      draft: { logId: "log_1", text: written, at: CLAIMED_AT.getTime() },
    });
    // It only asks: nothing was answered or done.
    expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("handled");
  });

  it("stores the draft on the row its buttons point at, before the notice goes out", async () => {
    await send("請問老師兩個找客戶的網頁都是一樣的嗎？");

    expect(logged()).toMatchObject({
      action: "ESCALATED",
      replyText: "是同一頁哦 兩支影片給的都是 Mailerfind 的教學",
      reason: "不確定兩個頁面是不是同一頁",
    });
    expect(mockPrisma.triageLog.update.mock.invocationCallOrder[0]).toBeLessThan(
      mockNotifyOwner.mock.invocationCallOrder[0]
    );
  });

  it("replaces an older draft for the same person", async () => {
    await send("請問老師兩個找客戶的網頁都是一樣的嗎？");
    expect(mockDropPendingDrafts).toHaveBeenCalledTimes(1);
  });

  it("remembers which tutorial the draft offers, so that sending it opens the offer", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({ owner: true, reply: "我有做過剪片的教學 要的話我把連結傳給你～", offeredKey: "K26", why: "x" })
    );
    await send("老師可以教我剪片嗎 想跟你合作");

    expect(logged()).toMatchObject({ action: "ESCALATED", pageKey: "K26" });
    // Not opened yet: it opens when he sends the draft.
    expect(mockState.markOffered).not.toHaveBeenCalled();
  });

  it("is a plain notice, as before, when the model wrote no draft", async () => {
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "廣告訊息" }));
    await send("免費領取優惠 點這裡");

    expect(logged()).toMatchObject({ action: "ESCALATED", replyText: null });
    expect(mockNotifyOwner.mock.calls[0][0]).not.toHaveProperty("draft");
    expect(mockDropPendingDrafts).not.toHaveBeenCalled();
  });
});

describe("runTriage — a thank-you after the sign-off line has been said (2026-12-02)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "no_question", answer: null, reason: "x" });
  });

  // "等一下喲" got the sign-off line. Half a minute later: "我先尝试看看" and
  // "谢谢你", read as one message, and nothing came back.
  it("answers the thank-you, briefly, when the sign-off line went out a moment ago", async () => {
    alreadySent({ lines: [SIGN_OFF], invitedJustNow: true });
    const outcome = await send("我先尝试看看\n谢谢你");

    expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
    expect(sent()).toEqual([THANKS_SHORT]);
  });

  it("answers it with the full thanks line when the sign-off line was hours ago", async () => {
    alreadySent({ lines: [SIGN_OFF] });
    await send("我先尝试看看\n谢谢你");
    expect(sent()).toEqual([THANKS]);
  });

  it("does so for the phrases the list knows as well", async () => {
    alreadySent({ lines: [SIGN_OFF], invitedJustNow: true });
    const outcome = await send("沒問題 謝謝");

    expect(outcome).toMatchObject({ category: "thanks", action: "REPLIED" });
    expect(sent()).toEqual([THANKS_SHORT]);
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
  });

  // Two polite people must not end up in a loop.
  it("says nothing the third time: both lines have been said today", async () => {
    alreadySent({ lines: [SIGN_OFF, THANKS] });
    const outcome = await send("好的 謝謝你");

    expect(outcome).toMatchObject({ action: "IGNORED" });
    expect(sent()).toEqual([]);
  });

  it("still says nothing to a second sign-off without a thank-you in it", async () => {
    alreadySent({ lines: [SIGN_OFF] });
    const outcome = await send("我先試試看");

    expect(outcome).toMatchObject({ category: "no_problem", action: "IGNORED" });
    expect(sent()).toEqual([]);
  });

  it("says the sign-off line, as before, when it has not been said yet", async () => {
    alreadySent();
    await send("我先尝试看看\n谢谢你");
    expect(sent()).toEqual([SIGN_OFF]);
  });
});

// The owner's rules of 2026-12-04, from the conversation in IMG_5680: someone
// the bot (or he) has already talked with, or who was already sent a link,
// is not told to follow first when they ask for their link again.
describe("runTriage — someone already talked with (2026-12-04)", () => {
  const DIRECT_JOB = [
    "process-postback",
    { instagramAccountId: "ig_1", userId: "user_1", payload: "reveal:auto_1", plainText: true },
    { jobId: "triage_send_auto_1_log_1" },
  ];
  const STRICT_JOB = [
    "process-postback",
    {
      instagramAccountId: "ig_1",
      userId: "user_1",
      payload: "followcheck:auto_1",
      strictFollow: true,
      plainText: true,
    },
    { jobId: "triage_send_auto_1_log_1" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([]);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.getOffered.mockResolvedValue(null);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
  });

  it("sends the link straight away to someone the bot has talked with", async () => {
    alreadySent({ talkedWith: true });
    const outcome = await send("沒收到");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: "〔重傳連結〕" });
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
    expect(mockQueueAdd).toHaveBeenCalledWith(...DIRECT_JOB);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方說沒收到連結，之前聊過天或拿過連結，已經直接重傳給他了",
      handled: { kind: "did", text: "已用純文字直接重傳他那支的連結" },
    });
  });

  it("does the same for someone who was sent a link before, and says so to the owner", async () => {
    mockPrisma.dmLog.count.mockResolvedValue(1);
    await send("已追蹤");

    expect(mockQueueAdd).toHaveBeenCalledWith(...DIRECT_JOB);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方打字說已經追蹤，之前聊過天或拿過連結，已經直接把連結傳給他了",
    });
  });

  it("still sends a stranger's link through the follow check", async () => {
    await send("沒收到");
    expect(mockQueueAdd).toHaveBeenCalledWith(...STRICT_JOB);
  });

  // Otherwise a stranger who never followed would get the link by saying
  // "I never got it" on two days: the first re-send would make them known.
  it("does not count turns that only dealt with the link, or pleasantries", async () => {
    await send("沒收到");

    const known = mockPrisma.triageLog.count.mock.calls
      .map((call) => call[0].where)
      .find((where: CountWhere) => where.OR);
    expect(known).toEqual({
      instagramAccountId: "acct_row",
      senderId: "user_1",
      id: { notIn: ["log_1"] },
      OR: [
        { action: "SENT_BY_OWNER" },
        {
          action: "REPLIED",
          category: {
            notIn: ["missing_link", "followed", "ask_region", "keyword", "no_problem", "ack", "thanks"],
          },
        },
      ],
    });
    expect(mockPrisma.dmLog.count).toHaveBeenCalledWith({
      where: {
        instagramAccountId: "acct_row",
        commenterId: "user_1",
        status: "SENT",
        commentId: { startsWith: "reveal:" },
      },
    });
  });

  it("is sent once a day all the same: a second ask is the owner's", async () => {
    alreadySent({ talkedWith: true });
    mockState.claimResend.mockResolvedValue(false);
    const outcome = await send("還是沒收到");

    expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("falls back to the follow check when it cannot tell", async () => {
    mockPrisma.dmLog.count.mockRejectedValue(new Error("db down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await send("沒收到");

    expect(mockQueueAdd).toHaveBeenCalledWith(...STRICT_JOB);
    errors.mockRestore();
  });
});

// The owner's rules of 2026-12-04 for Hong Kong: a screenshot of a page that
// will not open, "I am in Hong Kong", or "the link will not open". Since
// 12-18 nobody is asked where they are: the Google Docs copy goes at once.
describe("runTriage — Hong Kong, as the owner put it on 2026-12-04", () => {
  const DOCS = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
  const DOCS_MESSAGE = `這是 Google 文件版 香港也打得開～\n${DOCS}`;
  const REVEAL_LOG = { ...PRIOR_LOG, commentId: "reveal:user_1" };
  const OPENING_LOG = { ...PRIOR_LOG, commentId: "comment_9" };
  const picture = {
    ...INPUT,
    messageText: "",
    attachmentKind: "image" as const,
    attachmentUrls: ["https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1"],
  };
  const IMAGE = { mediaType: "image/jpeg", data: "aGVsbG8=" };

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.findUnique.mockResolvedValue(null);
    mockPrisma.dmLog.findMany.mockResolvedValue([REVEAL_LOG, OPENING_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K36", title: "三個音效外掛", content: "安裝步驟…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockImplementation(
      async ({ where }: { where: { key?: string } }) =>
        where.key === "K36::docs" ? { url: DOCS } : null
    );
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockFetchImages.mockResolvedValue([IMAGE]);
  });

  it("sends the copy at once when a picture shows the page will not open (12-13)", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({ resend: true, wontOpen: true, seen: "Claude 的頁面顯示這個地區不能用", why: "頁面打不開" })
    );
    const outcome = await runTriage(picture);

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
  });

  // 12-18: nobody is asked. The picture shows the region screen, and the
  // page has no copy: the same link would not open either, so it is his.
  it("leaves it to the owner when the picture's page has no copy", async () => {
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    mockWriteReply.mockResolvedValue(
      wrote({ resend: true, wontOpen: true, seen: "Claude 的頁面顯示這個地區不能用", why: "頁面打不開" })
    );
    const outcome = await runTriage(picture);

    expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("sends the copy the same when the words say it, however they put it", async () => {
    mockWriteReply.mockResolvedValue(wrote({ resend: true, wontOpen: true, why: "點進去什麼都沒有" }));
    const outcome = await send("點進去什麼都沒有欸");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
  });

  it("sends the link again, with no question, when the picture shows it never came", async () => {
    mockWriteReply.mockResolvedValue(
      wrote({ resend: true, wontOpen: false, seen: "電腦版 IG，那則訊息顯示 No longer available" })
    );
    const outcome = await runTriage(picture);

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: "〔重傳連結〕" });
    expect(sent()).toEqual([]);
    expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({ payload: "followcheck:auto_1" });
  });

  it("sends the copy to someone who said before that they are in Hong Kong and writes 沒收到", async () => {
    mockPrisma.triageLog.findMany.mockResolvedValue([
      { messageText: "我在香港", action: "REPLIED", replyText: "好的" },
    ]);
    const outcome = await send("沒收到");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("does not ask again someone who was sent a copy before", async () => {
    mockPrisma.triageLog.findMany.mockResolvedValue([
      { messageText: "是", action: "REPLIED", replyText: DOCS_MESSAGE },
    ]);
    mockAnswerFromPages.mockResolvedValue({ category: "missing_link", answer: null, reason: "打不開" });
    await send("這支的連結也打不開");

    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
  });

  it("goes by the newest thing they said about where they are", async () => {
    // A page with no copy: Hong Kong would be the owner's, elsewhere a resend.
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    // A fresh list for every query, newest first, as the database gives it.
    mockPrisma.triageLog.findMany.mockImplementation(async () => [
      { messageText: "我現在不在香港了", action: "REPLIED", replyText: "好的" },
      { messageText: "我在香港", action: "REPLIED", replyText: "好的" },
    ]);
    mockAnswerFromPages.mockResolvedValue({ category: "missing_link", answer: null, reason: "打不開" });
    await send("連結打不開");

    expect(sent()).toEqual([]);
    expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({ payload: "followcheck:auto_1" });
  });

  it("sends the copy, not the link, to someone in Hong Kong who types 已追蹤", async () => {
    mockPrisma.triageLog.findMany.mockResolvedValue([
      { messageText: "我人在香港喔", action: "REPLIED", replyText: "好的" },
    ]);
    await send("已追蹤");

    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  describe("someone whose link came the moment they commented", () => {
    beforeEach(() => {
      // No row says the link itself was sent: they followed already.
      mockPrisma.dmLog.findMany.mockResolvedValue([OPENING_LOG]);
      mockState.wasAskedRegion.mockResolvedValue(true);
    });

    it("gets the copy when Instagram says they follow", async () => {
      mockGetUserFollowStatus.mockResolvedValue(true);
      await send("是");

      expect(mockGetUserFollowStatus).toHaveBeenCalledWith("plain:enc", "user_1");
      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("gets it when they are someone already talked with, with no need to ask Instagram", async () => {
      alreadySent({ talkedWith: true });
      await send("是");

      expect(mockGetUserFollowStatus).not.toHaveBeenCalled();
      expect(sent()).toEqual([DOCS_MESSAGE]);
    });

    it("gets the campaign's own message, with its follow check, when they do not follow", async () => {
      mockGetUserFollowStatus.mockResolvedValue(false);
      await send("是");

      expect(sent()).toEqual([]);
      expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({
        payload: "followcheck:auto_1",
        strictFollow: true,
      });
    });
  });
});

// The owner's rule of 2026-12-13: "the link will not open" gets the Google
// Docs copy of their page at once, with no question about where they are,
// when the page has one. Being asked first kept people waiting.
describe("runTriage — a link that will not open gets the Google Docs copy at once (2026-12-13)", () => {
  const DOCS = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
  const DOCS_MESSAGE = `這是 Google 文件版 香港也打得開～\n${DOCS}`;
  const REVEAL_LOG = { ...PRIOR_LOG, commentId: "reveal:user_1" };
  const OPENING_LOG = { ...PRIOR_LOG, commentId: "comment_9" };
  const cannotOpen = () =>
    mockAnswerFromPages.mockResolvedValue({ category: "missing_link", answer: null, reason: "對方說連結打不開" });

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([REVEAL_LOG, OPENING_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K13", title: "Google 免費 AI 工具", content: "…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockImplementation(
      async ({ where }: { where: { key?: string } }) =>
        where.key === "K13::docs" ? { url: DOCS } : null
    );
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.wasAskedRegion.mockResolvedValue(false);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
  });

  it("sends the copy, and asks nothing about where they are", async () => {
    cannotOpen();
    const outcome = await send("連結打不開");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(logged()).toMatchObject({
      pageKey: "K13",
      reason: "對方說連結打不開，那一頁有 Google 文件版：直接傳文件版，不先問是不是在香港",
    });
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  describe("when Instagram refuses a link written out in words (2026-12-28)", () => {
    const refusal = () =>
      Object.assign(new Error("We limit how often you can post [code=368]"), {
        name: "RateLimitError",
      });
    const CARD = ["這是 Google 文件版 香港也打得開～", [{ title: "Google 文件版", url: DOCS }]];
    const cards = () => mockSendCard.mock.calls.map((call) => [call[3], call[4]]);

    beforeEach(() => {
      mockSendCard.mockResolvedValue({ recipient_id: "user_1", message_id: "c" });
      mockState.isTextLinkLimited.mockResolvedValue(false);
      mockState.markTextLinkLimited.mockResolvedValue(true);
      mockSendOwnerAlert.mockResolvedValue(true);
    });

    it("sends the copy on a card, logs it as written, and tells the owner", async () => {
      cannotOpen();
      mockSendDirectMessage.mockRejectedValueOnce(refusal());
      const outcome = await send("連結打不開");

      expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
      expect(cards()).toEqual([CARD]);
      expect(mockSendCard.mock.calls[0].slice(0, 3)).toEqual(["plain:enc", "ig_1", "user_1"]);
      expect(mockState.markTextLinkLimited).toHaveBeenCalledWith("ig_1");
      expect(mockSendOwnerAlert).toHaveBeenCalledTimes(1);
    });

    it("does not tell the owner twice about one refusal", async () => {
      cannotOpen();
      mockState.markTextLinkLimited.mockResolvedValue(false);
      mockSendDirectMessage.mockRejectedValueOnce(refusal());
      await send("連結打不開");

      expect(cards()).toEqual([CARD]);
      expect(mockSendOwnerAlert).not.toHaveBeenCalled();
    });

    it("goes straight to the card while the refusal is remembered", async () => {
      cannotOpen();
      mockState.isTextLinkLimited.mockResolvedValue(true);
      const outcome = await send("連結打不開");

      expect(outcome?.action).toBe("REPLIED");
      expect(sent()).toEqual([]);
      expect(cards()).toEqual([CARD]);
      expect(mockState.markTextLinkLimited).not.toHaveBeenCalled();
    });

    it("sends the words as always when the refusal cannot be looked up", async () => {
      cannotOpen();
      mockState.isTextLinkLimited.mockRejectedValue(new Error("redis down"));
      await send("連結打不開");

      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(cards()).toEqual([]);
    });

    it("is a failed send when the card is refused as well", async () => {
      cannotOpen();
      mockSendDirectMessage.mockRejectedValueOnce(refusal());
      mockSendCard.mockRejectedValueOnce(new Error("card refused"));
      const outcome = await send("連結打不開");

      expect(outcome?.action).toBe("FAILED");
      expect(logged()).toMatchObject({ reason: "card refused" });
    });

    it("does not turn any other failure into a card", async () => {
      cannotOpen();
      mockSendDirectMessage.mockRejectedValueOnce(new Error("fetch failed"));
      const outcome = await send("連結打不開");

      expect(outcome?.action).toBe("FAILED");
      expect(cards()).toEqual([]);
      expect(mockState.markTextLinkLimited).not.toHaveBeenCalled();
    });
  });

  it("tells the owner it was sent with no question first", async () => {
    cannotOpen();
    await send("連結打不開");

    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方說連結打不開，已經直接把 Google 文件版傳給他了（沒先問是不是在香港）",
      handled: { kind: "did", text: "已把那一頁的 Google 文件版連結傳給他" },
    });
  });

  it.each(["開不到鏈接", "链接点不进去", "頁面無法開啟", "the link won't open", "can't open it"])(
    "does so for %s",
    async (message) => {
      cannotOpen();
      await send(message);
      expect(sent()).toEqual([DOCS_MESSAGE]);
    }
  );

  it("does so when it is the reply writer that sees the link goes to Claude with nothing on it", async () => {
    mockWriteReply.mockResolvedValue(wrote({ resend: true, wontOpen: true, why: "點了只跑到 Claude" }));
    await send("It goes to Claude, no info");

    expect(sent()).toEqual([DOCS_MESSAGE]);
  });

  it("still sends the link again as text when it never came", async () => {
    const outcome = await send("沒收到連結");

    expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED" });
    expect(sent()).toEqual([]);
    expect(mockQueueAdd.mock.calls[0][1]).toMatchObject({ payload: "followcheck:auto_1" });
  });

  it("sends Macau the copy too (12-18)", async () => {
    cannotOpen();
    const outcome = await send("我人在澳門，連結打不開");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
  });

  // The copy is no way around the follow check.
  it("sends no copy to someone the link never surely reached, who does not follow", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([OPENING_LOG]);
    mockGetUserFollowStatus.mockResolvedValue(false);
    cannotOpen();
    await send("連結打不開");

    expect(sent()).not.toContain(DOCS_MESSAGE);
  });

  it("is only logged, not sent, in a dry run", async () => {
    setMode("dry_run");
    cannotOpen();
    const outcome = await send("連結打不開");

    expect(outcome).toMatchObject({ action: "DRY_RUN", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([]);
  });
});

describe("runTriage — Claude will not open in Hong Kong, or the link cannot be seen, gets the Google Docs copy first (2026-12-15)", () => {
  const DOCS = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
  const DOCS_MESSAGE = `這是 Google 文件版 香港也打得開～\n${DOCS}`;
  const REVEAL_LOG = { ...PRIOR_LOG, commentId: "reveal:user_1" };
  const OPENING_LOG = { ...PRIOR_LOG, commentId: "comment_9" };

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([REVEAL_LOG, OPENING_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      { key: "K13", title: "Google 免費 AI 工具", content: "…", url: "https://example.com/page", keywords: [] },
    ]);
    mockPrisma.triagePage.findFirst.mockImplementation(
      async ({ where }: { where: { key?: string } }) =>
        where.key === "K13::docs" ? { url: DOCS } : null
    );
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.wasAskedRegion.mockResolvedValue(false);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    // What the model did with these on 12-14 and 12-15: asked back, or left
    // them to the owner. None of that may decide the outcome now.
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "問香港能不能用 Claude" }));
  });

  it.each([
    "在香港開不到 Claude",
    "香港不支援",
    "Unavailable",
    "App unavailable",
    "unsupported country",
    "Claude 香港睇唔到",
    "香港好像看不了 Claude",
    "not able to be opened in HK",
  ])("sends the copy at once for %s", async (message) => {
    const outcome = await send(message);

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockWriteReply).not.toHaveBeenCalled();
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
  });

  it("tells the owner the copy went", async () => {
    await send("在香港開不到 Claude");

    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    expect(mockNotifyOwner.mock.calls[0][0]).toMatchObject({
      reason: "對方人在香港、連結打不開，已經把 Google 文件版傳給他了",
      handled: { kind: "did", text: "已把那一頁的 Google 文件版連結傳給他" },
    });
  });

  it.each(["連結看不到", "睇唔到"])(
    "sends the copy, not the same link again, when the reply writer reads %s as a link to send again",
    async (message) => {
      mockWriteReply.mockResolvedValue(wrote({ resend: true, wontOpen: false, why: "連結看不到" }));
      const outcome = await send(message);

      expect(outcome).toMatchObject({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
      expect(sent()).toEqual([DOCS_MESSAGE]);
      expect(mockQueueAdd).not.toHaveBeenCalled();
    }
  );

  it("sends the copy for a link that 'doesnt work'", async () => {
    mockWriteReply.mockResolvedValue(wrote({ resend: true, wontOpen: false, why: "連結不能用" }));
    await send("the link doesnt work");

    expect(sent()).toEqual([DOCS_MESSAGE]);
  });

  it("still sends the link again when a page with no copy cannot be seen", async () => {
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    mockWriteReply.mockResolvedValue(wrote({ resend: true, wontOpen: false, why: "連結看不到" }));
    await send("連結看不到");

    expect(sent()).not.toContain(DOCS_MESSAGE);
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("leaves a question whether Claude works in Hong Kong to the owner", async () => {
    const outcome = await send("香港可以用 Claude 嗎？");

    expect(outcome).toMatchObject({ action: "ESCALATED" });
    expect(sent()).toEqual([]);
  });

  it("sends Macau the copy too (12-18)", async () => {
    const outcome = await send("澳門 unavailable");

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
  });

  it("sends no copy to someone the link never surely reached, who does not follow", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([OPENING_LOG]);
    mockGetUserFollowStatus.mockResolvedValue(false);
    await send("Unavailable");

    expect(sent()).not.toContain(DOCS_MESSAGE);
  });
});

describe("runTriage — a link that will not open, however it is said, gets the Google Docs copy at once (2026-12-18)", () => {
  const DOCS = "https://docs.google.com/document/d/1AbC_dEf-123/edit";
  const DOCS_MESSAGE = `這是 Google 文件版 香港也打得開～\n${DOCS}`;
  const TIP =
    "IG 裡面的瀏覽器有時候會打不開 你按右上角的「⋯」改用 Safari 或 Chrome 打開 或按下載存到手機就看得到了";
  const REVEAL_LOG = { ...PRIOR_LOG, commentId: "reveal:user_1" };
  const OPENING_LOG = { ...PRIOR_LOG, commentId: "comment_9" };

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([REVEAL_LOG, OPENING_LOG]);
    mockPrisma.triagePage.findMany.mockResolvedValue([
      {
        key: "K13",
        title: "Google 免費 AI 工具",
        content: "…",
        url: "https://example.com/page",
        keywords: [],
      },
    ]);
    mockPrisma.triagePage.findFirst.mockImplementation(
      async ({ where }: { where: { key?: string } }) =>
        where.key === "K13::docs" ? { url: DOCS } : null
    );
    mockPrisma.automation.findFirst.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    mockDropPendingDrafts.mockResolvedValue(0);
    mockState.ownerRepliedRecently.mockResolvedValue(false);
    mockState.handedOffRecently.mockResolvedValue(false);
    mockState.wasAskedHuman.mockResolvedValue(false);
    mockState.wasAskedRegion.mockResolvedValue(false);
    mockState.clearAskedHuman.mockResolvedValue(undefined);
    mockState.getOffered.mockResolvedValue(null);
    mockState.markBotActivity.mockResolvedValue(undefined);
    mockState.claimResend.mockResolvedValue(true);
    mockNotifyOwner.mockResolvedValue(true);
    mockIsAiConfigured.mockReturnValue(true);
    mockSendDirectMessage.mockResolvedValue({ recipient_id: "user_1", message_id: "m" });
    // What the models did with these that week: asked back, or left them to
    // the owner as a question about Claude. None of it may decide now.
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "問能不能用 Claude" }));
  });

  // Ways it was said in the week to 12-18, reworded.
  it.each([
    "Claude 沒辦法用欸",
    "好像是地區不能用",
    "我在澳門開不到",
    "點開去了 Claude 首頁",
    "入不到 Claude",
    "HK 用不到",
    "香港的看不了",
    "我開唔到",
    "App unavailable in the region",
    "我剛剛點了你傳的那個 可是香港好像用不到 Claude 欸 怎麼辦",
  ])("sends the copy at once, with no model and no question, for %s", async (message) => {
    const outcome = await send(message);

    expect(outcome).toEqual({ category: "missing_link", action: "REPLIED", replyText: DOCS_MESSAGE });
    expect(sent()).toEqual([DOCS_MESSAGE]);
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
    expect(mockWriteReply).not.toHaveBeenCalled();
    expect(mockState.markAskedRegion).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  // Words and a picture come as two messages, read together as one turn.
  it("sends it when a picture came with the words", async () => {
    const outcome = await runTriage({ ...INPUT, messageText: "［圖片］\n打不開" });

    expect(outcome).toMatchObject({ action: "REPLIED", replyText: DOCS_MESSAGE });
  });

  it("does not send the same copy twice: the second time, how to open it", async () => {
    alreadySent({ copySent: true });
    const outcome = await send("還是打不開");

    expect(outcome).toMatchObject({ category: "docs_tip", action: "REPLIED", replyText: TIP });
    expect(sent()).toEqual([TIP]);
  });

  it("leaves it to the owner once the copy and how to open it have both gone", async () => {
    alreadySent({ copySent: true, lines: ["docs_tip"] });
    const outcome = await send("還是打不開");

    expect(outcome).toMatchObject({ category: "missing_link", action: "ESCALATED" });
    expect(logged().reason).toBe("文件版和改用瀏覽器打開的方法都傳過了，對方還是說打不開");
    expect(sent()).toEqual([]);
  });

  it("answers a question asked after the copy went, instead of sending it again", async () => {
    alreadySent({ copySent: true });
    mockWriteReply.mockResolvedValue(wrote({ reply: "可以 其他 AI 也能用", why: "問其他 AI" }));
    await send("如果香港用不了 Claude，用其他 AI 可以嗎？");

    expect(sent()).not.toContain(DOCS_MESSAGE);
    expect(sent()).not.toContain(TIP);
    expect(mockWriteReply).toHaveBeenCalledTimes(1);
  });

  it.each(["這個外掛打不開", "香港可以用 Claude 嗎？", "檔案下載不了"])(
    "sends no copy for %s: that is not the link",
    async (message) => {
      await send(message);
      expect(sent()).not.toContain(DOCS_MESSAGE);
    }
  );

  it("is no way around the follow check", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([OPENING_LOG]);
    mockGetUserFollowStatus.mockResolvedValue(false);
    await send("打不開");

    expect(sent()).not.toContain(DOCS_MESSAGE);
  });

  it("tells the reply writer which link went to them last, and that its copy has not", async () => {
    mockPrisma.triagePage.findMany.mockResolvedValue([
      {
        key: "K13",
        title: "Google 免費 AI 工具",
        content: "…",
        url: "https://claude.ai/public/artifacts/abc",
        keywords: [],
      },
    ]);
    mockPrisma.dmLog.findMany.mockResolvedValue([
      {
        ...REVEAL_LOG,
        automation: {
          ...PRIOR_LOG.automation,
          trackedLinks: [{ destinationUrl: "https://claude.ai/public/artifacts/abc" }],
        },
      },
    ]);
    await send("這個要怎麼開始用");

    expect(mockWriteReply.mock.calls[0][0].link).toBe(
      "《Google 免費 AI 工具》：放在 claude.ai，香港、澳門打不開。這一頁有 Google 文件版，還沒傳給他。"
    );
  });
});

describe("runTriage — the page someone asks about may be further back than the last three (2026-12-28)", () => {
  const log = (n: number) => ({
    ...PRIOR_LOG,
    automation: {
      ...PRIOR_LOG.automation,
      id: `auto_${n}`,
      keywords: [],
      trackedLinks: [{ destinationUrl: `https://example.com/p${n}` }],
    },
  });
  const page = (n: number) => ({
    key: `P${n}`,
    title: `第 ${n} 頁`,
    content: "…",
    url: `https://example.com/p${n}`,
    keywords: [],
  });
  const LOGS = [1, 2, 3, 4, 5].map(log);
  const pagesRead = () => mockAnswerFromPages.mock.calls[0][1].map((p: { title: string }) => p.title);

  beforeEach(() => {
    vi.clearAllMocks();
    setMode("full");
    alreadySent();
    mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
    mockPrisma.triageLog.update.mockResolvedValue({});
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triagePage.findFirst.mockResolvedValue(null);
    // Handed back out of order: what is read first is decided by the campaign.
    mockPrisma.triagePage.findMany.mockResolvedValue([5, 3, 1, 4, 2].map(page));
    mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "x" });
    mockWriteReply.mockResolvedValue(null);
  });

  it("reads the four newest pages of someone sent more than three campaigns", async () => {
    mockPrisma.dmLog.findMany.mockImplementation(async ({ take }: { take: number }) =>
      take === 3 ? LOGS.slice(0, 3) : LOGS
    );

    await send("這四個外掛要付費嗎");

    expect(pagesRead()).toEqual(["第 1 頁", "第 2 頁", "第 3 頁", "第 4 頁"]);
    const further = mockPrisma.dmLog.findMany.mock.calls.find(([args]) => args.take !== 3)?.[0];
    expect(further.where).toMatchObject({ commenterId: "user_1", status: "SENT" });
    expect(further.orderBy).toEqual({ dmSentAt: "desc" });
  });

  it("looks no further for someone sent a campaign or two", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue(LOGS.slice(0, 2));
    mockPrisma.triagePage.findMany.mockResolvedValue([2, 1].map(page));

    await send("這個要付費嗎");

    expect(pagesRead()).toEqual(["第 1 頁", "第 2 頁"]);
    expect(mockPrisma.dmLog.findMany.mock.calls.every(([args]) => args.take === 3)).toBe(true);
  });

  it("keeps to the two newest when there is nothing further back", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue(LOGS.slice(0, 3));

    await send("這個要付費嗎");

    expect(pagesRead()).toEqual(["第 1 頁", "第 2 頁"]);
  });

  it("handles the message all the same when it cannot look further back", async () => {
    mockPrisma.dmLog.findMany.mockImplementation(async ({ take }: { take: number }) => {
      if (take !== 3) throw new Error("db down");
      return LOGS.slice(0, 3);
    });

    await send("這個要付費嗎");

    expect(pagesRead()).toEqual(["第 1 頁", "第 2 頁"]);
  });
});
