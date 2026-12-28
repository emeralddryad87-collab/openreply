import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  mockPrisma,
  mockSendPrivateReply,
  mockSendPrivateReplyWithLinkButton,
  mockSendPrivateReplyWithButton,
  mockGetUserFollowStatus,
  mockSendDirectMessageWithButton,
  mockSendDirectMessage,
  mockSendDirectMessageWithLinkButton,
  mockDecryptToken,
  mockMatchKeywords,
  mockReserveDMSlot,
  mockQueueAdd,
  mockReserveWorkspaceDMSend,
  mockReleaseWorkspaceDMReservation,
} = vi.hoisted(() => ({
  mockPrisma: {
    automation: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    dmLog: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    instagramAccount: {
      findUnique: vi.fn(),
    },
    operationalEvent: {
      create: vi.fn(),
    },
  },
  mockSendPrivateReply: vi.fn(),
  mockSendPrivateReplyWithLinkButton: vi.fn(),
  mockSendPrivateReplyWithButton: vi.fn(),
  mockGetUserFollowStatus: vi.fn(),
  mockSendDirectMessageWithButton: vi.fn(),
  mockSendDirectMessage: vi.fn(),
  mockSendDirectMessageWithLinkButton: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockMatchKeywords: vi.fn(),
  mockReserveDMSlot: vi.fn(),
  mockQueueAdd: vi.fn(),
  mockReserveWorkspaceDMSend: vi.fn(),
  mockReleaseWorkspaceDMReservation: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/meta/client", () => ({
  sendPrivateReply: mockSendPrivateReply,
  sendPrivateReplyWithLinkButton: mockSendPrivateReplyWithLinkButton,
  sendPrivateReplyWithButton: mockSendPrivateReplyWithButton,
  getUserFollowStatus: mockGetUserFollowStatus,
  sendDirectMessageWithButton: mockSendDirectMessageWithButton,
  sendDirectMessage: mockSendDirectMessage,
  sendDirectMessageWithLinkButton: mockSendDirectMessageWithLinkButton,
  sendCommentReply: mockSendCommentReply,
  MetaApiError: class MetaApiError extends Error {
    code: number;
    constructor(
      code: number,
      _subcode: number | undefined,
      _fbTraceId: string | undefined,
      message: string
    ) {
      super(message);
      this.code = code;
      this.name = "MetaApiError";
    }
  },
  TokenExpiredError: class TokenExpiredError extends Error {
    name = "TokenExpiredError";
  },
  RateLimitError: class RateLimitError extends Error {
    name = "RateLimitError";
  },
}));

vi.mock("@/lib/meta/oauth", () => ({
  decryptToken: mockDecryptToken,
}));

vi.mock("@/lib/utils/keyword-matcher", () => ({
  matchKeywords: mockMatchKeywords,
}));

vi.mock("@/lib/utils/rate-limiter", () => ({
  reserveDMSlot: mockReserveDMSlot,
}));

vi.mock("@/lib/billing/usage", () => ({
  reserveWorkspaceDMSend: mockReserveWorkspaceDMSend,
  releaseWorkspaceDMReservation: mockReleaseWorkspaceDMReservation,
}));

vi.mock("@/lib/ops/worker-health", () => ({
  recordWorkerAlert: vi.fn(),
}));

vi.mock("@/lib/queue/client", () => ({
  getDMQueue: () => ({
    add: mockQueueAdd,
  }),
  getRedisConnection: vi.fn(),
  POSTBACK_JOB_NAME: "process-postback",
  FOLLOWUP_JOB_NAME: "process-followup",
  MESSAGE_JOB_NAME: "process-message",
  TRIAGE_JOB_NAME: "process-triage",
  RESCUE_JOB_NAME: "process-rescue-reply",
}));

vi.mock("bullmq", () => {
  function MockWorker(_name: string, processor: unknown) {
    (global as Record<string, unknown>).__dmWorkerProcessor = processor;
    return {
      on: vi.fn(),
      close: vi.fn(),
    };
  }
  return {
    Worker: MockWorker,
  };
});

const {
  mockRunTriage,
  mockClaimTriage,
  mockResumeTriage,
  mockAnswerHeldBack,
  mockMarkBotActivity,
  mockMarkOffered,
  mockReleaseResend,
  mockMarkTextPrompt,
  mockGetTextPrompt,
  mockClearTextPrompt,
  mockAddWaiting,
  mockListWaiting,
  mockDropWaiting,
  mockGetRedirect,
  mockMarkRedirect,
  mockIsTextLinkLimited,
  mockMarkTextLinkLimited,
  mockSendCommentReply,
  mockSendOwnerAlert,
  mockClaimRescue,
  mockStopRescue,
  mockIsRescueStopped,
  mockCountRescueSkip,
  mockFindKeywordCampaign,
  mockAskToComment,
} = vi.hoisted(() => ({
  mockRunTriage: vi.fn(),
  mockClaimTriage: vi.fn(async () => null as { logId: string } | null),
  mockResumeTriage: vi.fn(),
  mockAnswerHeldBack: vi.fn(),
  mockMarkBotActivity: vi.fn(),
  mockMarkOffered: vi.fn(),
  mockReleaseResend: vi.fn(),
  mockMarkTextPrompt: vi.fn(),
  mockGetTextPrompt: vi.fn(),
  mockClearTextPrompt: vi.fn(),
  mockAddWaiting: vi.fn(),
  mockListWaiting: vi.fn(),
  mockDropWaiting: vi.fn(),
  mockGetRedirect: vi.fn(),
  mockMarkRedirect: vi.fn(),
  mockIsTextLinkLimited: vi.fn(),
  mockMarkTextLinkLimited: vi.fn(),
  mockSendCommentReply: vi.fn(),
  mockSendOwnerAlert: vi.fn(),
  mockClaimRescue: vi.fn(),
  mockStopRescue: vi.fn(),
  mockIsRescueStopped: vi.fn(),
  mockCountRescueSkip: vi.fn(),
  mockFindKeywordCampaign: vi.fn(
    async () =>
      null as {
        automationId: string;
        keyword: string;
        accountId: string;
        mode: "canned" | "full";
      } | null
  ),
  mockAskToComment: vi.fn(async () => true),
}));

vi.mock("@/lib/triage", () => ({
  runTriage: mockRunTriage,
  claimTriage: mockClaimTriage,
  resumeTriage: mockResumeTriage,
  answerHeldBack: mockAnswerHeldBack,
}));
vi.mock("@/lib/triage/keyword-dm", () => ({
  findKeywordCampaign: mockFindKeywordCampaign,
  askToComment: mockAskToComment,
}));
vi.mock("@/lib/triage/state", () => ({
  markBotActivity: mockMarkBotActivity,
  markOffered: mockMarkOffered,
  releaseResend: mockReleaseResend,
  markTextPrompt: mockMarkTextPrompt,
  getTextPrompt: mockGetTextPrompt,
  clearTextPrompt: mockClearTextPrompt,
  addWaiting: mockAddWaiting,
  listWaiting: mockListWaiting,
  dropWaiting: mockDropWaiting,
  getRedirect: mockGetRedirect,
  markRedirect: mockMarkRedirect,
  isTextLinkLimited: mockIsTextLinkLimited,
  markTextLinkLimited: mockMarkTextLinkLimited,
  claimRescue: mockClaimRescue,
  stopRescue: mockStopRescue,
  isRescueStopped: mockIsRescueStopped,
  countRescueSkip: mockCountRescueSkip,
}));
vi.mock("@/lib/triage/notify", () => ({
  sendOwnerAlert: mockSendOwnerAlert,
}));

import { createDMWorker } from "../lib/queue/dm-worker";

const usagePeriodStart = new Date("2026-05-01T00:00:00.000Z");

const mockAutomation = {
  id: "auto_789",
  workspaceId: "workspace_123",
  instagramAccountId: "ig_account_row_1",
  postId: "media_101",
  keywords: ["LINK", "PRICE"],
  dmMessage: "Hey {username}! Here is the link: https://example.com",
  isActive: true,
  wholeWordMatch: true,
  matchAnyPost: false,
  matchAnyWord: false,
  openingDmEnabled: false,
  openingDmMessage: null,
  openingDmButtonLabel: null,
  linkButtonLabel: null,
  publicReplyEnabled: false,
  publicReplyMessage: null,
  publicReplyMessages: [],
  instagramAccount: {
    id: "ig_account_row_1",
    instagramId: "ig_456",
    accessToken: "encrypted_token_abc",
  },
  workspace: {
    id: "workspace_123",
  },
  trackedLinks: [],
};

const mockJobData = {
  instagramAccountId: "ig_456",
  commentId: "comment_555",
  commentText: "I want the LINK!",
  commenterId: "commenter_999",
  commenterName: "commenter_user",
  mediaId: "media_101",
};

function getProcessor(): (job: {
  name?: string;
  data: typeof mockJobData | Record<string, unknown>;
  id: string;
  attemptsMade: number;
}) => Promise<void> {
  createDMWorker();
  return (global as Record<string, unknown>).__dmWorkerProcessor as (job: {
    name?: string;
    data: typeof mockJobData | Record<string, unknown>;
    id: string;
    attemptsMade: number;
  }) => Promise<void>;
}

function createMockJob(data: Record<string, unknown> = mockJobData) {
  return {
    data,
    id: "job_001",
    attemptsMade: 0,
  };
}

function createMockPostbackJob(
  data: Record<string, unknown> = {
    instagramAccountId: "ig_456",
    userId: "commenter_999",
    payload: "reveal:auto_789",
  }
) {
  return {
    name: "process-postback",
    data,
    id: "postback_job_001",
    attemptsMade: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkTextPrompt.mockResolvedValue(undefined);
  mockGetTextPrompt.mockResolvedValue(null);
  mockClearTextPrompt.mockResolvedValue(undefined);
  mockSendCommentReply.mockReset();
  mockSendCommentReply.mockResolvedValue({ id: "reply_1" });
  mockSendOwnerAlert.mockResolvedValue(true);
  mockClaimRescue.mockReset();
  mockClaimRescue.mockResolvedValue(true);
  mockStopRescue.mockResolvedValue(undefined);
  mockIsRescueStopped.mockReset();
  mockIsRescueStopped.mockResolvedValue(false);
  mockCountRescueSkip.mockReset();
  mockCountRescueSkip.mockResolvedValue(1);
  mockGetTextPrompt.mockReset();
  mockGetTextPrompt.mockResolvedValue(null);
  mockAddWaiting.mockReset();
  mockAddWaiting.mockResolvedValue(undefined);
  mockListWaiting.mockReset();
  mockListWaiting.mockResolvedValue([]);
  mockDropWaiting.mockReset();
  mockDropWaiting.mockResolvedValue(undefined);
  mockGetRedirect.mockReset();
  mockGetRedirect.mockResolvedValue(null);
  mockMarkRedirect.mockReset();
  mockMarkRedirect.mockResolvedValue(undefined);
  mockIsTextLinkLimited.mockReset();
  mockIsTextLinkLimited.mockResolvedValue(false);
  mockMarkTextLinkLimited.mockReset();
  mockMarkTextLinkLimited.mockResolvedValue(true);

  mockPrisma.automation.findMany.mockResolvedValue([mockAutomation]);
  mockPrisma.automation.findFirst.mockResolvedValue(null);
  mockPrisma.dmLog.findUnique.mockResolvedValue(null);
  mockPrisma.dmLog.create.mockResolvedValue({});
  // Two different lookups share findFirst: the cross-campaign private-reply
  // check (keyed on status SENT) and the postback's name lookup. Only the
  // latter should resolve by default, or every comment would look like a
  // duplicate of an already-answered one.
  mockPrisma.dmLog.findFirst.mockImplementation(
    async (args: { where?: { status?: string } } = {}) =>
      args.where?.status === "SENT" ? null : { commenterName: "commenter_user" }
  );
  mockPrisma.dmLog.upsert.mockResolvedValue({});
  mockPrisma.dmLog.update.mockResolvedValue({});
  mockPrisma.instagramAccount.findUnique.mockResolvedValue({
    workspaceId: "workspace_123",
  });
  mockPrisma.operationalEvent.create.mockResolvedValue({});
  mockDecryptToken.mockReturnValue("decrypted_token");
  mockMatchKeywords.mockReturnValue({ matched: true, matchedKeyword: "LINK" });
  mockReserveWorkspaceDMSend.mockResolvedValue({
    allowed: true,
    reserved: true,
    remaining: 100,
    limit: 2000,
    periodStart: usagePeriodStart,
  });
  mockReserveDMSlot.mockResolvedValue({
    allowed: true,
    currentCount: 11,
    remainingDMs: 179,
    shouldRequeue: false,
    requeueDelayMs: 0,
    shouldSkip: false,
    reserved: true,
  });
  mockReleaseWorkspaceDMReservation.mockResolvedValue({ count: 1 });
  mockSendPrivateReply.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_001",
  });
  mockSendPrivateReplyWithLinkButton.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_002",
  });
  mockSendPrivateReplyWithButton.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_003",
  });
  mockSendDirectMessageWithButton.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_004",
  });
  mockSendDirectMessage.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_005",
  });
  mockSendDirectMessageWithLinkButton.mockResolvedValue({
    recipient_id: "commenter_999",
    message_id: "msg_006",
  });
  mockGetUserFollowStatus.mockResolvedValue(true);
});

describe("DM Worker — comments left on an ad", () => {
  it("also matches the organic post the ad was created from", async () => {
    const processor = getProcessor();

    // A boosted post: the comment carries the ad's media id, while the
    // campaign is bound to the post the ad was made from. Without the second
    // id in the query the comment matches nothing and is dropped silently.
    await processor(
      createMockJob({
        ...mockJobData,
        mediaId: "ad_media_999",
        originalMediaId: "media_101",
      })
    );

    expect(mockPrisma.automation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { postId: "ad_media_999" },
            { postId: "media_101" },
            { matchAnyPost: true },
          ],
        }),
      })
    );
    expect(mockSendPrivateReply).toHaveBeenCalled();
  });
});

describe("DM Worker — Full Pipeline", () => {
  it("should send a private reply for a matching comment", async () => {
    const processor = getProcessor();

    await processor(createMockJob());

    expect(mockPrisma.automation.findMany).toHaveBeenCalledWith({
      where: {
        OR: [{ postId: "media_101" }, { matchAnyPost: true }],
        isActive: true,
        instagramAccount: { instagramId: "ig_456" },
      },
      include: {
        instagramAccount: true,
        workspace: true,
        trackedLinks: {
          select: {
            slug: true,
            label: true,
            destinationUrl: true,
          },
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(mockMatchKeywords).toHaveBeenCalledWith(
      "I want the LINK!",
      ["LINK", "PRICE"],
      true
    );
    expect(mockReserveWorkspaceDMSend).toHaveBeenCalledWith("workspace_123");
    expect(mockReserveDMSlot).toHaveBeenCalledWith("ig_456", 0);
    expect(mockDecryptToken).toHaveBeenCalledWith("encrypted_token_abc");
    expect(mockSendPrivateReply).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "Hey commenter_user! Here is the link: https://example.com"
    );
    expect(mockReleaseWorkspaceDMReservation).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith({
      where: {
        automationId_commentId: {
          automationId: "auto_789",
          commentId: "comment_555",
        },
      },
      data: expect.objectContaining({ status: "SENT" }),
    });
  });

  it("should skip when no automations match the media", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    const processor = getProcessor();

    await processor(createMockJob());

    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.upsert).not.toHaveBeenCalled();
  });

  it("should skip when keywords do not match", async () => {
    mockMatchKeywords.mockReturnValue({ matched: false, matchedKeyword: null });
    const processor = getProcessor();

    await processor(createMockJob());

    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
  });

  it("should skip duplicate comments already sent", async () => {
    mockPrisma.dmLog.findUnique.mockResolvedValue({
      id: "existing_log",
      status: "SENT",
    });
    const processor = getProcessor();

    await processor(createMockJob());

    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
  });

  it("should skip when monthly plan limit is reached", async () => {
    mockReserveWorkspaceDMSend.mockResolvedValue({
      allowed: false,
      reserved: false,
      remaining: 0,
      limit: 100,
      periodStart: usagePeriodStart,
    });

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockReserveDMSlot).not.toHaveBeenCalled();
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SKIPPED_PLAN_LIMIT" }),
      })
    );
  });

  it("should requeue and release monthly usage when rate limited", async () => {
    mockReserveDMSlot.mockResolvedValue({
      allowed: false,
      currentCount: 190,
      remainingDMs: 0,
      shouldRequeue: true,
      requeueDelayMs: 1800000,
      shouldSkip: false,
      reserved: false,
    });

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalledWith(
      "workspace_123",
      usagePeriodStart
    );
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "process-comment",
      expect.objectContaining({
        commentId: "comment_555",
        requeueAttempt: 1,
      }),
      expect.objectContaining({
        delay: 1800000,
        jobId: "comment_ig_456_comment_555_retry_1",
      })
    );
  });

  it("should skip with SKIPPED_RATE_LIMIT after max requeue attempts", async () => {
    mockReserveDMSlot.mockResolvedValue({
      allowed: false,
      currentCount: 190,
      remainingDMs: 0,
      shouldRequeue: false,
      requeueDelayMs: 0,
      shouldSkip: true,
      reserved: false,
    });

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalledWith(
      "workspace_123",
      usagePeriodStart
    );
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SKIPPED_RATE_LIMIT" }),
      })
    );
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
  });

  it("should log FAILED, release usage, and re-throw when private reply sending fails", async () => {
    const error = new Error("API Error");
    mockSendPrivateReply.mockRejectedValue(error);

    const processor = getProcessor();

    await expect(processor(createMockJob())).rejects.toThrow("API Error");
    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalledWith(
      "workspace_123",
      usagePeriodStart
    );
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith({
      where: {
        automationId_commentId: {
          automationId: "auto_789",
          commentId: "comment_555",
        },
      },
      data: expect.objectContaining({
        status: "FAILED",
        errorMessage: "API Error",
      }),
    });
  });

  it("should handle missing access token", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        instagramAccount: {
          ...mockAutomation.instagramAccount,
          accessToken: null,
        },
      },
    ]);

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockPrisma.dmLog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "FAILED",
          errorMessage: "No Instagram access token available",
        }),
      })
    );
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
  });

  it("should use 'there' when commenter name is not available", async () => {
    const processor = getProcessor();
    const jobDataWithoutName = {
      instagramAccountId: mockJobData.instagramAccountId,
      commentId: mockJobData.commentId,
      commentText: mockJobData.commentText,
      commenterId: mockJobData.commenterId,
      mediaId: mockJobData.mediaId,
    };

    await processor(createMockJob(jobDataWithoutName as typeof mockJobData));

    expect(mockSendPrivateReply).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "Hey there! Here is the link: https://example.com"
    );
  });

  it("should deliver tracked links as web_url buttons (one or two)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        dmMessage: "Hey {username}! Here is the offer: {link}",
        linkButtonLabel: "Get offer",
        trackedLinks: [
          {
            slug: "abc123",
            label: "Primary campaign link",
            destinationUrl: "https://example.com",
          },
          {
            slug: "def456",
            label: "Book a call",
            destinationUrl: "https://example.com/book",
          },
        ],
      },
    ]);

    const processor = getProcessor();
    await processor(createMockJob());

    // Primary button title comes from linkButtonLabel; the second from its
    // own stored label. Both point at their tracked /r/<slug> URLs.
    expect(mockSendPrivateReplyWithLinkButton).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "Hey commenter_user! Here is the offer:",
      [
        { title: "Get offer", url: "http://localhost:3000/r/abc123" },
        { title: "Book a call", url: "http://localhost:3000/r/def456" },
      ]
    );
  });

  it("should send a follow-gate prompt when a non-follower comments", async () => {
    mockGetUserFollowStatus.mockResolvedValue(false); // not following yet
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        requireFollow: true,
        followPromptMessage: "Follow me first {username}, then tap 👇",
        followPromptButtonLabel: "I'm following ✅",
        trackedLinks: [
          {
            slug: "abc123",
            label: "Primary campaign link",
            destinationUrl: "https://example.com",
          },
        ],
      },
    ]);

    const processor = getProcessor();
    await processor(createMockJob());

    // The follow prompt goes out as words: Instagram refuses a button to
    // someone who does not follow. The link is NOT delivered yet.
    expect(mockSendPrivateReply).toHaveBeenCalledTimes(1);
    expect(mockSendPrivateReply).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      expect.stringContaining("Follow me first commenter_user, then tap 👇")
    );
    expect(mockSendPrivateReply.mock.calls[0][3]).toContain("打「已追蹤」給我");
    expect(mockSendPrivateReplyWithButton).not.toHaveBeenCalled();
    expect(mockSendPrivateReplyWithLinkButton).not.toHaveBeenCalled();
    expect(mockMarkTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
  });

  it("should skip the prompt and send the link when the commenter already follows", async () => {
    mockGetUserFollowStatus.mockResolvedValue(true); // already following
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        requireFollow: true,
        followPromptMessage: "Follow me first, then tap 👇",
        followPromptButtonLabel: "I'm following ✅",
        dmMessage: "Hey {username}! Here is the offer: {link}",
        linkButtonLabel: "Get offer",
        trackedLinks: [
          {
            slug: "abc123",
            label: "Primary campaign link",
            destinationUrl: "https://example.com",
          },
        ],
      },
    ]);

    const processor = getProcessor();
    await processor(createMockJob());

    // Confirmed follower: no prompt, link delivered right away.
    expect(mockSendPrivateReplyWithButton).not.toHaveBeenCalled();
    expect(mockSendPrivateReplyWithLinkButton).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "Hey commenter_user! Here is the offer:",
      [{ title: "Get offer", url: "http://localhost:3000/r/abc123" }]
    );
  });

  it("should send the opening DM first (routing to the follow check) when both opening DM and follow-gate are on", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        openingDmEnabled: true,
        openingDmMessage: "Hey {username}, welcome!",
        openingDmButtonLabel: "Get the link",
        requireFollow: true,
        followPromptButtonLabel: "I'm following ✅",
        trackedLinks: [
          {
            slug: "abc123",
            label: "Primary campaign link",
            destinationUrl: "https://example.com",
          },
        ],
      },
    ]);

    const processor = getProcessor();
    await processor(createMockJob());

    // Opening DM goes out first; its button routes into the follow check.
    expect(mockSendPrivateReplyWithButton).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "Hey commenter_user, welcome!",
      "Get the link",
      "followcheck:auto_789"
    );
    // Follow status is verified on the tap, not at comment time.
    expect(mockGetUserFollowStatus).not.toHaveBeenCalled();
    expect(mockSendPrivateReplyWithLinkButton).not.toHaveBeenCalled();
  });

  it("should deliver the next DM from a read fallback when no button tap has sent it yet", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      trackedLinks: [],
    });

    const processor = getProcessor();
    await processor(
      createMockPostbackJob({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "reveal:auto_789",
        fallback: true,
      })
    );

    expect(mockPrisma.dmLog.findUnique).toHaveBeenCalledWith({
      where: {
        automationId_commentId: {
          automationId: "auto_789",
          commentId: "reveal:commenter_999",
        },
      },
    });
    expect(mockSendDirectMessage).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "commenter_999",
      "Hey commenter_user! Here is the link: https://example.com"
    );
  });

  it("should not deliver a read fallback when the button tap already sent the reveal", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      trackedLinks: [],
    });
    mockPrisma.dmLog.findUnique.mockResolvedValue({
      id: "existing_reveal",
      status: "SENT",
    });

    const processor = getProcessor();
    await processor(
      createMockPostbackJob({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "reveal:auto_789",
        fallback: true,
      })
    );

    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
  });

  it("should not let a read fallback bypass the follow gate", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      requireFollow: true,
      trackedLinks: [],
    });
    mockGetUserFollowStatus.mockResolvedValue(false); // still not following

    const processor = getProcessor();
    await processor(
      createMockPostbackJob({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "reveal:auto_789",
        fallback: true,
      })
    );

    // Non-follower on a read fallback: no link, and no re-prompt spam either.
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
  });

  it("should deliver a follow-gated read fallback once the user follows", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      requireFollow: true,
      trackedLinks: [],
    });
    mockGetUserFollowStatus.mockResolvedValue(true);

    const processor = getProcessor();
    await processor(
      createMockPostbackJob({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "reveal:auto_789",
        fallback: true,
      })
    );

    expect(mockSendDirectMessage).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "commenter_999",
      "Hey commenter_user! Here is the link: https://example.com"
    );
  });

  it("should not log a failure when a read fallback hits a closed messaging window", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      trackedLinks: [],
    });
    mockSendDirectMessage.mockRejectedValue(
      new Error("This message is sent outside of allowed window.")
    );

    const processor = getProcessor();
    // The window cannot reopen on its own, so this must not throw (no retries)
    // and must not leave a FAILED row the user can do nothing about.
    await expect(
      processor(
        createMockPostbackJob({
          instagramAccountId: "ig_456",
          userId: "commenter_999",
          payload: "reveal:auto_789",
          fallback: true,
        })
      )
    ).resolves.toBeUndefined();

    expect(mockPrisma.dmLog.upsert).not.toHaveBeenCalled();
    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalled();
  });

  it("should still log a failure for a real button tap that fails", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({
      ...mockAutomation,
      trackedLinks: [],
    });
    mockSendDirectMessage.mockRejectedValue(new Error("boom"));

    const processor = getProcessor();
    await expect(
      processor(
        createMockPostbackJob({
          instagramAccountId: "ig_456",
          userId: "commenter_999",
          payload: "reveal:auto_789",
        })
      )
    ).rejects.toThrow("boom");

    expect(mockPrisma.dmLog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: "FAILED" }),
      })
    );
  });
});

describe("DM Worker — one private reply per comment", () => {
  it("should skip a campaign when another already used the comment's private reply", async () => {
    mockPrisma.dmLog.findFirst.mockImplementation(
      async (args: { where?: { status?: string } } = {}) =>
        args.where?.status === "SENT"
          ? { automation: { name: "openreply 1" } }
          : { commenterName: "commenter_user" }
    );

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SKIPPED_DEDUP",
          errorMessage: expect.stringContaining("openreply 1"),
        }),
      })
    );
  });

  it("should not fall back to a plain-text private reply when the window is the problem", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        trackedLinks: [
          { slug: "abc123", label: null, destinationUrl: "https://example.com" },
        ],
      },
    ]);
    mockSendPrivateReplyWithLinkButton.mockRejectedValue(
      new Error("The comment is invalid for a private reply")
    );

    const processor = getProcessor();
    await expect(processor(createMockJob())).rejects.toThrow(
      "The comment is invalid for a private reply"
    );

    // A text retry on the same comment would fail identically and overwrite the
    // real reason, so it must not be attempted.
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "FAILED",
          errorMessage: "The comment is invalid for a private reply",
        }),
      })
    );
  });

  it("should still fall back to plain text when the button template itself is rejected", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...mockAutomation,
        trackedLinks: [
          { slug: "abc123", label: null, destinationUrl: "https://example.com" },
        ],
      },
    ]);
    mockSendPrivateReplyWithLinkButton.mockRejectedValue(
      new Error("Unsupported message template")
    );

    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockSendPrivateReply).toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT" }),
      })
    );
  });
});

describe("DM Worker — DM keyword trigger", () => {
  const dmTriggerAutomation = {
    ...mockAutomation,
    dmTriggerEnabled: true,
    requireFollow: false,
    followPromptMessage: null,
    followPromptButtonLabel: null,
  };

  function createMockMessageJob(data: Record<string, unknown> = {}) {
    return {
      name: "process-message",
      data: {
        instagramAccountId: "ig_456",
        messageId: "mid_abc",
        messageText: "can I get the LINK?",
        senderId: "commenter_999",
        ...data,
      },
      id: "message_job_001",
      attemptsMade: 0,
    };
  }

  beforeEach(() => {
    vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", "0");
    mockPrisma.automation.findMany.mockResolvedValue([dmTriggerAutomation]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("should reply to a DM whose text matches the campaign keywords", async () => {
    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockPrisma.automation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          dmTriggerEnabled: true,
        }),
      })
    );
    expect(mockSendDirectMessage).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "commenter_999",
      "Hey commenter_user! Here is the link: https://example.com"
    );
    // Never a private reply — there is no comment to reply to.
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
  });

  it("should not reply when the DM text matches no keyword", async () => {
    mockMatchKeywords.mockReturnValue({ matched: false, matchedKeyword: null });

    const processor = getProcessor();
    await processor(createMockMessageJob({ messageText: "hello there" }));

    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
  });

  it("should hand a DM no campaign claimed to triage", async () => {
    mockMatchKeywords.mockReturnValue({ matched: false, matchedKeyword: null });

    const processor = getProcessor();
    await processor(createMockMessageJob({ messageText: "沒有問題" }));

    expect(mockRunTriage).toHaveBeenCalledWith({
      instagramAccountId: "ig_456",
      messageId: "mid_abc",
      messageText: "沒有問題",
      senderId: "commenter_999",
    });
  });

  it("should hand a DM to triage when no campaign has the DM trigger on", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockRunTriage).toHaveBeenCalledTimes(1);
  });

  it("should not send a DM a campaign claimed to triage", async () => {
    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).toHaveBeenCalled();
    expect(mockRunTriage).not.toHaveBeenCalled();
  });

  it("should mark the conversation bot-active just before a keyword reply goes out", async () => {
    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockMarkBotActivity).toHaveBeenCalledTimes(1);
    expect(mockMarkBotActivity).toHaveBeenCalledWith("ig_456", "commenter_999");
    expect(mockMarkBotActivity.mock.invocationCallOrder[0]).toBeLessThan(
      mockSendDirectMessage.mock.invocationCallOrder[0]
    );
  });

  it("should not mark a DM it only hands to triage, so the owner's answer is seen as theirs", async () => {
    mockMatchKeywords.mockReturnValue({ matched: false, matchedKeyword: null });

    const processor = getProcessor();
    await processor(createMockMessageJob({ messageText: "想找你合作" }));

    expect(mockRunTriage).toHaveBeenCalledTimes(1);
    expect(mockMarkBotActivity).not.toHaveBeenCalled();
  });

  describe("a campaign keyword sent as a DM", () => {
    // How every real campaign is set up: any comment under the post fires it,
    // it stores no keyword, and its "also reply to DMs" toggle is off.
    const anyCommentCampaign = {
      ...dmTriggerAutomation,
      dmTriggerEnabled: false,
      matchAnyWord: true,
      keywords: [],
    };
    const pdfCampaign = {
      automationId: "auto_789",
      keyword: "PDF",
      accountId: "acc_1",
      mode: "full" as const,
    };

    it("asks for the comment under the reel and sends no link (his rule, 12-04)", async () => {
      mockPrisma.automation.findMany.mockResolvedValue([]);
      mockFindKeywordCampaign.mockResolvedValueOnce(pdfCampaign);

      const processor = getProcessor();
      await processor(createMockMessageJob({ messageText: "PDF" }));

      expect(mockFindKeywordCampaign).toHaveBeenCalledWith({
        instagramAccountId: "ig_456",
        senderId: "commenter_999",
        messageText: "PDF",
      });
      expect(mockAskToComment).toHaveBeenCalledWith({
        instagramAccountId: "ig_456",
        senderId: "commenter_999",
        messageId: "mid_abc",
        messageText: "PDF",
        campaign: pdfCampaign,
      });
      // The campaign itself is not run: no link, no follow request, no button.
      expect(mockSendDirectMessage).not.toHaveBeenCalled();
      expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
      expect(mockGetUserFollowStatus).not.toHaveBeenCalled();
      expect(mockRunTriage).not.toHaveBeenCalled();
    });

    it("hands the message to triage when it could not be answered", async () => {
      mockPrisma.automation.findMany.mockResolvedValue([]);
      mockFindKeywordCampaign.mockResolvedValueOnce(pdfCampaign);
      mockAskToComment.mockResolvedValueOnce(false);

      const processor = getProcessor();
      await processor(createMockMessageJob({ messageText: "PDF" }));

      expect(mockRunTriage).toHaveBeenCalledTimes(1);
    });

    it("hands an ordinary message to triage without asking for a comment", async () => {
      mockPrisma.automation.findMany.mockResolvedValue([]);

      const processor = getProcessor();
      await processor(createMockMessageJob({ messageText: "這個要怎麼裝" }));

      expect(mockAskToComment).not.toHaveBeenCalled();
      expect(mockRunTriage).toHaveBeenCalledTimes(1);
    });

    it("leaves a message that a campaign's own DM toggle answers to that campaign", async () => {
      const processor = getProcessor();
      await processor(createMockMessageJob());

      expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
      // Looked for only when no such campaign took the message.
      expect(mockFindKeywordCampaign).not.toHaveBeenCalled();
      expect(mockAskToComment).not.toHaveBeenCalled();
      expect(mockRunTriage).not.toHaveBeenCalled();
    });

    it("should never let an any-comment campaign answer a DM, even if the query returned it", async () => {
      mockPrisma.automation.findMany.mockResolvedValue([anyCommentCampaign]);

      const processor = getProcessor();
      await processor(createMockMessageJob({ messageText: "這個要怎麼裝" }));

      expect(mockSendDirectMessage).not.toHaveBeenCalled();
      expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
      expect(mockRunTriage).toHaveBeenCalledTimes(1);
    });

    it("should not look for a keyword in a picture", async () => {
      const processor = getProcessor();
      await processor(createMockMessageJob({ messageText: "", attachmentKind: "image" }));
      expect(mockFindKeywordCampaign).not.toHaveBeenCalled();
    });
  });

  it("should send a picture straight to triage and never to a campaign", async () => {
    const processor = getProcessor();
    await processor(createMockMessageJob({ messageText: "", attachmentKind: "image" }));

    expect(mockRunTriage).toHaveBeenCalledWith({
      instagramAccountId: "ig_456",
      messageId: "mid_abc",
      messageText: "",
      senderId: "commenter_999",
      attachmentKind: "image",
    });
    expect(mockPrisma.automation.findMany).not.toHaveBeenCalled();
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockMarkBotActivity).not.toHaveBeenCalled();
  });

  it("should pass a Story reply to triage flagged as one", async () => {
    mockMatchKeywords.mockReturnValue({ matched: false, matchedKeyword: null });

    const processor = getProcessor();
    await processor(createMockMessageJob({ isStoryReply: true }));

    expect(mockRunTriage).toHaveBeenCalledWith(
      expect.objectContaining({ isStoryReply: true })
    );
  });

  it("should mark the conversation bot-active around a comment job", async () => {
    const processor = getProcessor();
    await processor(createMockJob());

    expect(mockMarkBotActivity).toHaveBeenCalledTimes(2);
    expect(mockMarkBotActivity).toHaveBeenCalledWith("ig_456", "commenter_999");
  });

  it("should mark the conversation bot-active around a button-tap job", async () => {
    const processor = getProcessor();
    await processor(createMockPostbackJob());

    expect(mockMarkBotActivity).toHaveBeenCalledWith("ig_456", "commenter_999");
  });

  it("should still send the reply when the bot-active mark cannot be written", async () => {
    mockMarkBotActivity.mockRejectedValue(new Error("redis down"));

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).toHaveBeenCalled();
    mockMarkBotActivity.mockReset();
  });

  it("should still run a comment job when the bot-active mark cannot be written", async () => {
    mockMarkBotActivity.mockRejectedValue(new Error("redis down"));

    const processor = getProcessor();
    await expect(processor(createMockJob())).resolves.toBeUndefined();
    mockMarkBotActivity.mockReset();
  });

  it("should log the reply against the inbound message id for dedup", async () => {
    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockPrisma.dmLog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          automationId_commentId: {
            automationId: "auto_789",
            commentId: "dm:mid_abc",
          },
        },
        create: expect.objectContaining({
          commenterId: "commenter_999",
          commentText: "can I get the LINK?",
          matchedKeyword: "LINK",
          status: "SENT",
        }),
      })
    );
  });

  it("should not re-send when this message was already answered", async () => {
    mockPrisma.dmLog.findUnique.mockResolvedValue({ status: "SENT" });

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockReserveWorkspaceDMSend).not.toHaveBeenCalled();
  });

  it("should send the link as buttons when the campaign has tracked links", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      {
        ...dmTriggerAutomation,
        linkButtonLabel: "Get it",
        trackedLinks: [
          {
            slug: "abc123",
            label: "Get it",
            destinationUrl: "https://example.com/offer",
          },
        ],
      },
    ]);

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalled();
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
  });

  it("should send the follow prompt instead of the link to a non-follower", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      { ...dmTriggerAutomation, requireFollow: true },
    ]);
    mockGetUserFollowStatus.mockResolvedValue(false);

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessage.mock.calls[0][3]).toContain("打「已追蹤」給我");
    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
    expect(mockMarkTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
  });

  // First contact, so the gate is fail-closed like processComment: an
  // unverifiable status must not hand out the link.
  it("should send the follow prompt when follow status cannot be verified", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      { ...dmTriggerAutomation, requireFollow: true },
    ]);
    mockGetUserFollowStatus.mockResolvedValue(null);

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessage.mock.calls[0][3]).toContain("打「已追蹤」給我");
    expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
  });

  it("should skip and log when the workspace is over its monthly limit", async () => {
    mockReserveWorkspaceDMSend.mockResolvedValue({
      allowed: false,
      reserved: false,
      remaining: 0,
      limit: 2000,
      periodStart: usagePeriodStart,
    });

    const processor = getProcessor();
    await processor(createMockMessageJob());

    expect(mockSendDirectMessage).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "SKIPPED_PLAN_LIMIT" }),
      })
    );
  });

  it("should release the usage reservation and rethrow when the send fails", async () => {
    mockSendDirectMessage.mockRejectedValue(new Error("Meta is down"));

    const processor = getProcessor();
    await expect(processor(createMockMessageJob())).rejects.toThrow(
      "Meta is down"
    );

    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalledWith(
      "workspace_123",
      usagePeriodStart
    );
    expect(mockPrisma.dmLog.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "FAILED" }),
      })
    );
  });
});

describe("DM Worker — a typed DM is answered after a wait", () => {
  function typedDm(data: Record<string, unknown> = {}) {
    return {
      name: "process-message",
      data: {
        instagramAccountId: "ig_456",
        messageId: "mid_abc",
        messageText: "免費版也可以嗎",
        senderId: "commenter_999",
        ...data,
      },
      id: "message_job_002",
      attemptsMade: 0,
    };
  }

  beforeEach(() => {
    // No campaign takes the message, so it is triage's.
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockClaimTriage.mockResolvedValue({ logId: "log_42" });
    mockQueueAdd.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("claims the message now and comes back to it five seconds later", async () => {
    const processor = getProcessor();
    await processor(typedDm());

    expect(mockClaimTriage).toHaveBeenCalledWith({
      instagramAccountId: "ig_456",
      messageId: "mid_abc",
      messageText: "免費版也可以嗎",
      senderId: "commenter_999",
    });
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "process-triage",
      { instagramAccountId: "ig_456", logId: "log_42" },
      { delay: 5_000, jobId: "triage_log_42", attempts: 1 }
    );
    // Nothing is decided, and so nothing can be sent, before the wait is over.
    expect(mockRunTriage).not.toHaveBeenCalled();
    expect(mockResumeTriage).not.toHaveBeenCalled();
  });

  it("waits as long as it is told to", async () => {
    vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", "45");
    const processor = getProcessor();
    await processor(typedDm());

    expect(mockQueueAdd.mock.calls[0][2]).toMatchObject({ delay: 45_000 });
  });

  it("falls back to five seconds when the setting is not a sensible number", async () => {
    for (const value of ["soon", "-5", "9999"]) {
      mockQueueAdd.mockClear();
      vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", value);
      const processor = getProcessor();
      await processor(typedDm());
      expect(mockQueueAdd.mock.calls[0][2]).toMatchObject({ delay: 5_000 });
    }
  });

  it("schedules nothing for a message triage does not take", async () => {
    mockClaimTriage.mockResolvedValue(null);
    const processor = getProcessor();
    await processor(typedDm());

    expect(mockQueueAdd).not.toHaveBeenCalled();
    expect(mockResumeTriage).not.toHaveBeenCalled();
  });

  it("answers at once when the wait cannot be scheduled", async () => {
    mockQueueAdd.mockRejectedValue(new Error("redis down"));
    const processor = getProcessor();
    await expect(processor(typedDm())).resolves.toBeUndefined();

    expect(mockResumeTriage).toHaveBeenCalledWith("log_42");
  });

  it("handles the message on the spot when the wait is switched off", async () => {
    vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", "0");
    const processor = getProcessor();
    await processor(typedDm());

    expect(mockRunTriage).toHaveBeenCalledTimes(1);
    expect(mockClaimTriage).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  // A screenshot usually comes with a line of text just before or after it:
  // the two are one question, so the picture waits for its turn too.
  it("makes a picture wait like a typed message, and passes on where it can be fetched", async () => {
    const processor = getProcessor();
    await processor(
      typedDm({
        messageText: "",
        attachmentKind: "image",
        attachmentUrls: ["https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1"],
      })
    );

    expect(mockRunTriage).not.toHaveBeenCalled();
    expect(mockClaimTriage).toHaveBeenCalledTimes(1);
    expect(mockClaimTriage.mock.calls[0]).toEqual([
      expect.objectContaining({
        messageText: "",
        attachmentKind: "image",
        attachmentUrls: ["https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1"],
      }),
    ]);
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
    expect(mockQueueAdd.mock.calls[0][0]).toBe("process-triage");
  });

  // 2026-11-29: a screenshot and the question under it came ten seconds
  // apart, and each got an answer. The words about a picture take longer to
  // type than the wait for a typed message.
  it.each(["image", "video", "audio", "file"] as const)(
    "makes a %s wait twenty seconds for the words that follow it",
    async (attachmentKind) => {
      const processor = getProcessor();
      await processor(typedDm({ messageText: "", attachmentKind }));

      expect(mockQueueAdd.mock.calls[0][2]).toMatchObject({ delay: 20_000 });
    }
  );

  it("never makes a picture wait less than typed words", async () => {
    vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", "45");
    const processor = getProcessor();
    await processor(typedDm({ messageText: "", attachmentKind: "image" }));

    expect(mockQueueAdd.mock.calls[0][2]).toMatchObject({ delay: 45_000 });
  });

  it("handles a picture on the spot too when the wait is switched off", async () => {
    vi.stubEnv("TRIAGE_REPLY_DELAY_SECONDS", "0");
    const processor = getProcessor();
    await processor(typedDm({ messageText: "", attachmentKind: "image" }));

    expect(mockRunTriage).toHaveBeenCalledTimes(1);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  // 2026-12-01: "繼續 AI 回覆" under a notice. What the person wrote while the
  // automatic replies were held back is answered as one turn, by this job.
  it("answers the held-back messages when the owner hands a conversation back", async () => {
    const processor = getProcessor();
    await processor({
      name: "process-triage",
      data: { instagramAccountId: "ig_456", logId: "log_9", heldBack: ["log_8", "log_9"] },
      id: "triage_back_log_9",
      attemptsMade: 0,
    });

    expect(mockAnswerHeldBack).toHaveBeenCalledTimes(1);
    expect(mockAnswerHeldBack).toHaveBeenCalledWith(["log_8", "log_9"]);
    expect(mockResumeTriage).not.toHaveBeenCalled();
  });

  it("treats an empty hand-back as an ordinary turn", async () => {
    const processor = getProcessor();
    await processor({
      name: "process-triage",
      data: { instagramAccountId: "ig_456", logId: "log_42", heldBack: [] },
      id: "triage_log_42",
      attemptsMade: 0,
    });

    expect(mockResumeTriage).toHaveBeenCalledWith("log_42");
    expect(mockAnswerHeldBack).not.toHaveBeenCalled();
  });

  it("acts on the claimed message when the wait is over", async () => {
    const processor = getProcessor();
    await processor({
      name: "process-triage",
      data: { instagramAccountId: "ig_456", logId: "log_42" },
      id: "triage_log_42",
      attemptsMade: 0,
    });

    expect(mockResumeTriage).toHaveBeenCalledWith("log_42");
    // Like the message job, it marks the conversation only if it sends.
    expect(mockMarkBotActivity).not.toHaveBeenCalled();
  });
});

describe("DM Worker — a campaign re-sent because the link never came", () => {
  const gated = {
    ...mockAutomation,
    requireFollow: true,
    followPromptMessage: "追蹤後按下面的按鈕",
    followPromptButtonLabel: "我已經追蹤了",
    trackedLinks: [],
  };

  function resend(data: Record<string, unknown> = {}) {
    return createMockPostbackJob({
      instagramAccountId: "ig_456",
      userId: "commenter_999",
      payload: "followcheck:auto_789",
      strictFollow: true,
      ...data,
    });
  }

  beforeEach(() => {
    mockPrisma.automation.findFirst.mockResolvedValue(gated);
  });

  it("sends the link to someone who follows", async () => {
    mockGetUserFollowStatus.mockResolvedValue(true);
    const processor = getProcessor();
    await processor(resend());

    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
  });

  it("asks someone who does not follow to follow, in words, and sends no link", async () => {
    mockGetUserFollowStatus.mockResolvedValue(false);
    const processor = getProcessor();
    await processor(resend());

    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessage.mock.calls[0][3]).toBe(
      "麻煩你先追蹤我～追蹤好了打「已追蹤」給我 我就把連結傳給你"
    );
    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
    expect(mockMarkTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
  });

  it("asks in words too when it cannot tell whether they follow", async () => {
    mockGetUserFollowStatus.mockResolvedValue(null);
    const processor = getProcessor();
    await processor(resend());

    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessage.mock.calls[0][3]).toContain("打「已追蹤」給我");
  });

  it("still gives a real button tap the benefit of the doubt", async () => {
    // Someone who tapped "I'm following" has claimed to follow: an
    // unverifiable status must not trap them.
    mockGetUserFollowStatus.mockResolvedValue(null);
    const processor = getProcessor();
    await processor(resend({ strictFollow: undefined }));

    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
  });

  it("sends the link straight away when the campaign asks for no follow", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue({ ...gated, requireFollow: false });
    const processor = getProcessor();
    await processor(resend());

    expect(mockGetUserFollowStatus).not.toHaveBeenCalled();
    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
  });

  // Instagram on a computer does not show a button template: someone who
  // cannot open their link there is sent words.
  describe("as plain text", () => {
    const linked = {
      ...gated,
      dmMessage: "這是完整的步驟和指令 👇 {link}",
      linkButtonLabel: "打開教學",
      trackedLinks: [{ slug: "abc123", label: null, destinationUrl: "https://claude.ai/artifact/x" }],
    };
    const sentText = () => mockSendDirectMessage.mock.calls[0][3] as string;

    beforeEach(() => {
      mockPrisma.automation.findFirst.mockResolvedValue(linked);
      mockReleaseResend.mockReset();
      mockReleaseResend.mockResolvedValue(undefined);
      mockMarkOffered.mockReset();
      mockMarkOffered.mockResolvedValue(undefined);
    });

    it("sends a follower the link written out, with no button", async () => {
      mockGetUserFollowStatus.mockResolvedValue(true);
      const processor = getProcessor();
      await processor(resend({ plainText: true }));

      expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
      expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
      expect(sentText()).toContain("這是完整的步驟和指令 👇");
      expect(sentText()).toMatch(/https?:\/\/\S+abc123/);
      // The link went out: the one re-send of the day stays used.
      expect(mockReleaseResend).not.toHaveBeenCalled();
    });

    // A tutorial offered in the conversation and taken: DM triage sends
    // `reveal:`, and the link goes out whether they follow or not. Nobody who
    // was just offered a link is told to follow first (the owner's rule,
    // 2026-12-04).
    it.each([false, null])(
      "sends a link that was offered as text, with no follow check (follows: %s)",
      async (follows) => {
        mockGetUserFollowStatus.mockResolvedValue(follows);
        const processor = getProcessor();
        await processor(
          createMockPostbackJob({
            instagramAccountId: "ig_456",
            userId: "commenter_999",
            payload: "reveal:auto_789",
            plainText: true,
          })
        );

        expect(mockGetUserFollowStatus).not.toHaveBeenCalled();
        expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
        expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
        expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
        expect(sentText()).toMatch(/https?:\/\/\S+abc123/);
        expect(sentText()).not.toContain("追蹤");
        expect(mockReleaseResend).not.toHaveBeenCalled();
        expect(mockMarkOffered).not.toHaveBeenCalled();
      }
    );

    it("still sends the button to a follower when plain text was not asked for", async () => {
      mockGetUserFollowStatus.mockResolvedValue(true);
      const processor = getProcessor();
      await processor(resend());

      expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledTimes(1);
      expect(mockSendDirectMessage).not.toHaveBeenCalled();
    });

    // 2026-12-28: after a burst of links written out, Instagram answered each
    // one "we limit how often you can post" (368) and took the card all along.
    describe("while Instagram refuses links written out", () => {
      const tooOften = async () => {
        const { RateLimitError } = await import("@/lib/meta/client");
        return new RateLimitError("We limit how often you can post, comment or do other things");
      };

      it("sends the card, and does not try the words", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockIsTextLinkLimited.mockResolvedValue(true);
        const processor = getProcessor();
        await processor(resend({ plainText: true }));

        expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledTimes(1);
        expect(mockSendDirectMessage).not.toHaveBeenCalled();
        expect(mockMarkTextLinkLimited).not.toHaveBeenCalled();
      });

      it("falls back to the card on the first refusal, and tells the owner", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockSendDirectMessage.mockRejectedValueOnce(await tooOften());
        const processor = getProcessor();
        await processor(resend({ plainText: true }));

        expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
        expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledTimes(1);
        expect(mockMarkTextLinkLimited).toHaveBeenCalledWith("ig_456");
        expect(mockSendOwnerAlert).toHaveBeenCalledTimes(1);
      });

      it("tells the owner once, not on every refusal", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockMarkTextLinkLimited.mockResolvedValue(false);
        mockSendDirectMessage.mockRejectedValueOnce(await tooOften());
        const processor = getProcessor();
        await processor(resend({ plainText: true }));

        expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledTimes(1);
        expect(mockSendOwnerAlert).not.toHaveBeenCalled();
      });

      it("does not turn to words when the card is refused too", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockIsTextLinkLimited.mockResolvedValue(true);
        mockSendDirectMessageWithLinkButton.mockRejectedValueOnce(
          new Error("Service temporarily unavailable")
        );
        const processor = getProcessor();
        await processor(resend({ plainText: true })).catch(() => undefined);

        expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledTimes(1);
        expect(mockSendDirectMessage).not.toHaveBeenCalled();
      });

      it("sends the link in words as before when any other error stops them", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockSendDirectMessage.mockRejectedValueOnce(new Error("outside of allowed window"));
        const processor = getProcessor();
        await processor(resend({ plainText: true })).catch(() => undefined);

        expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
        expect(mockMarkTextLinkLimited).not.toHaveBeenCalled();
      });

      it("a reading that fails does not hold up the link", async () => {
        mockGetUserFollowStatus.mockResolvedValue(true);
        mockIsTextLinkLimited.mockRejectedValue(new Error("redis down"));
        const processor = getProcessor();
        await processor(resend({ plainText: true }));

        expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
      });
    });

    it.each([false, null])(
      "asks someone who does not follow (%s) to follow and say so, in words",
      async (follows) => {
        mockGetUserFollowStatus.mockResolvedValue(follows);
        const processor = getProcessor();
        await processor(resend({ plainText: true }));

        expect(mockSendDirectMessageWithButton).not.toHaveBeenCalled();
        expect(mockSendDirectMessageWithLinkButton).not.toHaveBeenCalled();
        expect(mockSendDirectMessage).toHaveBeenCalledWith(
          "decrypted_token",
          "ig_456",
          "commenter_999",
          "麻煩你先追蹤我～追蹤好了打「已追蹤」給我 我就把連結傳給你"
        );
      }
    );

    // What went out was the request to follow, not the link: their "I
    // followed" must still be able to get it today.
    it("gives the day's re-send back when it only asked them to follow", async () => {
      mockGetUserFollowStatus.mockResolvedValue(false);
      const processor = getProcessor();
      await processor(resend({ plainText: true }));

      expect(mockReleaseResend).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
      expect(mockMarkOffered).not.toHaveBeenCalled();
    });

    it("opens the offer again for someone who has to follow first", async () => {
      mockGetUserFollowStatus.mockResolvedValue(false);
      const processor = getProcessor();
      await processor(resend({ plainText: true, offer: "K26" }));

      expect(mockMarkOffered).toHaveBeenCalledWith("ig_456", "commenter_999", "K26");
    });

    it("does not fail the job when the offer cannot be opened again", async () => {
      mockGetUserFollowStatus.mockResolvedValue(false);
      mockReleaseResend.mockRejectedValue(new Error("redis down"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const processor = getProcessor();
      await expect(processor(resend({ plainText: true }))).resolves.toBeUndefined();
      errorSpy.mockRestore();
    });
  });
});

// Since 2026-12-26 Instagram refuses this account's button messages to people
// who do not follow it, and typing "已追蹤" is what a tap was.
describe("DM Worker — a typed answer to a follow prompt sent as words", () => {
  const typed = (messageText: string, more: Record<string, unknown> = {}) => ({
    name: "process-message",
    data: {
      instagramAccountId: "ig_456",
      messageId: "mid.A:b/1=",
      messageText,
      senderId: "commenter_999",
      ...more,
    },
    id: "message_job_typed",
    attemptsMade: 0,
  });
  const queued = () => mockQueueAdd.mock.calls.filter(([name]) => name === "process-postback");
  const lastDm = (status: string | null) =>
    mockPrisma.dmLog.findFirst.mockResolvedValue(
      status ? { status, automationId: "auto_789" } : null
    );

  beforeEach(() => {
    // No campaign answers DMs by itself.
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_789", keywords: ["Google"] });
    mockFindKeywordCampaign.mockResolvedValue(null);
    mockClaimTriage.mockResolvedValue(null);
    mockQueueAdd.mockResolvedValue({});
    lastDm("SENT");
  });

  it.each(["已追蹤", "我已經追蹤了", "已追蹤 謝謝", "followed"])(
    "sends the link after the follow check: %s",
    async (text) => {
      mockGetTextPrompt.mockResolvedValue("auto_789");
      await getProcessor()(typed(text));

      expect(queued()).toHaveLength(1);
      expect(queued()[0][1]).toEqual({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "followcheck:auto_789",
        plainText: true,
      });
      // BullMQ refuses a ":" in a job id.
      expect(queued()[0][2]).toEqual({ jobId: "typed_midAb1" });
      expect(mockClaimTriage).not.toHaveBeenCalled();
      expect(mockRunTriage).not.toHaveBeenCalled();
    }
  );

  it.each(["好的", "google", "Done", "有", "好了", "謝謝", "👍"])(
    "takes a bare ok, the keyword or a short reply as an answer, for a confirmed follower only: %s",
    async (text) => {
      mockGetTextPrompt.mockResolvedValue("auto_789");
      await getProcessor()(typed(text));
      expect(queued()).toHaveLength(1);
      expect(queued()[0][1]).toMatchObject({ strictFollow: true, plainText: true });
    }
  );

  it.each(["這個要付費嗎", "沒收到連結", "已追蹤？", "連結呢", "不想追蹤", "我想知道這個要怎麼裝在我的電腦上面"])(
    "leaves everything else to triage: %s",
    async (text) => {
      mockGetTextPrompt.mockResolvedValue("auto_789");
      await getProcessor()(typed(text));
      expect(queued()).toHaveLength(0);
      expect(mockClaimTriage.mock.calls.length + mockRunTriage.mock.calls.length).toBe(1);
    }
  );

  it.each(["Done", "有", "謝謝"])(
    "does not take a short reply as an answer from someone who was sent no prompt: %s",
    async (text) => {
      await getProcessor()(typed(text));
      expect(queued()).toHaveLength(0);
    }
  );

  it.each(["已追蹤", "Google"])(
    "answers someone whose message never arrived the same way: %s",
    async (text) => {
      lastDm("FAILED");
      await getProcessor()(typed(text));
      expect(queued()).toHaveLength(1);
      expect(queued()[0][1]).toMatchObject({ payload: "followcheck:auto_789" });
    }
  );

  it.each([
    ["已追蹤", "SENT"],
    ["已追蹤", null],
    ["好的", "FAILED"],
  ])("does nothing of its own when nobody is waiting: %s after %s", async (text, status) => {
    lastDm(status);
    await getProcessor()(typed(text));
    expect(queued()).toHaveLength(0);
    expect(mockClaimTriage.mock.calls.length + mockRunTriage.mock.calls.length).toBe(1);
  });

  it("goes on to triage when it cannot tell", async () => {
    mockGetTextPrompt.mockRejectedValue(new Error("redis down"));
    await getProcessor()(typed("已追蹤"));
    expect(queued()).toHaveLength(0);
    expect(mockClaimTriage.mock.calls.length + mockRunTriage.mock.calls.length).toBe(1);
  });

  it("still counts the prompt as sent when it cannot be remembered", async () => {
    mockGetUserFollowStatus.mockResolvedValue(null);
    mockPrisma.automation.findMany.mockResolvedValue([{ ...mockAutomation, requireFollow: true }]);
    mockPrisma.dmLog.findFirst.mockResolvedValue(null);
    mockMarkTextPrompt.mockRejectedValue(new Error("redis down"));
    await getProcessor()(createMockJob());
    expect(mockSendPrivateReply).toHaveBeenCalledTimes(1);
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT" }) })
    );
  });

  it("is forgotten once the link has gone out", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue({ ...mockAutomation, requireFollow: true });
    mockGetUserFollowStatus.mockResolvedValue(true);
    await getProcessor()(
      createMockPostbackJob({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "followcheck:auto_789",
        plainText: true,
      })
    );
    expect(mockSendDirectMessage).toHaveBeenCalledTimes(1);
    expect(mockClearTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999");
  });
});

// 2026-12-27: the people whose message Instagram refused are told so under
// their comment, slowly, and everything stops at the first refusal.
describe("DM Worker — a rescue reply under a comment whose message was refused", () => {
  const failedLog = {
    status: "FAILED",
    commentId: "comment_555",
    commenterId: "commenter_999",
    automationId: "auto_789",
    matchedKeyword: "Google",
    createdAt: new Date("2026-12-27T05:00:00Z"),
    workspaceId: "workspace_123",
    automation: {
      isActive: true,
      keywords: ["Google"],
      instagramAccount: { instagramId: "ig_456", accessToken: "encrypted_token_abc" },
    },
  };
  const rescue = (data: Record<string, unknown> = {}) => ({
    name: "process-rescue-reply",
    data: { instagramAccountId: "ig_456", dmLogId: "log_1", ...data },
    id: "rescue_log_1",
    attemptsMade: 0,
  });

  beforeEach(() => {
    mockPrisma.dmLog.findUnique.mockResolvedValue(failedLog);
    mockPrisma.dmLog.findFirst.mockResolvedValue(null);
    mockPrisma.operationalEvent.create.mockResolvedValue({});
  });

  it("posts one reply that names the keyword, with no link and no word about following", async () => {
    await getProcessor()(rescue());

    expect(mockSendCommentReply).toHaveBeenCalledTimes(1);
    const [token, commentId, text] = mockSendCommentReply.mock.calls[0];
    expect(token).toBe("decrypted_token");
    expect(commentId).toBe("comment_555");
    expect(text).toContain("私訊我一下");
    expect(text).not.toMatch(/https?:|追蹤|@|「/);
    expect(mockClaimRescue).toHaveBeenCalledWith("log_1");
    // Whatever they write next is the request.
    expect(mockMarkTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999", "any:auto_789");
    expect(mockStopRescue).not.toHaveBeenCalled();
    // No message is sent: the comment's private reply is used up.
    expect(mockSendPrivateReply).not.toHaveBeenCalled();
    expect(mockSendDirectMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["everything was called off", () => mockIsRescueStopped.mockResolvedValue(true)],
    ["the row is gone", () => mockPrisma.dmLog.findUnique.mockResolvedValue(null)],
    ["the message went through after all", () => mockPrisma.dmLog.findUnique.mockResolvedValue({ ...failedLog, status: "SENT" })],
    ["the row is not a comment", () => mockPrisma.dmLog.findUnique.mockResolvedValue({ ...failedLog, commentId: "reveal:commenter_999" })],
    ["the campaign is off", () => mockPrisma.dmLog.findUnique.mockResolvedValue({ ...failedLog, automation: { ...failedLog.automation, isActive: false } })],
    ["it is another account's", () => mockPrisma.dmLog.findUnique.mockResolvedValue({ ...failedLog, automation: { ...failedLog.automation, instagramAccount: { instagramId: "ig_other", accessToken: "x" } } })],
    ["they have their link by now", () => mockPrisma.dmLog.findFirst.mockResolvedValue({ id: "later" })],
    ["a message is already asking them", () => mockGetTextPrompt.mockResolvedValue("auto_789")],
    ["it was posted before", () => mockClaimRescue.mockResolvedValue(false)],
  ])("posts nothing when %s", async (_name, arrange) => {
    arrange();
    await getProcessor()(rescue());
    expect(mockSendCommentReply).not.toHaveBeenCalled();
    expect(mockStopRescue).not.toHaveBeenCalled();
  });

  it("calls off all the rest, and tells the owner, the first time Instagram refuses", async () => {
    mockSendCommentReply.mockRejectedValue(
      new Error("Action blocked (/v25.0/comment_555/replies) [code=368 sub=- type=OAuthException trace=x]")
    );
    await getProcessor()(rescue());

    expect(mockStopRescue).toHaveBeenCalledWith("ig_456");
    expect(mockSendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(mockMarkTextPrompt).not.toHaveBeenCalled();
  });

  it.each([
    "Unsupported post request. Object with ID 'comment_555' does not exist [code=100 sub=33 type=x trace=x]",
    "fetch failed",
  ])("skips one that cannot be posted, and stops only at the third: %s", async (message) => {
    mockSendCommentReply.mockRejectedValue(new Error(message));
    mockCountRescueSkip.mockResolvedValue(2);
    await getProcessor()(rescue());
    expect(mockStopRescue).not.toHaveBeenCalled();
    expect(mockSendOwnerAlert).not.toHaveBeenCalled();

    mockCountRescueSkip.mockResolvedValue(3);
    await getProcessor()(rescue({ dmLogId: "log_2" }));
    expect(mockStopRescue).toHaveBeenCalledWith("ig_456");
    expect(mockSendOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it.each(["你好", "Google", "我剛剛有留言 可是私訊點開是空的 可以再傳一次嗎", "?"])(
    "takes whatever they write next as the request, for a confirmed follower only: %s",
    async (text) => {
      mockPrisma.automation.findMany.mockResolvedValue([]);
      mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_789", keywords: [] });
      mockFindKeywordCampaign.mockResolvedValue(null);
      mockClaimTriage.mockResolvedValue(null);
      mockQueueAdd.mockResolvedValue({});
      mockGetTextPrompt.mockResolvedValue("any:auto_789");

      await getProcessor()({
        name: "process-message",
        data: { instagramAccountId: "ig_456", messageId: "mid_9", messageText: text, senderId: "commenter_999" },
        id: "message_job_rescued",
        attemptsMade: 0,
      });

      const queued = mockQueueAdd.mock.calls.filter(([name]) => name === "process-postback");
      expect(queued).toHaveLength(1);
      expect(queued[0][1]).toEqual({
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "followcheck:auto_789",
        plainText: true,
        strictFollow: true,
      });
      // The next message is no longer taken as the request by itself.
      expect(mockMarkTextPrompt).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
      expect(mockClaimTriage).not.toHaveBeenCalled();
      expect(mockRunTriage).not.toHaveBeenCalled();
    }
  );

  it("posts nothing when it cannot tell whether it was called off", async () => {
    mockIsRescueStopped.mockRejectedValue(new Error("redis down"));
    await expect(getProcessor()(rescue())).rejects.toThrow();
    expect(mockSendCommentReply).not.toHaveBeenCalled();
  });
});

// 12-28: people who asked for one tutorial were sent another. The follow
// prompt is words now, with no button under it, so the button they found to
// press was the one of an older campaign, further up the chat.
describe("DM Worker — what a tap or an 「已追蹤」 brings", () => {
  const gated = (id: string) => ({
    ...mockAutomation,
    id,
    requireFollow: true,
    followPromptMessage: "追蹤後按下面的按鈕",
    followPromptButtonLabel: "我已經追蹤了",
    followUpEnabled: true,
    followUpMessage: "還明白嗎",
    followUpDelayMinutes: 15,
    trackedLinks: [],
  });
  const postback = (data: Record<string, unknown> = {}) =>
    createMockPostbackJob({
      instagramAccountId: "ig_456",
      userId: "commenter_999",
      payload: "followcheck:auto_old",
      ...data,
    });
  const sentFor = () =>
    mockPrisma.dmLog.upsert.mock.calls.map(
      ([args]) => args.where.automationId_commentId.automationId
    );
  const chained = () =>
    mockQueueAdd.mock.calls.filter(
      ([name, data]) => name === "process-postback" && data.chained === true
    );

  beforeEach(() => {
    mockPrisma.automation.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) => gated(where.id)
    );
    mockPrisma.automation.findMany.mockImplementation(
      async ({ where }: { where: { id?: { in: string[] } } }) =>
        (where.id?.in ?? []).map((id) => ({ id }))
    );
    mockQueueAdd.mockResolvedValue({});
    mockGetUserFollowStatus.mockResolvedValue(true);
  });

  it("answers the newer campaign when an older campaign's button is tapped", async () => {
    mockGetTextPrompt.mockResolvedValue("auto_new");
    mockListWaiting.mockResolvedValue(["auto_new"]);

    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_new"]);
    expect(mockMarkRedirect).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_old", "auto_new");
    expect(mockDropWaiting).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_new");
    expect(mockClearTextPrompt).toHaveBeenCalled();
  });

  it("answers it the same way when the prompt was a rescue reply's", async () => {
    mockGetTextPrompt.mockResolvedValue("any:auto_new");

    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_new"]);
  });

  it("sends the same thing again when the old button is tapped twice", async () => {
    mockGetRedirect.mockResolvedValue("auto_new");

    await getProcessor()(postback());

    expect(mockGetRedirect).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_old");
    expect(sentFor()).toEqual(["auto_new"]);
    expect(mockMarkRedirect).not.toHaveBeenCalled();
  });

  it("sends the button's own campaign to someone who waits for nothing", async () => {
    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_old"]);
    expect(mockMarkRedirect).not.toHaveBeenCalled();
    expect(chained()).toHaveLength(0);
  });

  it("sends the button's own campaign when that is one they wait for, then the others", async () => {
    mockGetTextPrompt.mockResolvedValue("auto_new");
    mockListWaiting.mockResolvedValue(["auto_new", "auto_old"]);

    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_old"]);
    expect(mockMarkRedirect).not.toHaveBeenCalled();
    // The prompt remembered is for the other campaign: it stands.
    expect(mockClearTextPrompt).not.toHaveBeenCalled();
    expect(chained().map(([, data]) => data.payload)).toEqual(["followcheck:auto_new"]);
  });

  it("leaves a campaign that is switched off out of it", async () => {
    mockGetTextPrompt.mockResolvedValue("auto_off");
    mockListWaiting.mockResolvedValue(["auto_off", "auto_new"]);
    mockPrisma.automation.findMany.mockResolvedValue([{ id: "auto_new" }]);

    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_new"]);
  });

  it("sends the tapped campaign when what is waited for cannot be read", async () => {
    mockGetTextPrompt.mockRejectedValue(new Error("redis down"));

    await getProcessor()(postback());

    expect(sentFor()).toEqual(["auto_old"]);
  });

  it("follows the answered campaign with the others waited for, a few seconds apart", async () => {
    mockGetTextPrompt.mockResolvedValue("auto_a");
    mockListWaiting.mockResolvedValue(["auto_a", "auto_b", "auto_c"]);

    await getProcessor()(postback({ payload: "followcheck:auto_a", plainText: true }));

    expect(sentFor()).toEqual(["auto_a"]);
    const rest = chained();
    expect(rest.map(([, data]) => data)).toEqual([
      { instagramAccountId: "ig_456", userId: "commenter_999", payload: "followcheck:auto_b", plainText: true, chained: true },
      { instagramAccountId: "ig_456", userId: "commenter_999", payload: "followcheck:auto_c", plainText: true, chained: true },
    ]);
    expect(rest.map(([, , options]) => options.delay)).toEqual([4000, 8000]);
    expect(rest[0][2].jobId).toMatch(/^chain_commenter_999_auto_b_\d+$/);
  });

  it.each([
    ["nobody claimed to follow", { payload: "followcheck:auto_a", plainText: true, strictFollow: true }],
    ["the link went out with no follow check", { payload: "reveal:auto_a", plainText: true }],
  ])("checks the others strictly when %s", async (_label, data) => {
    mockListWaiting.mockResolvedValue(["auto_b"]);

    await getProcessor()(postback(data));

    expect(chained().map(([, sent]) => sent.strictFollow)).toEqual([true]);
  });

  it("never sends more than five others", async () => {
    mockListWaiting.mockResolvedValue(["auto_a", "b1", "b2", "b3", "b4", "b5", "b6", "b7"]);

    await getProcessor()(postback({ payload: "followcheck:auto_a", plainText: true }));

    expect(chained()).toHaveLength(5);
  });

  it("does not fail the send that went out when the others cannot be queued", async () => {
    mockListWaiting.mockResolvedValue(["auto_a", "auto_b"]);
    mockQueueAdd.mockImplementation(async (_name: string, data: { chained?: boolean }) => {
      if (data.chained) throw new Error("queue down");
      return {};
    });

    await expect(
      getProcessor()(postback({ payload: "followcheck:auto_a", plainText: true }))
    ).resolves.toBeUndefined();
    expect(sentFor()).toEqual(["auto_a"]);
  });

  describe("one of the others", () => {
    const other = (data: Record<string, unknown> = {}) =>
      postback({ payload: "followcheck:auto_b", plainText: true, chained: true, ...data });

    it("is sent, and starts nothing after it", async () => {
      mockListWaiting.mockResolvedValue(["auto_b", "auto_c"]);

      await getProcessor()(other());

      expect(sentFor()).toEqual(["auto_b"]);
      expect(mockDropWaiting).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_b");
      // No further sends, and no second follow-up question.
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    it("is dropped when it was delivered in the meantime", async () => {
      mockListWaiting.mockResolvedValue(["auto_c"]);

      await getProcessor()(other());

      expect(mockPrisma.automation.findFirst).not.toHaveBeenCalled();
      expect(mockSendDirectMessage).not.toHaveBeenCalled();
    });

    it("says nothing to someone who does not follow, and stays waited for", async () => {
      mockListWaiting.mockResolvedValue(["auto_b"]);
      mockGetUserFollowStatus.mockResolvedValue(false);

      await getProcessor()(other());

      expect(mockSendDirectMessage).not.toHaveBeenCalled();
      expect(mockMarkTextPrompt).not.toHaveBeenCalled();
      expect(mockDropWaiting).not.toHaveBeenCalled();
    });
  });

  it("takes 「已追蹤」 for an older prompt once the last one is answered", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "auto_b", keywords: [] });
    mockFindKeywordCampaign.mockResolvedValue(null);
    mockClaimTriage.mockResolvedValue(null);
    mockListWaiting.mockResolvedValue(["auto_b"]);

    await getProcessor()({
      name: "process-message",
      data: { instagramAccountId: "ig_456", messageId: "mid_7", messageText: "已追蹤", senderId: "commenter_999" },
      id: "message_job_waiting",
      attemptsMade: 0,
    });

    const queued = mockQueueAdd.mock.calls.filter(([name]) => name === "process-postback");
    expect(queued.map(([, data]) => data.payload)).toEqual(["followcheck:auto_b"]);
  });

  describe("a follow prompt under a comment", () => {
    const asksToFollow = () =>
      mockPrisma.automation.findMany.mockResolvedValue([
        { ...gated("auto_789"), followUpEnabled: false },
      ]);

    it("is something they wait for from the moment it is sent", async () => {
      asksToFollow();
      mockGetUserFollowStatus.mockResolvedValue(false);

      await getProcessor()(createMockJob());

      expect(mockAddWaiting).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
    });

    it("is still waited for when Instagram would not take it, on the last try", async () => {
      asksToFollow();
      mockGetUserFollowStatus.mockResolvedValue(false);
      mockSendPrivateReply.mockRejectedValue(new Error("The comment is invalid for a private reply"));

      await expect(
        getProcessor()({ ...createMockJob(), attemptsMade: 1, opts: { attempts: 2 } } as never)
      ).rejects.toThrow();

      expect(mockAddWaiting).toHaveBeenCalledWith("ig_456", "commenter_999", "auto_789");
    });

    it("is not noted yet while another try is to come", async () => {
      asksToFollow();
      mockGetUserFollowStatus.mockResolvedValue(false);
      mockSendPrivateReply.mockRejectedValue(new Error("The comment is invalid for a private reply"));

      await expect(
        getProcessor()({ ...createMockJob(), attemptsMade: 0, opts: { attempts: 2 } } as never)
      ).rejects.toThrow();

      expect(mockAddWaiting).not.toHaveBeenCalled();
    });

    it("is not noted for a link that failed to go to someone who follows", async () => {
      asksToFollow();
      mockGetUserFollowStatus.mockResolvedValue(true);
      mockSendPrivateReply.mockRejectedValue(new Error("boom"));

      await expect(getProcessor()(createMockJob())).rejects.toThrow();

      expect(mockAddWaiting).not.toHaveBeenCalled();
    });
  });
});
