import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "暫停 AI 回覆" and "繼續 AI 回覆" under a notice (2026-12-01), exercised
 * against stand-ins: an in-memory Redis, a recorded Telegram, and a log table
 * that knows which person a row belongs to. Which messages a hand-back takes
 * is tested in triage-1201.test.ts; here it is given.
 */

type Row = { id: string; senderId: string; instagramAccount: { instagramId: string } };

const { fakeRedis, table, mockPrisma, mockClaimHeldBack, mockQueueAdd, mockSendDirectMessage } =
  vi.hoisted(() => {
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
    const fakeRedis = {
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
    };
    const table: { rows: Row[] } = { rows: [] };
    const mockPrisma = {
      triageLog: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          const row = table.rows.find((r) => r.id === where.id);
          return row ? { ...row } : null;
        }),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    return {
      fakeRedis,
      table,
      mockPrisma,
      mockClaimHeldBack: vi.fn(),
      mockQueueAdd: vi.fn(),
      mockSendDirectMessage: vi.fn(),
    };
  });

vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => fakeRedis,
  getDMQueue: () => ({ add: mockQueueAdd }),
  TRIAGE_JOB_NAME: "process-triage",
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/client", () => ({ sendDirectMessage: mockSendDirectMessage }));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (t: string) => `plain:${t}` }));
vi.mock("@/lib/triage/held-back", () => ({ claimHeldBack: mockClaimHeldBack }));

import { notifyOwner } from "@/lib/triage/notify";
import { handleTelegramUpdate } from "@/lib/triage/owner-actions";
import {
  getNoticeThread,
  handedOffRecently,
  isPaused,
  isQuietFor,
  markHandoff,
  markPaused,
  ownerRepliedRecently,
  recordEcho,
} from "@/lib/triage/state";

const TOKEN = "123456:SECRET-TOKEN";
const CHAT = 987;
const HOUR = 60 * 60 * 1000;
const LOG = "clogaaaaaaaaaaaaaaaaaaaa1";
const DRAFT_LOG = "clogaaaaaaaaaaaaaaaaaaaa2";
/** The Telegram message id of the first notice sent in a test. */
const NOTICE = 100;
const PAUSE = { text: "暫停 AI 回覆", callback_data: `t:p:${LOG}` };
const RESUME = { text: "繼續 AI 回覆", callback_data: `t:r:${LOG}` };

describe("the pause button under a notice", () => {
  const fetchMock = vi.fn();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  let nextMessageId = NOTICE;
  let nextQueryId = 1;

  const calls = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      String(url).split("/").pop() as string,
      JSON.parse(init.body),
    ]) as [string, Record<string, unknown>][];
  const only = (method: string) => calls().filter(([m]) => m === method).map(([, body]) => body);
  const answers = () => only("answerCallbackQuery");
  const redrawn = () => only("editMessageText").at(-1);
  const keyboard = (body: Record<string, unknown> | undefined) =>
    (body?.reply_markup as { inline_keyboard: unknown[][] } | undefined)?.inline_keyboard;

  /** A message the model answered, with its notice in the chat. */
  async function handled(over: { senderId?: string; logId?: string } = {}) {
    const row = {
      id: over.logId ?? LOG,
      senderId: over.senderId ?? "user_1",
      instagramAccount: { instagramId: "ig_1" },
    };
    table.rows.push(row);
    await notifyOwner({
      instagramAccountId: "ig_1",
      senderId: row.senderId,
      senderName: "fan",
      messageText: "裝好之後要怎麼確認",
      reason: "r",
      logId: row.id,
      handled: { kind: "auto", text: "照第一步做就可以了" },
    });
    fetchMock.mockClear();
    return row;
  }

  const tap = (
    op: string,
    logId = LOG,
    over: { chat?: number; messageId?: number; late?: boolean } = {}
  ) =>
    handleTelegramUpdate(
      {
        update_id: nextQueryId,
        callback_query: {
          id: `q${nextQueryId++}`,
          data: `t:${op}:${logId}`,
          message: { message_id: over.messageId ?? NOTICE, chat: { id: over.chat ?? CHAT } },
        },
      },
      { late: over.late }
    );

  beforeEach(() => {
    fakeRedis.store.clear();
    table.rows = [];
    fetchMock.mockReset();
    errorSpy.mockClear();
    mockPrisma.triageLog.findUnique.mockClear();
    mockPrisma.triageLog.updateMany.mockClear();
    mockClaimHeldBack.mockReset();
    mockClaimHeldBack.mockResolvedValue([]);
    mockQueueAdd.mockReset();
    mockQueueAdd.mockResolvedValue({});
    mockSendDirectMessage.mockReset();
    nextMessageId = NOTICE;
    nextQueryId = 1;
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).endsWith("/sendMessage")
          ? { ok: true, result: { message_id: nextMessageId++ } }
          : { ok: true, result: true },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TRIAGE_TELEGRAM_BOT_TOKEN", TOKEN);
    vi.stubEnv("TRIAGE_TELEGRAM_CHAT_ID", String(CHAT));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T02:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  describe("暫停 AI 回覆", () => {
    it("stops the automatic replies for that person, and for nobody else", async () => {
      await handled();
      await tap("p");

      expect(await isPaused("ig_1", "user_1")).toBe(true);
      expect(await isPaused("ig_1", "user_2")).toBe(false);
    });

    it("writes the tap into the notice and turns the button over", async () => {
      await handled();
      await tap("p");

      const body = redrawn();
      expect(body).toMatchObject({ chat_id: String(CHAT), message_id: NOTICE });
      expect(body?.text).toContain("10:00 ⏸ 你按了暫停：AI 先不回這個人");
      expect(keyboard(body)).toEqual([[RESUME]]);
      expect((await getNoticeThread("ig_1", "user_1"))?.lines.at(-1)).toMatchObject({
        kind: "paused",
      });
    });

    it("tells the owner what it did, in a word", async () => {
      await handled();
      await tap("p");
      expect(answers()).toEqual([
        {
          callback_query_id: "q1",
          text: "已暫停：AI 先不回這個人。要恢復就按「繼續 AI 回覆」。",
        },
      ]);
    });

    it("sends the person nothing, and answers nothing of theirs", async () => {
      await handled();
      await tap("p");
      expect(mockSendDirectMessage).not.toHaveBeenCalled();
      expect(mockClaimHeldBack).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
    });

    // Pausing sends nobody anything, so a tap that waited is still acted on.
    it("is acted on even when the tap arrives late", async () => {
      await handled();
      await tap("p", LOG, { late: true });
      expect(await isPaused("ig_1", "user_1")).toBe(true);
    });

    it("turns the tapped button over where it stands when the notice has aged out", async () => {
      await handled();
      vi.advanceTimersByTime(25 * HOUR);
      await tap("p");

      expect(await isPaused("ig_1", "user_1")).toBe(true);
      expect(only("editMessageText")).toEqual([]);
      expect(only("editMessageReplyMarkup")).toEqual([
        { chat_id: String(CHAT), message_id: NOTICE, reply_markup: { inline_keyboard: [[RESUME]] } },
      ]);
    });
  });

  describe("繼續 AI 回覆", () => {
    it("takes every reason to stay quiet away", async () => {
      await handled();
      await markPaused("ig_1", "user_1");
      await recordEcho("ig_1", "user_1");
      await markHandoff("ig_1", "user_1");
      await tap("r");

      expect(await isPaused("ig_1", "user_1")).toBe(false);
      expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
      expect(await handedOffRecently("ig_1", "user_1")).toBe(false);
      expect(await isQuietFor("ig_1", "user_1")).toBe(false);
    });

    // The owner answered someone by hand two days ago, in the test of this
    // feature's reason for being, and then wanted the model to carry on.
    it("hands back a conversation the owner was answering by hand, saying when he last did", async () => {
      await handled();
      await recordEcho("ig_1", "user_1");
      const repliedAt = Date.now();
      vi.advanceTimersByTime(2 * HOUR);
      await tap("r");

      expect(mockClaimHeldBack).toHaveBeenCalledWith(
        { instagramAccountId: "ig_1", senderId: "user_1" },
        repliedAt
      );
    });

    it("has the worker answer, now and as one turn, what nobody has answered", async () => {
      await handled();
      await markPaused("ig_1", "user_1");
      mockClaimHeldBack.mockResolvedValue(["row_a", "row_b"]);
      await tap("r");

      expect(mockQueueAdd).toHaveBeenCalledTimes(1);
      expect(mockQueueAdd).toHaveBeenCalledWith(
        "process-triage",
        { instagramAccountId: "ig_1", logId: "row_b", heldBack: ["row_a", "row_b"] },
        { jobId: "triage_back_row_b", attempts: 1 }
      );
      expect(answers()).toEqual([
        { callback_query_id: "q1", text: "已交還給 AI，它現在會回他還沒人回的 2 則訊息。" },
      ]);
    });

    it("says so when there is nothing left to answer", async () => {
      await handled();
      await markPaused("ig_1", "user_1");
      await tap("r");

      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(answers()).toEqual([
        {
          callback_query_id: "q1",
          text: "已交還給 AI。他沒有還沒回的訊息，之後他再傳，AI 就會回。",
        },
      ]);
    });

    it("writes the tap into the notice and turns the button over", async () => {
      await handled();
      await markPaused("ig_1", "user_1");
      await tap("r");

      const body = redrawn();
      expect(body?.text).toContain("10:00 ▶️ 你按了繼續：交還給 AI");
      expect(keyboard(body)).toEqual([[PAUSE]]);
    });

    it("sends the person nothing itself: the answer is the worker's turn to write", async () => {
      await handled();
      mockClaimHeldBack.mockResolvedValue(["row_a"]);
      await tap("r");
      expect(mockSendDirectMessage).not.toHaveBeenCalled();
    });

    // It makes the model answer a real person at once.
    it("is not acted on when the tap arrives late: the owner is asked to tap again", async () => {
      await handled();
      await markPaused("ig_1", "user_1");
      await tap("r", LOG, { late: true });

      expect(await isPaused("ig_1", "user_1")).toBe(true);
      expect(mockClaimHeldBack).not.toHaveBeenCalled();
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(answers()).toEqual([
        {
          callback_query_id: "q1",
          text: "系統剛重新啟動，為了避免誤發，請再按一次「繼續 AI 回覆」。",
          show_alert: true,
        },
      ]);
    });

    describe("when the answering cannot be arranged", () => {
      beforeEach(() => {
        mockClaimHeldBack.mockResolvedValue(["row_a", "row_b"]);
        mockQueueAdd.mockRejectedValue(new Error("redis down"));
      });

      it("puts the messages back as they were, so none waits for a turn that will not come", async () => {
        await handled();
        await tap("r");
        expect(mockPrisma.triageLog.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ["row_a", "row_b"] }, action: "PENDING" },
          data: expect.objectContaining({ action: "SKIPPED_OWNER_ACTIVE" }),
        });
      });

      it("tells the owner to answer them himself, and still hands the conversation back", async () => {
        await handled();
        await markPaused("ig_1", "user_1");
        await tap("r");

        expect(await isPaused("ig_1", "user_1")).toBe(false);
        expect(answers()).toEqual([
          {
            callback_query_id: "q1",
            text: "已交還給 AI，可是他之前那幾則沒辦法馬上補回，請你直接到 IG 回他。",
            show_alert: true,
          },
        ]);
        expect(errorSpy).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("whose button it is", () => {
    it("is about the person the row belongs to, whichever notice was tapped", async () => {
      await handled();
      await handled({ senderId: "user_2", logId: "clogbbbbbbbbbbbbbbbbbbbb1" });
      await tap("p", "clogbbbbbbbbbbbbbbbbbbbb1", { messageId: NOTICE + 1 });

      expect(await isPaused("ig_1", "user_2")).toBe(true);
      expect(await isPaused("ig_1", "user_1")).toBe(false);
    });

    it("does nothing for a tap from any other chat", async () => {
      await handled();
      await tap("p", LOG, { chat: 555 });

      expect(await isPaused("ig_1", "user_1")).toBe(false);
      expect(calls()).toEqual([]);
    });

    it("changes nothing when the row is not on record, and says so", async () => {
      await tap("p", "clogzzzzzzzzzzzzzzzzzzzz9");

      expect(fakeRedis.store.size).toBe(0);
      expect(answers()).toEqual([
        { callback_query_id: "q1", text: "找不到這則訊息的紀錄了，沒有變更。", show_alert: true },
      ]);
    });

    it("never throws, and names no secret, when Telegram is unreachable", async () => {
      await handled();
      fetchMock.mockRejectedValue(new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/x`));
      await expect(tap("p")).resolves.toBeUndefined();
      for (const call of errorSpy.mock.calls) expect(String(call[0])).not.toContain(TOKEN);
    });
  });

  describe("next to a draft", () => {
    const DRAFT = "可以呀～你是想合作哪一種形式呢？";

    async function withDraft() {
      table.rows.push({
        id: DRAFT_LOG,
        senderId: "user_1",
        instagramAccount: { instagramId: "ig_1" },
      });
      mockPrisma.triageLog.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === DRAFT_LOG
          ? {
              id: DRAFT_LOG,
              action: "ESCALATED",
              replyText: DRAFT,
              senderId: "user_1",
              instagramAccount: { instagramId: "ig_1" },
            }
          : null
      );
      await notifyOwner({
        instagramAccountId: "ig_1",
        senderId: "user_1",
        senderName: "fan",
        messageText: "想找你合作",
        reason: "r",
        logId: DRAFT_LOG,
        draft: { logId: DRAFT_LOG, text: DRAFT, at: Date.now() },
      });
      fetchMock.mockClear();
    }

    it("stays under the draft's buttons while the owner is asked to confirm", async () => {
      await withDraft();
      await tap("s", DRAFT_LOG);

      const rows = keyboard(only("editMessageReplyMarkup").at(-1));
      expect(rows).toEqual([
        [
          { text: "✅ 確定送出", callback_data: `t:y:${DRAFT_LOG}` },
          { text: "取消", callback_data: `t:n:${DRAFT_LOG}` },
        ],
        [{ text: "暫停 AI 回覆", callback_data: `t:p:${DRAFT_LOG}` }],
      ]);
    });

    it("stays when he takes the confirmation back", async () => {
      await withDraft();
      await tap("n", DRAFT_LOG);

      const rows = keyboard(only("editMessageReplyMarkup").at(-1));
      expect(rows).toHaveLength(2);
      expect(rows?.[1]).toEqual([{ text: "暫停 AI 回覆", callback_data: `t:p:${DRAFT_LOG}` }]);
    });

    it("leaves the draft waiting when the person is paused", async () => {
      await withDraft();
      await tap("p", DRAFT_LOG);

      const rows = keyboard(redrawn());
      expect(rows).toHaveLength(2);
      expect(rows?.[1]).toEqual([{ text: "繼續 AI 回覆", callback_data: `t:r:${DRAFT_LOG}` }]);
      expect(redrawn()?.text).toContain(`草稿：${DRAFT}`);
    });
  });
});
