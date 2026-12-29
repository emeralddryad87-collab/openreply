import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A talk about the owner's paid service, as a turn handles it (his rule,
 * 2026-12-07): the script's line for each step, the owner told of every one,
 * and someone who was never sent a campaign answered about the service and
 * about nothing else. The parts are tested in triage-course.test.ts.
 */

const {
  mockPrisma,
  mockSendDirectMessage,
  mockGetUserFollowStatus,
  mockGetUserName,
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
  mockLoadCourseScript,
  mockReadCourseTurn,
} = vi.hoisted(() => ({
  mockPrisma: {
    instagramAccount: { findUnique: vi.fn() },
    triageLog: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    dmLog: { findMany: vi.fn(), count: vi.fn() },
    triagePage: { findMany: vi.fn(), findFirst: vi.fn() },
    automation: { findFirst: vi.fn() },
  },
  mockSendDirectMessage: vi.fn(),
  mockGetUserFollowStatus: vi.fn(),
  mockGetUserName: vi.fn(),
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
    isQuietFor: vi.fn(),
    claimResend: vi.fn(),
    saveAttachmentUrls: vi.fn(),
    getAttachmentUrls: vi.fn(),
    getCourse: vi.fn(),
    markCourse: vi.fn(),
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
  mockLoadCourseScript: vi.fn(),
  mockReadCourseTurn: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/client", () => ({
  sendDirectMessage: mockSendDirectMessage,
  getUserFollowStatus: mockGetUserFollowStatus,
  getUserName: mockGetUserName,
}));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (t: string) => `plain:${t}` }));
vi.mock("@/lib/triage/state", () => mockState);
vi.mock("@/lib/triage/notify", () => ({ notifyOwner: mockNotifyOwner }));
vi.mock("@/lib/triage/ai", () => ({
  answerFromPages: mockAnswerFromPages,
  isAiConfigured: mockIsAiConfigured,
}));
vi.mock("@/lib/triage/reply", () => ({ writeReply: mockWriteReply }));
vi.mock("@/lib/triage/answer", () => ({ readAnswer: mockReadAnswer }));
vi.mock("@/lib/triage/attachments", () => ({ fetchImages: mockFetchImages }));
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
// Which step a message is, and the script on file, are a test's to say; which
// line answers which step is the real thing.
vi.mock("@/lib/triage/course", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/triage/course")>()),
  loadCourseScript: mockLoadCourseScript,
  readCourseTurn: mockReadCourseTurn,
}));

import { claimTriage, resumeTriage, runTriage } from "@/lib/triage";
import { COURSE_DAILY_REPLIES } from "@/lib/triage/config";
import type { CourseRead, CourseScript } from "@/lib/triage/course";
import { originalLine, type LineKind } from "@/lib/triage/wording";

// A made-up script: the owner's own is not in the repository.
const SCRIPT: CourseScript = {
  intro: "謝謝你的詢問\n這個服務是幫公司把 AI 用進日常工作",
  askIndustry: "請問你們是做什麼行業的呢？",
  suggestLead: "了解 如果是這樣的話 有幾個地方可以幫到你們：",
  suggestTail: "這些都會照你們的流程客製化",
  invite: "方便的話我們約個時間線上談一下 可以嗎？",
  onlineOnly: "都是線上的",
  price: "費用要看你們的需求 線上談的時候再跟你說明",
  form: "好的 麻煩你填一下這份表單\n{link}\n填完之後到 email 按確認",
  formUrl: "https://form.example.com",
  seeYou: "好的 到時候見",
  decline: "好的 沒問題 之後有需要再跟我說",
  services: ["LINE 自動回覆", "整理會議紀錄"],
  example: null,
};

const INTRO = `${SCRIPT.intro}\n\n${SCRIPT.askIndustry}`;
const FORM = "好的 麻煩你填一下這份表單\nhttps://form.example.com\n填完之後到 email 按確認";
const POINTS = [
  "把跟業主的會議錄音整理成需求確認單 讓業主簽認",
  "業主改設計的時候 快速產出變更追加單 項目寫清楚",
  "每個星期把工地照片整理成給業主的進度回報",
  "LINE 自動回覆新客人的詢問 先收集坪數和屋況",
];
const SUGGEST = `${SCRIPT.suggestLead}\n\n${POINTS.map((p, i) => `${i + 1}. ${p}`).join("\n")}\n\n${
  SCRIPT.suggestTail
}\n${SCRIPT.invite}`;

const INPUT = {
  instagramAccountId: "ig_1",
  messageId: "mid_1",
  messageText: "請問你有開課程嗎",
  senderId: "user_1",
};

const PRIOR_LOG = {
  commenterName: "fan",
  automation: {
    id: "auto_1",
    isActive: true,
    keywords: ["音效"],
    followUpEnabled: true,
    followUpMessage: "到這裏還明白嗎？",
    trackedLinks: [{ destinationUrl: "https://example.com/page" }],
  },
};

const CLAIMED_AT = new Date("2026-12-07T03:00:00Z");

const read = (over: Partial<CourseRead> = {}): CourseRead => ({
  intent: "inquiry",
  asksPrice: false,
  asksWhere: false,
  industry: "",
  points: [],
  why: "",
  ...over,
});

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

type CountWhere = {
  action?: unknown;
  OR?: unknown[];
  category?: { in: string[] };
};

/** What the log already holds for this person. */
function alreadySent({ replies = 0, courseLines = 0, waiting = 0 } = {}) {
  mockPrisma.triageLog.count.mockImplementation(async ({ where }: { where: CountWhere }) => {
    // A message of theirs still waiting its turn.
    if (where.action === "PENDING") return waiting;
    if (where.OR || where.action === "ESCALATED") return 0;
    // No kind asked for: every automatic reply of the day, for the cap.
    if (!where.category) return replies;
    return where.category.in.includes("course") ? courseLines : 0;
  });
}

function setMode(mode: string) {
  mockPrisma.instagramAccount.findUnique.mockResolvedValue({
    id: "acct_row",
    instagramId: "ig_1",
    accessToken: "enc",
    triageSetting: { mode },
  });
}

const sent = () => mockSendDirectMessage.mock.calls.map((call) => call[3]);
const send = (messageText: string, over: Record<string, unknown> = {}) =>
  runTriage({ ...INPUT, messageText, ...over });
const logged = () => mockPrisma.triageLog.update.mock.calls[0][0].data;
/** The notices the owner got: what each said was done, and whether it rang. */
const notices = () =>
  mockNotifyOwner.mock.calls.map(([notice, options]) => ({
    reason: notice.reason as string,
    handled: notice.handled as { kind: string; text: string } | undefined,
    draft: notice.draft as { text: string } | null | undefined,
    senderName: notice.senderName as string | null,
    ring: options.ring as boolean,
  }));

function nothingKept() {
  expect(mockPrisma.triageLog.update).not.toHaveBeenCalled();
  expect(mockSendDirectMessage).not.toHaveBeenCalled();
  expect(mockNotifyOwner).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  setMode("full");
  alreadySent();
  mockIsAiConfigured.mockReturnValue(true);
  mockPrisma.triageLog.create.mockResolvedValue({ id: "log_1", createdAt: CLAIMED_AT });
  mockPrisma.triageLog.update.mockResolvedValue({});
  mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.triageLog.deleteMany.mockResolvedValue({ count: 1 });
  mockPrisma.triageLog.findMany.mockResolvedValue([]);
  mockPrisma.triageLog.findUnique.mockResolvedValue(null);
  mockPrisma.triageLog.findFirst.mockResolvedValue(null);
  mockPrisma.triagePage.findMany.mockResolvedValue([]);
  mockPrisma.triagePage.findFirst.mockResolvedValue(null);
  mockPrisma.automation.findFirst.mockResolvedValue(null);
  mockPrisma.dmLog.findMany.mockResolvedValue([PRIOR_LOG]);
  mockPrisma.dmLog.count.mockResolvedValue(0);
  mockGetUserFollowStatus.mockResolvedValue(null);
  mockGetUserName.mockResolvedValue("new_lead");
  mockSendDirectMessage.mockResolvedValue({});
  mockNotifyOwner.mockResolvedValue(true);
  mockDropPendingDrafts.mockResolvedValue(0);
  mockQueueAdd.mockResolvedValue({});
  mockLoadTutorials.mockResolvedValue([]);
  mockReadAnswer.mockResolvedValue({ answer: "other", more: false });
  mockWriteReply.mockResolvedValue(null);
  mockFetchImages.mockResolvedValue([]);
  mockWriteLine.mockImplementation(async ({ kind }: { kind: LineKind }) => ({
    line: originalLine(kind),
    written: false,
  }));
  mockAnswerFromPages.mockResolvedValue({ category: "other", answer: null, reason: "看不出來" });
  for (const quiet of [
    mockState.ownerRepliedRecently,
    mockState.handedOffRecently,
    mockState.wasAskedHuman,
    mockState.wasAskedRegion,
    mockState.isPaused,
    mockState.isQuietFor,
  ]) {
    quiet.mockResolvedValue(false);
  }
  mockState.getOffered.mockResolvedValue(null);
  mockState.saveAttachmentUrls.mockResolvedValue(undefined);
  mockState.getAttachmentUrls.mockResolvedValue([]);
  mockState.getCourse.mockResolvedValue(null);
  // The script is on file unless a test takes it away.
  mockLoadCourseScript.mockResolvedValue(SCRIPT);
  mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
});

describe("someone who was sent a tutorial asks about the service", () => {
  it("is answered with the script's first line, as it is written", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry", why: "問有沒有課程" }));
    const outcome = await send("請問你有開課程嗎");

    expect(outcome).toMatchObject({ category: "course", action: "REPLIED", replyText: INTRO });
    expect(sent()).toEqual([INTRO]);
    expect(logged()).toMatchObject({ category: "course", action: "REPLIED", replyText: INTRO });
    expect(mockReadCourseTurn.mock.calls[0][0]).toMatchObject({
      stage: null,
      message: "請問你有開課程嗎",
      script: SCRIPT,
    });
    // The owner's words: not one of the replies whose "～" is counted.
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
  });

  it("remembers the step, and makes the script's question the open one", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
    await send("請問你有開課程嗎");
    expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "intro");
    expect(mockState.clearAskedHuman).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockState.clearAskedRegion).toHaveBeenCalledWith("ig_1", "user_1");
    expect(mockState.clearOffered).toHaveBeenCalledWith("ig_1", "user_1");
  });

  // His rule: every turn of such a talk reaches his phone.
  it("tells the owner what was sent, and rings for someone new", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry", why: "問有沒有課程" }));
    await send("請問你有開課程嗎");
    const [notice] = notices();
    expect(notice.reason).toContain("已照你的話術介紹服務");
    expect(notice.reason).toContain("問有沒有課程");
    expect(notice.handled).toEqual({ kind: "auto", text: INTRO });
    expect(notice.ring).toBe(true);
    expect(notice.senderName).toBe("fan");
  });

  it("goes out even when the day's replies to this person are used up", async () => {
    alreadySent({ replies: 20 });
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
    expect((await send("請問你有開課程嗎"))?.action).toBe("REPLIED");
    expect(sent()).toEqual([INTRO]);
  });

  it("is the owner's once the script has been said too many times in a day", async () => {
    alreadySent({ courseLines: COURSE_DAILY_REPLIES });
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
    const outcome = await send("請問你有開課程嗎");
    expect(outcome).toMatchObject({ category: "course", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    expect(notices()[0].reason).toContain("請你接手");
    expect(mockState.markCourse).not.toHaveBeenCalled();
  });

  it("does not move a step when the line could not be sent, and says so", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
    mockSendDirectMessage.mockRejectedValue(new Error("Meta said no"));
    const outcome = await send("請問你有開課程嗎");
    expect(outcome?.action).toBe("FAILED");
    expect(mockState.markCourse).not.toHaveBeenCalled();
    expect(notices()[0].reason).toContain("沒有送出去");
  });

  it("is handled as before when the model says it is about something else", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
    await send("你那支教學是在哪裡上課拍的");
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
    expect(mockState.markCourse).not.toHaveBeenCalled();
  });

  it("is handled as before when the model cannot say", async () => {
    mockReadCourseTurn.mockResolvedValue(null);
    await send("請問你有開課程嗎");
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });
});

describe("a message that names nothing of the service", () => {
  it("is never shown to the reader", async () => {
    await send("這個外掛怎麼裝");
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(mockState.getCourse).toHaveBeenCalledTimes(1);
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
  });
});

// 2026-12-20: the notice about someone asking for the service stands out.
describe("the notice about someone asking for the service", () => {
  const told = () => mockNotifyOwner.mock.calls.map(([notice]) => notice.client);

  it("is marked from the script's first line on", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
    await send("想了解你的陪跑服務");
    expect(told()).toEqual([true]);
  });

  it("is marked when only the reply writer sees it", async () => {
    mockWriteReply.mockResolvedValue(wrote({ owner: true, why: "問公司能幫什麼", client: true }));
    await send("你們那邊可以幫小店做哪些事");
    expect(told()).toEqual([true]);
  });

  it("is not marked for a question about a tutorial", async () => {
    mockWriteReply.mockResolvedValue(wrote({ reply: "照第一步做就可以", why: "回答步驟" }));
    await send("這個外掛要裝在哪裡");
    expect(told()).toEqual([undefined]);
  });
});

describe("with no script on file", () => {
  beforeEach(() => {
    mockLoadCourseScript.mockResolvedValue(null);
  });

  it("nothing is read, remembered or sent from one", async () => {
    await send("請問你有開課程嗎");
    expect(mockState.getCourse).not.toHaveBeenCalled();
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
  });
});

describe.each(["dry_run", "canned"])("in %s mode", (mode) => {
  it("the script is not used", async () => {
    setMode(mode);
    await send("請問你有開課程嗎");
    expect(mockLoadCourseScript).not.toHaveBeenCalled();
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });
});

describe("the steps that follow", () => {
  it("their line of work gets the four points and the invitation", async () => {
    mockState.getCourse.mockResolvedValue("intro");
    mockReadCourseTurn.mockResolvedValue(
      read({ intent: "industry", industry: "室內設計", points: POINTS })
    );
    await send("我們是做室內設計的");
    expect(sent()).toEqual([SUGGEST]);
    expect(mockReadCourseTurn.mock.calls[0][0].stage).toBe("intro");
    expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "invited");
    const [notice] = notices();
    expect(notice.reason).toContain("對方說了行業");
    // Told, without a sound: the phone rang when they first asked.
    expect(notice.ring).toBe(false);
  });

  // A plain yes needs no model, and must not be taken for a sign-off.
  it("a plain yes to the invitation gets the form, with no model asked", async () => {
    mockState.getCourse.mockResolvedValue("invited");
    await send("可以");
    expect(sent()).toEqual([FORM]);
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "form");
    expect(notices()[0].reason).toContain("已把表單連結傳給他");
  });

  it("a plain no to the invitation gets one closing line", async () => {
    mockState.getCourse.mockResolvedValue("invited");
    await send("不用");
    expect(sent()).toEqual([SCRIPT.decline]);
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "done");
  });

  it("a yes with a question in it is read by the model", async () => {
    mockState.getCourse.mockResolvedValue("invited");
    mockReadCourseTurn.mockResolvedValue(read({ intent: "yes", asksPrice: true }));
    await send("可以啊 大概多少錢");
    expect(sent()).toEqual([`${SCRIPT.price}\n${FORM}`]);
  });

  it("'filled in' gets 'see you then', and the talk is over", async () => {
    mockState.getCourse.mockResolvedValue("form");
    mockReadCourseTurn.mockResolvedValue(read({ intent: "filled" }));
    await send("填好了");
    expect(sent()).toEqual([SCRIPT.seeYou]);
    expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "done");
  });

  it("after that the reader is not asked again", async () => {
    mockState.getCourse.mockResolvedValue("done");
    await send("請問課程是用什麼軟體開會");
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(mockAnswerFromPages).toHaveBeenCalledTimes(1);
  });

  it("the price, asked before they say what they do, is answered with no figure", async () => {
    mockState.getCourse.mockResolvedValue("intro");
    mockReadCourseTurn.mockResolvedValue(read({ intent: "question", asksPrice: true }));
    await send("請問費用大概多少");
    expect(sent()).toEqual([`${SCRIPT.price}\n${SCRIPT.invite}`]);
    expect(notices()[0].reason).toContain("沒有報價");
  });
});

describe("a question about the service the script has no line for", () => {
  beforeEach(() => {
    mockState.getCourse.mockResolvedValue("intro");
    mockReadCourseTurn.mockResolvedValue(read({ intent: "question", why: "問能不能分期" }));
  });

  // Even a reply the writer would have sent is the owner's here.
  it("is the owner's, with what the model would say as a draft", async () => {
    mockWriteReply.mockResolvedValue(wrote({ reply: "可以的哦～😊，這個可以再談" }));
    const outcome = await send("可以分期嗎");
    expect(outcome).toMatchObject({ category: "course", action: "ESCALATED" });
    expect(sent()).toEqual([]);
    const [notice] = notices();
    expect(notice.reason).toContain("話術裡沒有這一題");
    // Plain, the way a talk about the service is: no "～", no "哦", no emoji.
    expect(notice.draft?.text).toBe("可以的 這個可以再談");
    expect(mockState.markCourse).not.toHaveBeenCalled();
  });

  it("is the owner's with no draft when none was written", async () => {
    const outcome = await send("可以分期嗎");
    expect(outcome?.action).toBe("ESCALATED");
    expect(notices()[0].draft).toBeUndefined();
  });
});

describe("in the middle of a talk about the service", () => {
  beforeEach(() => {
    mockState.getCourse.mockResolvedValue("intro");
  });

  it("a step the model could not read is the owner's", async () => {
    mockReadCourseTurn.mockResolvedValue(null);
    const outcome = await send("我們是做室內設計的");
    expect(outcome).toMatchObject({ category: "course", action: "ESCALATED" });
    expect(notices()[0].reason).toContain("沒讀到");
    expect(mockAnswerFromPages).not.toHaveBeenCalled();
  });

  it("a question about a tutorial is still answered, in the plain voice", async () => {
    mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
    mockAnswerFromPages.mockResolvedValue({
      category: "page_question",
      answer: "可以哦～Mac 也能用😊",
      reason: "頁面有寫",
    });
    await send("那個外掛 Mac 可以用嗎");
    expect(sent()).toEqual(["可以 Mac 也能用"]);
    expect(mockState.takeReplyNumber).not.toHaveBeenCalled();
  });

  // The pause button under the notice takes the conversation from the script.
  it("nothing is sent once the owner has taken the conversation", async () => {
    mockState.isPaused.mockResolvedValue(true);
    const outcome = await send("我們是做室內設計的");
    expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
    expect(mockReadCourseTurn).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
  });

  it("the newest question wins: a yes to 'do you want the owner?' is not a yes to the call", async () => {
    mockState.getCourse.mockResolvedValue("invited");
    mockState.wasAskedHuman.mockResolvedValue(true);
    await send("可以");
    expect(sent()).not.toContain(FORM);
    expect(mockState.markHandoff).toHaveBeenCalled();
  });
});

describe("someone who was never sent a campaign", () => {
  beforeEach(() => {
    mockPrisma.dmLog.findMany.mockResolvedValue([]);
  });

  describe("is not touched", () => {
    const untouched = () => {
      expect(mockPrisma.triageLog.create).not.toHaveBeenCalled();
      nothingKept();
    };

    it("when no script is on file", async () => {
      mockLoadCourseScript.mockResolvedValue(null);
      expect(await send("請問你有開課程嗎")).toBeNull();
      untouched();
      expect(mockState.getCourse).not.toHaveBeenCalled();
    });

    it("when the message names nothing of the service", async () => {
      expect(await send("在嗎 晚上要不要吃飯")).toBeNull();
      untouched();
      expect(mockReadCourseTurn).not.toHaveBeenCalled();
    });

    it("when the owner is already talking with them by hand", async () => {
      mockState.isQuietFor.mockResolvedValue(true);
      expect(await send("請問你有開課程嗎")).toBeNull();
      untouched();
    });

    it("when what they sent is a picture", async () => {
      expect(
        await send("", { attachmentKind: "image", attachmentUrls: ["https://cdn.example/x"] })
      ).toBeNull();
      untouched();
    });

    it.each(["dry_run", "canned"])("in %s mode", async (mode) => {
      setMode(mode);
      expect(await send("請問你有開課程嗎")).toBeNull();
      untouched();
    });

    it("when no model is set up", async () => {
      mockIsAiConfigured.mockReturnValue(false);
      expect(await send("請問你有開課程嗎")).toBeNull();
      untouched();
    });

    it("when it cannot be told whether they are in a talk", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockState.getCourse.mockRejectedValue(new Error("redis down"));
      expect(await send("請問你有開課程嗎")).toBeNull();
      untouched();
      errorSpy.mockRestore();
    });
  });

  describe("asks about the service", () => {
    it("is answered with the script's first line, and the owner told by name", async () => {
      mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
      const outcome = await send("請問課程怎麼報名");
      expect(outcome).toMatchObject({ category: "course", action: "REPLIED" });
      expect(sent()).toEqual([INTRO]);
      expect(mockState.markCourse).toHaveBeenCalledWith("ig_1", "user_1", "intro");
      const [notice] = notices();
      expect(notice.senderName).toBe("new_lead");
      expect(notice.handled).toEqual({ kind: "auto", text: INTRO });
      expect(mockGetUserName).toHaveBeenCalledWith("plain:enc", "user_1");
    });

    // From someone who was never sent a tutorial, "what do you charge?" can
    // hardly be about anything else.
    it("with nothing but a question about the price", async () => {
      mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry", asksPrice: true }));
      await send("請問怎麼收費");
      expect(sent()).toEqual([`${SCRIPT.intro}\n\n${SCRIPT.price}\n${SCRIPT.askIndustry}`]);
    });

    it("is told about without a name when Instagram gives none", async () => {
      mockGetUserName.mockResolvedValue(null);
      mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
      await send("請問課程怎麼報名");
      expect(notices()[0].senderName).toBeNull();
    });
  });

  // A private conversation leaves nothing in this app's tables.
  describe("writes something that only looked like a question about the service", () => {
    const forgotten = () => {
      expect(mockPrisma.triageLog.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["log_1"] }, action: "PENDING" },
      });
      nothingKept();
    };

    it("is forgotten when the model says it is about something else", async () => {
      mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
      expect(await send("我今天上課好累")).toMatchObject({ action: "IGNORED" });
      forgotten();
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      expect(mockWriteReply).not.toHaveBeenCalled();
    });

    it("is forgotten when the model cannot say", async () => {
      mockReadCourseTurn.mockResolvedValue(null);
      await send("我今天上課好累");
      forgotten();
    });

    it("is forgotten when the owner started talking with them meanwhile", async () => {
      mockState.ownerRepliedRecently.mockResolvedValue(true);
      await send("請問課程怎麼報名");
      forgotten();
      expect(mockReadCourseTurn).not.toHaveBeenCalled();
    });

    it("is forgotten when the script was taken off file meanwhile", async () => {
      mockLoadCourseScript.mockResolvedValueOnce(SCRIPT).mockResolvedValue(null);
      await send("請問課程怎麼報名");
      forgotten();
    });
  });

  describe("says several things in a row", () => {
    it("has the next message taken while the first is still waiting its turn", async () => {
      alreadySent({ waiting: 1 });
      mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
      await send("我是做美容的");
      expect(mockPrisma.triageLog.create).toHaveBeenCalledTimes(1);
    });

    it("is answered once the wait is over, as one turn", async () => {
      expect(await claimTriage({ ...INPUT, messageText: "請問課程怎麼報名" })).toEqual({
        logId: "log_1",
      });
      const row = {
        id: "log_1",
        action: "PENDING",
        senderId: "user_1",
        messageText: "請問課程怎麼報名",
        createdAt: CLAIMED_AT,
        instagramAccountId: "acct_row",
        instagramAccount: { instagramId: "ig_1" },
      };
      mockPrisma.triageLog.findUnique.mockResolvedValue(row);
      mockPrisma.triageLog.findMany.mockImplementation(async ({ where }: { where: CountWhere }) =>
        where.action === "PENDING" ? [row] : []
      );
      mockPrisma.triageLog.findFirst.mockResolvedValue(null);
      mockReadCourseTurn.mockResolvedValue(read({ intent: "inquiry" }));
      const outcome = await resumeTriage("log_1");
      expect(outcome).toMatchObject({ category: "course", action: "REPLIED" });
      expect(sent()).toEqual([INTRO]);
    });
  });

  describe("is in a talk about the service", () => {
    beforeEach(() => {
      mockState.getCourse.mockResolvedValue("intro");
    });

    it("has every message taken, whatever its words", async () => {
      mockReadCourseTurn.mockResolvedValue(
        read({ intent: "industry", industry: "美容", points: POINTS })
      );
      await send("我開美容院");
      expect(sent()).toEqual([SUGGEST]);
      // Not asked whether the owner is in the conversation before taking it:
      // the turn itself checks, and tells him.
      expect(mockState.isQuietFor).not.toHaveBeenCalled();
    });

    it("gets the usual line for a thank-you, said plainly", async () => {
      mockState.getCourse.mockResolvedValue("form");
      mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
      await send("謝謝");
      expect(sent()).toEqual(["不用客氣 有問題都可以問我"]);
    });

    // What else they ask is between the owner and them.
    it("gets nothing sent by itself for anything else: the owner has a draft", async () => {
      mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
      mockWriteReply.mockResolvedValue(wrote({ reply: "Claude 是一個 AI 助理" }));
      const outcome = await send("Claude 是什麼");
      expect(outcome).toMatchObject({ category: "course", action: "ESCALATED" });
      expect(sent()).toEqual([]);
      expect(mockAnswerFromPages).not.toHaveBeenCalled();
      const [notice] = notices();
      expect(notice.reason).toContain("沒領過教學");
      expect(notice.draft?.text).toBe("Claude 是一個 AI 助理");
    });

    it("gets no link re-sent: there was never one to send", async () => {
      mockReadCourseTurn.mockResolvedValue(read({ intent: "unrelated" }));
      mockWriteReply.mockResolvedValue(wrote({ resend: true, why: "說表單打不開" }));
      const outcome = await send("打不開耶");
      expect(outcome?.action).toBe("ESCALATED");
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
    });

    it("has a picture looked at, and the answer left to the owner", async () => {
      mockFetchImages.mockResolvedValue([{ mediaType: "image/png", data: "x" }]);
      mockWriteReply.mockResolvedValue(wrote({ reply: "這張是表單的確認頁", seen: "表單確認頁" }));
      const outcome = await send("", {
        attachmentKind: "image",
        attachmentUrls: ["https://cdn.example/x"],
      });
      expect(outcome?.action).toBe("ESCALATED");
      expect(sent()).toEqual([]);
      expect(notices()[0].draft?.text).toBe("這張是表單的確認頁");
    });

    it("is not answered once the owner has paused the script, and he is told", async () => {
      mockState.isPaused.mockResolvedValue(true);
      const outcome = await send("我開美容院");
      expect(outcome?.action).toBe("SKIPPED_OWNER_ACTIVE");
      expect(mockPrisma.triageLog.deleteMany).not.toHaveBeenCalled();
      expect(mockNotifyOwner).toHaveBeenCalledTimes(1);
    });
  });
});
