import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The parts added on 2026-12-01: a "～" that is not on every reply, and the
 * button under a notice that pauses the automatic replies for one person or
 * hands the conversation back. What a tap does is tested in
 * triage-pause.test.ts; how a turn uses these, in triage.test.ts.
 */

const { fakeRedis, mockPrisma } = vi.hoisted(() => {
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  };
  return {
    fakeRedis: {
      store,
      async set(key: string, value: string, ...args: (string | number)[]) {
        const exIndex = args.indexOf("EX");
        const ttl = exIndex === -1 ? null : Number(args[exIndex + 1]);
        if (args.includes("NX") && live(key)) return null;
        store.set(key, { value, expiresAt: ttl === null ? null : Date.now() + ttl * 1000 });
        return "OK";
      },
      async get(key: string) {
        return live(key)?.value ?? null;
      },
      async exists(key: string) {
        return live(key) ? 1 : 0;
      },
      async del(key: string) {
        return store.delete(key) ? 1 : 0;
      },
      async incr(key: string) {
        const next = Number(live(key)?.value ?? 0) + 1;
        store.set(key, { value: String(next), expiresAt: live(key)?.expiresAt ?? null });
        return next;
      },
    },
    mockPrisma: {
      instagramAccount: { findUnique: vi.fn() },
      triageLog: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    },
  };
});

vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => fakeRedis }));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));

import { PAUSE_SECONDS, VOICE_CYCLE } from "@/lib/triage/config";
import { claimHeldBack } from "@/lib/triage/held-back";
import {
  formatNotice,
  noticeKeyboard,
  notifyOwner,
  pauseButton,
  updateNotice,
} from "@/lib/triage/notify";
import { KEEPS_ALL, inHisVoice, voiceTurn, withoutTildes } from "@/lib/triage/reply-text";
import {
  getNoticeThread,
  handedOffRecently,
  isPaused,
  isQuietFor,
  markHandoff,
  markPaused,
  ownerRepliedRecently,
  recordEcho,
  resumeAutomatic,
  takeReplyNumber,
} from "@/lib/triage/state";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeEach(() => {
  fakeRedis.store.clear();
});

describe("a reply without its decorative ～", () => {
  it.each([
    // The replies of 2026-11-30, every one of which ended in one.
    ["好的哦，那就好～之後有任何問題都歡迎來問我~", "好的哦，那就好，之後有任何問題都歡迎來問我"],
    ["我有做過 Claude 6 個隱藏功能的教學哦，要的話我把連結傳給你～", "我有做過 Claude 6 個隱藏功能的教學哦，要的話我把連結傳給你"],
    // His own sentences.
    ["不用客氣~ 有問題都可以問我", "不用客氣，有問題都可以問我"],
    ["不用客氣~", "不用客氣"],
    ["這個要用電腦才能做哦，手機目前沒辦法～", "這個要用電腦才能做哦，手機目前沒辦法"],
    ["是的，這是 AI 自動回覆哦～你是想找本人嗎？", "是的，這是 AI 自動回覆哦，你是想找本人嗎？"],
    ["怎麼了嗎？是哪裡有問題呢～", "怎麼了嗎？是哪裡有問題呢"],
    // In front of punctuation that closes the phrase anyway.
    ["可以哦～！", "可以哦！"],
    ["好的～，那就這樣", "好的，那就這樣"],
    // Several in a row, and the other two characters people type for it.
    ["好喔～～～", "好喔"],
    ["沒問題〜", "沒問題"],
    // In front of a line break: the link under it is left alone.
    ["這是 Google 文件版，香港也打得開哦～\nhttps://docs.google.com/document/d/1AbC/edit", "這是 Google 文件版，香港也打得開哦\nhttps://docs.google.com/document/d/1AbC/edit"],
    ["照官方這頁裝就可以了哦～ code.claude.com/docs/en/setup", "照官方這頁裝就可以了哦，code.claude.com/docs/en/setup"],
  ])("%s", (before, after) => {
    expect(withoutTildes(before)).toBe(after);
  });

  // These mean something, and stay.
  it.each([
    "把檔案複製到 ~/.claude/skills/ 就可以了",
    "先跑 cp -R skills/. ~/.agents/skills/",
    "退回上一版：git reset HEAD~1",
    "大概等 3~5 分鐘",
    "一個月 10～20 美金",
    "大概 ~20 美金",
    "免費額度大約～50 次",
  ])("keeps the one in: %s", (text) => {
    expect(withoutTildes(text)).toBe(text);
  });

  it("takes the decoration and keeps the path in the same reply", () => {
    expect(withoutTildes("放到 ~/.claude/skills/ 就好了～")).toBe("放到 ~/.claude/skills/ 就好了");
  });

  it("leaves a reply that has none exactly as it is", () => {
    const text = "先執行 Set-ExecutionPolicy -Scope CurrentUser RemoteSigned，再重新安裝就可以了";
    expect(withoutTildes(text)).toBe(text);
  });
});

describe("which reply may keep what", () => {
  it("is decided by the number of the reply, counted per account", async () => {
    expect(await takeReplyNumber("ig_1")).toBe(1);
    expect(await takeReplyNumber("ig_1")).toBe(2);
    expect(await takeReplyNumber("ig_2")).toBe(1);
    expect(await takeReplyNumber("ig_1")).toBe(3);
  });

  it("gives the ～ to the first of every three, one 哦 to the second, neither to the third", () => {
    expect(VOICE_CYCLE).toBe(3);
    expect([1, 2, 3, 4, 5, 6].map((sent) => voiceTurn(sent, VOICE_CYCLE))).toEqual([
      { tildes: true, oh: false },
      { tildes: false, oh: true },
      { tildes: false, oh: false },
      { tildes: true, oh: false },
      { tildes: false, oh: true },
      { tildes: false, oh: false },
    ]);
  });
});

// 2026-12-01: a follower told the owner the replies read like a
// mainland-Chinese shop's customer service, and that in Taiwan one says "好的".
describe("a reply said the way the owner says things", () => {
  const PLAIN = { tildes: false, oh: false };
  const WITH_OH = { tildes: false, oh: true };
  const WITH_TILDES = { tildes: true, oh: false };

  // What went out that afternoon, and how it reads now.
  it.each([
    ["好的哦，明天試的時候有任何問題都歡迎來問我", "好的 明天試的時候有任何問題都歡迎來問我"],
    ["那就好哦，之後有任何問題都歡迎來問我", "那就好 之後有任何問題都歡迎來問我"],
    ["這些外掛要用電腦才能設定哦，手機目前沒辦法～", "這些外掛要用電腦才能設定 手機目前沒辦法"],
    ["被你發現了，這的確是 AI 自動回覆哦～你是想找本人嗎？", "被你發現了 這的確是 AI 自動回覆 你是想找本人嗎？"],
    [
      "不會同步哦，這些外掛是裝在你電腦上的 Claude Code 裡，只有在電腦上用 Claude Code 的時候才會有作用，手機的 Claude app 不會跟著有。",
      "不會同步 這些外掛是裝在你電腦上的 Claude Code 裡 只有在電腦上用 Claude Code 的時候才會有作用 手機的 Claude app 不會跟著有。",
    ],
  ])("%s", (written, sent) => {
    expect(inHisVoice(written, PLAIN)).toBe(sent);
  });

  it("never says 好的哦: it is 好的, whatever else the reply may keep", () => {
    for (const keeps of [PLAIN, WITH_OH, WITH_TILDES, KEEPS_ALL]) {
      expect(inHisVoice("好的哦", keeps)).toBe("好的");
      expect(inHisVoice("好的喔 那就這樣", keeps)).toBe("好的 那就這樣");
    }
  });

  it("puts a space where a comma stood, and never two", () => {
    expect(inHisVoice("沒關係，你是卡在哪一步呢？", PLAIN)).toBe("沒關係 你是卡在哪一步呢？");
    expect(inHisVoice("好的 ， 那就這樣", PLAIN)).toBe("好的 那就這樣");
    expect(inHisVoice("先這樣，", PLAIN)).toBe("先這樣");
  });

  it("leaves the comma that lists things, and everything in English", () => {
    expect(inHisVoice("像回 email、回訊息、寫報表，這些都可以自動化", PLAIN)).toBe(
      "像回 email、回訊息、寫報表 這些都可以自動化"
    );
    const english = "Sure, just follow step one, and you're set!";
    expect(inHisVoice(english, PLAIN)).toBe(english);
  });

  it("takes every 哦 and 喔 out of a reply that may keep none", () => {
    expect(inHisVoice("可以哦，照第一步做就好喔", PLAIN)).toBe("可以 照第一步做就好");
  });

  it("keeps one, the first, in the reply that may keep one", () => {
    expect(inHisVoice("可以哦，照第一步做就好哦", WITH_OH)).toBe("可以哦 照第一步做就好");
    expect(inHisVoice("不會不好意思啦，不用客氣～有問題都可以再問我哦", WITH_OH)).toBe(
      "不會不好意思啦 不用客氣 有問題都可以再問我哦"
    );
  });

  it("keeps the ～ in the reply that may keep it, and still no 哦", () => {
    expect(inHisVoice("好的哦，那就好～之後有任何問題都歡迎來問我哦", WITH_TILDES)).toBe(
      "好的 那就好～之後有任何問題都歡迎來問我"
    );
  });

  it("takes nothing but 好的哦 and the commas from a reply the owner reads first", () => {
    expect(inHisVoice("好的哦，可以哦～", KEEPS_ALL)).toBe("好的 可以哦～");
  });

  it("leaves the link under a line where it is", () => {
    expect(
      inHisVoice(
        "這是 Google 文件版，香港也打得開哦～\nhttps://docs.google.com/document/d/1AbC/edit",
        PLAIN
      )
    ).toBe("這是 Google 文件版 香港也打得開\nhttps://docs.google.com/document/d/1AbC/edit");
  });

  it("never touches a command, a path or a range", () => {
    expect(
      inHisVoice("把它放到 ~/.claude/skills/，再跑 npm install -g omniroute，大概等 3~5 分鐘", PLAIN)
    ).toBe("把它放到 ~/.claude/skills/ 再跑 npm install -g omniroute 大概等 3~5 分鐘");
  });

  it("leaves a reply that already sounds like him exactly as it is", () => {
    for (const line of ["好的 如果有任何問題都歡迎來問我", "不用客氣", "請問你是哪一步卡住了呢？可以截圖給我看嘛？"]) {
      expect(inHisVoice(line, PLAIN)).toBe(line);
    }
  });
});

describe("pausing the automatic replies for one person", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T02:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds until it is taken back, per conversation", async () => {
    expect(await isPaused("ig_1", "user_1")).toBe(false);
    await markPaused("ig_1", "user_1");
    expect(await isPaused("ig_1", "user_1")).toBe(true);
    expect(await isPaused("ig_1", "user_2")).toBe(false);
    expect(await isPaused("ig_2", "user_1")).toBe(false);
    // Long enough to mean "until I say so".
    expect(PAUSE_SECONDS).toBe(30 * 24 * 60 * 60);
    vi.advanceTimersByTime(29 * DAY);
    expect(await isPaused("ig_1", "user_1")).toBe(true);
    vi.advanceTimersByTime(2 * DAY);
    expect(await isPaused("ig_1", "user_1")).toBe(false);
  });

  it("is one of three reasons the automatic replies are quiet for someone", async () => {
    expect(await isQuietFor("ig_1", "user_1")).toBe(false);
    await markPaused("ig_1", "user_1");
    expect(await isQuietFor("ig_1", "user_1")).toBe(true);
    // The owner typed a reply by hand.
    await recordEcho("ig_1", "user_2");
    expect(await isQuietFor("ig_1", "user_2")).toBe(true);
    // The person asked for the owner.
    await markHandoff("ig_1", "user_3");
    expect(await isQuietFor("ig_1", "user_3")).toBe(true);
    expect(await isQuietFor("ig_1", "user_4")).toBe(false);
  });

  describe("handing the conversation back", () => {
    it("takes every reason to stay quiet away", async () => {
      await markPaused("ig_1", "user_1");
      await recordEcho("ig_1", "user_1");
      await markHandoff("ig_1", "user_1");
      await resumeAutomatic("ig_1", "user_1");

      expect(await isPaused("ig_1", "user_1")).toBe(false);
      expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
      expect(await handedOffRecently("ig_1", "user_1")).toBe(false);
      expect(await isQuietFor("ig_1", "user_1")).toBe(false);
    });

    it("says when the owner last replied to them by hand, if he did", async () => {
      await recordEcho("ig_1", "user_1");
      const repliedAt = Date.now();
      vi.advanceTimersByTime(2 * HOUR);
      expect(await resumeAutomatic("ig_1", "user_1")).toBe(repliedAt);
      // Paused from the notice, never answered by hand: nothing on record.
      await markPaused("ig_1", "user_2");
      expect(await resumeAutomatic("ig_1", "user_2")).toBeNull();
    });

    it("leaves everybody else as they were", async () => {
      await markPaused("ig_1", "user_1");
      await markPaused("ig_1", "user_2");
      await resumeAutomatic("ig_1", "user_1");
      expect(await isPaused("ig_1", "user_2")).toBe(true);
    });
  });
});

describe("the pause button under a notice", () => {
  const LOG = "clogaaaaaaaaaaaaaaaaaaaa1";
  const DRAFT_LOG = "clogaaaaaaaaaaaaaaaaaaaa2";
  const fetchMock = vi.fn();
  let nextMessageId = 100;

  const calls = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      String(url).split("/").pop() as string,
      JSON.parse(init.body),
    ]) as [string, Record<string, unknown>][];
  const lastBody = () => calls().at(-1)![1];
  const PAUSE = { text: "暫停 AI 回覆", callback_data: `t:p:${LOG}` };
  const RESUME = { text: "繼續 AI 回覆", callback_data: `t:r:${LOG}` };

  const notice = (over: Record<string, unknown> = {}) => ({
    instagramAccountId: "ig_1",
    senderId: "user_1",
    senderName: "fan",
    messageText: "裝好之後要怎麼確認",
    reason: "r",
    logId: LOG,
    ...over,
  });

  beforeEach(() => {
    fetchMock.mockReset();
    nextMessageId = 100;
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).endsWith("/sendMessage")
          ? { ok: true, result: { message_id: nextMessageId++ } }
          : { ok: true, result: true },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TRIAGE_TELEGRAM_BOT_TOKEN", "123456:SECRET-TOKEN");
    vi.stubEnv("TRIAGE_TELEGRAM_CHAT_ID", "987");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T02:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("says pause while the automatic replies look after the person, resume while they do not", () => {
    expect(pauseButton(LOG, false)).toEqual(PAUSE);
    expect(pauseButton(LOG, true)).toEqual(RESUME);
  });

  it("sits under the draft's buttons when a draft is waiting", () => {
    expect(noticeKeyboard({ logId: DRAFT_LOG }, { logId: LOG, quiet: false })).toEqual({
      inline_keyboard: [
        [
          { text: "送出", callback_data: `t:s:${DRAFT_LOG}` },
          { text: "修改", callback_data: `t:e:${DRAFT_LOG}` },
          { text: "不用回", callback_data: `t:x:${DRAFT_LOG}` },
        ],
        [PAUSE],
      ],
    });
    expect(
      noticeKeyboard({ logId: DRAFT_LOG, stage: "confirm" }, { logId: LOG, quiet: true })
        ?.inline_keyboard
    ).toEqual([
      [
        { text: "✅ 確定送出", callback_data: `t:y:${DRAFT_LOG}` },
        { text: "取消", callback_data: `t:n:${DRAFT_LOG}` },
      ],
      [RESUME],
    ]);
  });

  it("is all there is under a notice with no draft, and nothing when the person is not known", () => {
    expect(noticeKeyboard(null, { logId: LOG, quiet: false })).toEqual({ inline_keyboard: [[PAUSE]] });
    expect(noticeKeyboard(null, null)).toBeNull();
  });

  it("is put under every notice that knows which message it is about", async () => {
    await notifyOwner(notice({ handled: { kind: "auto", text: "照第一步做就可以了" } }));

    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[PAUSE]] });
    expect((await getNoticeThread("ig_1", "user_1"))?.logId).toBe(LOG);
  });

  it("offers to hand the conversation back when the owner is answering by hand", async () => {
    await recordEcho("ig_1", "user_1");
    await notifyOwner(notice());
    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[RESUME]] });
  });

  it("offers the same for someone he paused, or who asked for him", async () => {
    await markPaused("ig_1", "user_1");
    await notifyOwner(notice());
    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[RESUME]] });

    await markHandoff("ig_1", "user_2");
    await notifyOwner(notice({ senderId: "user_2" }));
    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[RESUME]] });
  });

  it("stays under the notice when a line is added to it", async () => {
    await notifyOwner(notice());
    await notifyOwner(notice({ messageText: "還有一個問題", logId: "clogaaaaaaaaaaaaaaaaaaaa3" }));

    const [method, body] = calls().at(-1)!;
    expect(method).toBe("editMessageText");
    // It points at the newest message of the person.
    expect(body.reply_markup).toEqual({
      inline_keyboard: [[{ text: "暫停 AI 回覆", callback_data: "t:p:clogaaaaaaaaaaaaaaaaaaaa3" }]],
    });
  });

  it("keeps the message it knew when a later notice names none", async () => {
    await notifyOwner(notice());
    await notifyOwner(notice({ messageText: "還有一個問題", logId: undefined }));
    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[PAUSE]] });
  });

  it("comes with a draft's buttons, under them", async () => {
    await notifyOwner(
      notice({ draft: { logId: DRAFT_LOG, text: "可以呀", at: Date.now() }, logId: DRAFT_LOG })
    );
    const rows = (lastBody().reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard;
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([{ text: "暫停 AI 回覆", callback_data: `t:p:${DRAFT_LOG}` }]);
  });

  // The notice matters more than its button.
  it("is left off, and the notice still sent, when Telegram will not take it with one", async () => {
    fetchMock.mockImplementation(async (url: string, init: { body: string }) => {
      const refused = "reply_markup" in JSON.parse(init.body);
      return {
        ok: !refused,
        status: refused ? 400 : 200,
        json: async () =>
          String(url).endsWith("/sendMessage")
            ? { ok: true, result: { message_id: nextMessageId++ } }
            : { ok: true, result: true },
      };
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await notifyOwner(notice({ handled: { kind: "auto", text: "照第一步做就可以了" } }))).toBe(true);
    const bodies = calls().map(([, body]) => body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("reply_markup");
    // Still without a sound: it only tells.
    expect(bodies[1]).toMatchObject({ disable_notification: true });
    expect(bodies[1].text).toContain("AI 已回「照第一步做就可以了」");
    errors.mockRestore();
  });

  it("is not put under a notice that does not say which message it is about", async () => {
    await notifyOwner(notice({ logId: undefined }));
    expect(lastBody()).not.toHaveProperty("reply_markup");
  });

  it("is drawn again, as things stand, when the notice is redrawn", async () => {
    await notifyOwner(notice());
    await markPaused("ig_1", "user_1");
    fetchMock.mockClear();

    await updateNotice("ig_1", "user_1", (thread) => ({
      ...thread,
      lines: [...thread.lines, { at: Date.now(), text: "", kind: "paused" as const }],
    }));
    expect(lastBody().reply_markup).toEqual({ inline_keyboard: [[RESUME]] });
    expect(lastBody().text).toContain("⏸ 你按了暫停：AI 先不回這個人");
  });

  describe("what a tap writes into the notice", () => {
    const at = Date.parse("2026-12-01T02:00:00Z");
    const sender = { senderName: "fan", senderId: "user_1" };

    it("is a line of its own, with the time", () => {
      const text = formatNotice(sender, [
        { at, text: "裝好之後要怎麼確認" },
        { at, text: "", kind: "paused" },
        { at: at + 60_000, text: "", kind: "resumed" },
      ]);
      expect(text).toContain("10:00 ⏸ 你按了暫停：AI 先不回這個人");
      expect(text).toContain("10:01 ▶️ 你按了繼續：交還給 AI");
    });

    // A tap is not part of the conversation: the headline goes by what came before it.
    it("does not change what the notice says about the conversation", () => {
      const handled = [
        { at, text: "裝好之後要怎麼確認" },
        { at, text: "照第一步做就可以了", kind: "auto" as const },
      ];
      expect(formatNotice(sender, handled).split("\n")[0]).toBe("IG 私訊 AI 已處理：fan");
      expect(
        formatNotice(sender, [...handled, { at, text: "", kind: "paused" }]).split("\n")[0]
      ).toBe("IG 私訊 AI 已處理：fan");
      expect(
        formatNotice(sender, [{ at, text: "想找你合作" }, { at, text: "", kind: "resumed" }]).split(
          "\n"
        )[0]
      ).toBe("IG 私訊需要你回：fan");
    });
  });
});

describe("what a person wrote while the automatic replies were held back", () => {
  const NOW = Date.parse("2026-12-01T02:00:00Z");
  const target = { instagramAccountId: "ig_1", senderId: "user_1" };
  const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);
  /** Newest first, as the query asks for them. */
  const logged = (...rows: { id: string; action: string }[]) =>
    mockPrisma.triageLog.findMany.mockResolvedValue([...rows].reverse());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    mockPrisma.instagramAccount.findUnique.mockResolvedValue({ id: "acct_row" });
    mockPrisma.triageLog.findFirst.mockResolvedValue(null);
    mockPrisma.triageLog.findMany.mockResolvedValue([]);
    mockPrisma.triageLog.updateMany.mockImplementation(
      async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is taken, oldest first, and set waiting for its turn", async () => {
    logged(
      { id: "a", action: "SKIPPED_OWNER_ACTIVE" },
      { id: "b", action: "SKIPPED_OWNER_ACTIVE" }
    );
    expect(await claimHeldBack(target, null)).toEqual(["a", "b"]);
    expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["a", "b"] }, action: { in: ["SKIPPED_OWNER_ACTIVE", "MERGED"] } },
      data: { category: "pending", action: "PENDING", replyText: null, reason: null },
    });
  });

  it("is looked for in this person's rows only, newest first", async () => {
    await claimHeldBack(target, null);
    const { where, orderBy, take } = mockPrisma.triageLog.findMany.mock.calls[0][0];
    expect(where).toMatchObject({ instagramAccountId: "acct_row", senderId: "user_1" });
    expect(orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(take).toBe(30);
  });

  // Several messages answered as one are logged as MERGED rows in front of
  // the row that carries the outcome.
  it("includes the messages that were merged into a held-back turn", async () => {
    logged(
      { id: "a", action: "MERGED" },
      { id: "b", action: "MERGED" },
      { id: "c", action: "SKIPPED_OWNER_ACTIVE" }
    );
    expect(await claimHeldBack(target, null)).toEqual(["a", "b", "c"]);
  });

  it("leaves what the model already looked at and gave to the owner", async () => {
    logged(
      { id: "a", action: "MERGED" },
      { id: "b", action: "ESCALATED" },
      { id: "c", action: "IGNORED" },
      { id: "d", action: "SKIPPED_OWNER_ACTIVE" }
    );
    expect(await claimHeldBack(target, null)).toEqual(["d"]);
  });

  it("is nothing when there is nothing held back", async () => {
    logged({ id: "a", action: "ESCALATED" }, { id: "b", action: "MERGED" });
    expect(await claimHeldBack(target, null)).toEqual([]);
    expect(mockPrisma.triageLog.updateMany).not.toHaveBeenCalled();
  });

  describe("only what nobody has answered yet", () => {
    const after = () =>
      (mockPrisma.triageLog.findMany.mock.calls[0][0].where.createdAt.gt as Date).getTime();

    it("goes no further back than Instagram lets a reply go: a day", async () => {
      await claimHeldBack(target, null);
      expect(after()).toBe(NOW - DAY);
    });

    it("starts after the owner's last hand-typed reply", async () => {
      await claimHeldBack(target, NOW - 2 * HOUR);
      expect(after()).toBe(NOW - 2 * HOUR);
    });

    it("starts after the last message of theirs that got a reply from here", async () => {
      mockPrisma.triageLog.findFirst.mockResolvedValue({ createdAt: minutesAgo(30) });
      await claimHeldBack(target, NOW - 2 * HOUR);

      expect(after()).toBe(NOW - 30 * 60_000);
      expect(mockPrisma.triageLog.findFirst.mock.calls[0][0]).toMatchObject({
        where: {
          instagramAccountId: "acct_row",
          senderId: "user_1",
          action: { in: ["REPLIED", "SENT_BY_OWNER"] },
        },
        orderBy: { createdAt: "desc" },
      });
    });

    it("ignores a hand-typed reply older than the day", async () => {
      await claimHeldBack(target, NOW - 3 * DAY);
      expect(after()).toBe(NOW - DAY);
    });
  });

  // Two taps: the second finds nothing left to take.
  it("can be taken once", async () => {
    logged({ id: "a", action: "SKIPPED_OWNER_ACTIVE" });
    mockPrisma.triageLog.updateMany.mockResolvedValue({ count: 0 });
    expect(await claimHeldBack(target, null)).toEqual([]);
  });

  it("is nothing for an account it does not know, and never throws", async () => {
    mockPrisma.instagramAccount.findUnique.mockResolvedValue(null);
    expect(await claimHeldBack(target, null)).toEqual([]);

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPrisma.instagramAccount.findUnique.mockRejectedValue(new Error("db down"));
    expect(await claimHeldBack(target, null)).toEqual([]);
    errors.mockRestore();
  });
});
