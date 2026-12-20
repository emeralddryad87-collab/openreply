import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory stand-in for the Redis commands used, with real NX and expiry. */
const { fakeRedis } = vi.hoisted(() => {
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
        store.set(key, {
          value,
          expiresAt: ttl === null ? null : Date.now() + ttl * 1000,
        });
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
    },
  };
});

vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => fakeRedis }));

import { isNotifyConfigured } from "@/lib/triage/config";
import { draftKeyboard, formatNotice, notifyOwner, updateNotice } from "@/lib/triage/notify";

const TOKEN = "123456:SECRET-TOKEN";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const notice = (messageText: string, senderId = "user_1", senderName = "fan") => ({
  instagramAccountId: "ig_1",
  senderId,
  senderName,
  messageText,
  reason: "這行不該出現在通知裡",
});

describe("notifyOwner", () => {
  const fetchMock = vi.fn();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  let nextMessageId = 100;

  /** Every Telegram call so far, as [method, body]. */
  const calls = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      String(url).split("/").pop() as string,
      JSON.parse(init.body),
    ]);
  const methods = () => calls().map(([method]) => method);
  const lastText = () => calls().filter(([m]) => m !== "deleteMessage").at(-1)?.[1].text as string;

  /** The notice as it was last sent or redrawn, whatever was pinned after it. */
  const lastSent = () =>
    calls().filter(([m]) => m === "sendMessage" || m === "editMessageText").at(-1)?.[1].text as string;

  function telegramAccepts() {
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).endsWith("/sendMessage")
          ? { ok: true, result: { message_id: nextMessageId++ } }
          : { ok: true, result: true },
    }));
  }

  function configureTelegram() {
    vi.stubEnv("TRIAGE_TELEGRAM_BOT_TOKEN", TOKEN);
    vi.stubEnv("TRIAGE_TELEGRAM_CHAT_ID", "987");
  }

  beforeEach(() => {
    fakeRedis.store.clear();
    fetchMock.mockReset();
    errorSpy.mockClear();
    nextMessageId = 100;
    telegramAccepts();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    // 15:53 on the owner's clock (UTC+8).
    vi.setSystemTime(new Date("2026-11-21T07:53:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does nothing when no channel is configured", async () => {
    expect(isNotifyConfigured()).toBe(false);
    expect(await notifyOwner(notice("想找你合作"))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("needs both Telegram values before using Telegram", async () => {
    vi.stubEnv("TRIAGE_TELEGRAM_BOT_TOKEN", TOKEN);
    expect(isNotifyConfigured()).toBe(false);
    expect(await notifyOwner(notice("想找你合作"))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // His wish of 2026-12-20: someone asking about his paid service must not be
  // lost among the people asking about a tutorial.
  describe("on Telegram: a client's notice stands out", () => {
    beforeEach(configureTelegram);
    const client = (text: string, senderId = "user_1") => ({ ...notice(text, senderId), client: true });
    const pins = () => calls().filter(([m]) => m === "pinChatMessage" || m === "unpinChatMessage");

    it("opens with the red line and the name, ends in the tag, and is pinned", async () => {
      expect(await notifyOwner(client("有一對一的課程嗎"))).toBe(true);

      expect(lastSent()).toBe(
        [
          "🔴🔴🔴 客戶詢問：fan 🔴🔴🔴",
          "IG 私訊需要你回",
          "15:53「有一對一的課程嗎」",
          "https://www.instagram.com/fan/",
          "#客戶",
        ].join("\n")
      );
      expect(pins()).toEqual([
        ["pinChatMessage", { chat_id: "987", message_id: 100, disable_notification: true }],
      ]);
    });

    it("leaves everyone else's notice as it was, and pins nothing", async () => {
      await notifyOwner(notice("這一步要怎麼做"));

      expect(lastSent()).not.toContain("客戶");
      expect(pins()).toEqual([]);
    });

    it("rings for the first word from a new client, though the model answered it", async () => {
      const handled = { kind: "auto" as const, text: "好的" };
      await notifyOwner({ ...notice("謝謝"), handled });
      await notifyOwner({ ...client("你們公司可以幫我們做什麼"), handled });
      await notifyOwner({ ...client("我做餐飲"), handled });

      const sends = calls().filter(([m]) => m === "sendMessage");
      expect(sends[0][1].disable_notification).toBe(true);
      expect(sends[1][1].disable_notification).toBeUndefined();
      // Within half an hour of the ring the next line is added quietly.
      expect(sends).toHaveLength(2);
      expect(methods().at(-1)).toBe("editMessageText");
    });

    it("stays marked for what the person writes next, and is pinned once", async () => {
      await notifyOwner(client("有一對一的課程嗎"));
      await notifyOwner(notice("我做餐飲"));

      expect(lastSent()).toContain("🔴🔴🔴 客戶詢問：fan 🔴🔴🔴");
      expect(pins()).toHaveLength(1);
    });

    it("pins the fresh copy when the notice is sent again", async () => {
      await notifyOwner(client("有一對一的課程嗎"));
      vi.advanceTimersByTime(40 * MINUTE);
      await notifyOwner(notice("我做餐飲"));

      // The old copy is deleted, and its pin went with it: nothing to unpin.
      expect(pins().map(([m, body]) => [m, body.message_id])).toEqual([
        ["pinChatMessage", 100],
        ["pinChatMessage", 101],
      ]);
    });

    it("keeps one pin per person: the next day's notice takes the place of the last", async () => {
      await notifyOwner(client("有一對一的課程嗎"));
      vi.advanceTimersByTime(25 * HOUR);
      await notifyOwner(notice("我想好了"));

      expect(lastSent()).toContain("客戶詢問");
      expect(pins().map(([m, body]) => [m, body.message_id])).toEqual([
        ["pinChatMessage", 100],
        ["pinChatMessage", 101],
        ["unpinChatMessage", 100],
      ]);
    });

    it("is an ordinary notice again two weeks after they last asked", async () => {
      await notifyOwner(client("有一對一的課程嗎"));
      vi.advanceTimersByTime(15 * 24 * HOUR);
      await notifyOwner(notice("連結打不開"));

      expect(lastSent()).not.toContain("客戶");
    });

    it("is delivered even when Telegram will not pin it, and tries again next time", async () => {
      let refuse = true;
      fetchMock.mockImplementation(async (url: string) =>
        refuse && String(url).endsWith("/pinChatMessage")
          ? { ok: false, status: 400 }
          : { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 100 } }) }
      );
      expect(await notifyOwner(client("有一對一的課程嗎"))).toBe(true);
      refuse = false;
      expect(await notifyOwner(client("我做餐飲"))).toBe(true);

      expect(pins()).toHaveLength(2);
    });

    it("still looks like a client's after the owner acted on it", async () => {
      await notifyOwner(client("有一對一的課程嗎"));
      await updateNotice("ig_1", "user_1", (thread) => ({
        ...thread,
        lines: [...thread.lines, { at: Date.now(), text: "有的", kind: "out" as const }],
      }));

      expect(lastSent()).toContain("🔴🔴🔴 客戶詢問：fan 🔴🔴🔴\nIG 私訊已回");
    });
  });

  describe("on Telegram: one person, one message", () => {
    beforeEach(configureTelegram);

    it("sends a person's first message as a new notice: name, time, text, link — and no reason", async () => {
      expect(await notifyOwner(notice("出現這個，裝不了"))).toBe(true);

      const [url] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
      expect(calls()).toEqual([
        [
          "sendMessage",
          {
            chat_id: "987",
            text: "IG 私訊需要你回：fan\n15:53「出現這個，裝不了」\nhttps://www.instagram.com/fan/",
            disable_web_page_preview: true,
          },
        ],
      ]);
    });

    it("adds the next message to the same notice, quietly, while the phone rang recently", async () => {
      await notifyOwner(notice("出現這個，裝不了"));
      vi.advanceTimersByTime(10 * MINUTE);
      expect(await notifyOwner(notice("我好像裝完了"))).toBe(true);

      expect(methods()).toEqual(["sendMessage", "editMessageText"]);
      expect(calls()[1][1]).toEqual({
        chat_id: "987",
        message_id: 100,
        text: [
          "IG 私訊需要你回：fan",
          "15:53「出現這個，裝不了」",
          "16:03「我好像裝完了」",
          "https://www.instagram.com/fan/",
        ].join("\n"),
        disable_web_page_preview: true,
      });
    });

    it("keeps stacking on the same message for as long as they keep writing inside the quiet window", async () => {
      await notifyOwner(notice("一"));
      vi.advanceTimersByTime(5 * MINUTE);
      await notifyOwner(notice("二"));
      vi.advanceTimersByTime(5 * MINUTE);
      await notifyOwner(notice("三"));

      expect(methods()).toEqual(["sendMessage", "editMessageText", "editMessageText"]);
      expect(lastText()).toContain("15:53「一」\n15:58「二」\n16:03「三」");
    });

    it("rings again after half an hour: the stack is sent afresh and the old copy removed", async () => {
      await notifyOwner(notice("出現這個，裝不了"));
      vi.advanceTimersByTime(45 * MINUTE);
      expect(await notifyOwner(notice("我好像裝完了"))).toBe(true);

      expect(methods()).toEqual(["sendMessage", "sendMessage", "deleteMessage"]);
      expect(calls()[1][1].text).toBe(
        [
          "IG 私訊需要你回：fan",
          "15:53「出現這個，裝不了」",
          "16:38「我好像裝完了」",
          "https://www.instagram.com/fan/",
        ].join("\n")
      );
      expect(calls()[2][1]).toEqual({ chat_id: "987", message_id: 100 });
    });

    it("then stacks quietly on the new copy, not on the one it removed", async () => {
      await notifyOwner(notice("一"));
      vi.advanceTimersByTime(45 * MINUTE);
      await notifyOwner(notice("二"));
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(notice("三"));

      const edit = calls().at(-1)!;
      expect(edit[0]).toBe("editMessageText");
      expect(edit[1].message_id).toBe(101);
    });

    it("rings at once when asked to, even right after the last ring", async () => {
      await notifyOwner(notice("你是AI嗎"));
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(notice("要"), { ring: true });

      expect(methods()).toEqual(["sendMessage", "sendMessage", "deleteMessage"]);
      expect(lastText()).toContain("15:53「你是AI嗎」\n15:54「要」");
    });

    it("keeps each person in their own notice", async () => {
      await notifyOwner(notice("甲的訊息", "user_1", "fan_a"));
      await notifyOwner(notice("乙的訊息", "user_2", "fan_b"));
      await notifyOwner(notice("甲又傳了", "user_1", "fan_a"));

      expect(methods()).toEqual(["sendMessage", "sendMessage", "editMessageText"]);
      expect(lastText()).toContain("fan_a");
      expect(lastText()).toContain("「甲的訊息」");
      expect(lastText()).not.toContain("乙的訊息");
    });

    it("starts a new notice the next day and leaves yesterday's where it is", async () => {
      await notifyOwner(notice("昨天的訊息"));
      vi.advanceTimersByTime(25 * HOUR);
      await notifyOwner(notice("今天的訊息"));

      expect(methods()).toEqual(["sendMessage", "sendMessage"]);
      expect(lastText()).not.toContain("昨天的訊息");
    });

    it("counts the day from the first message, however often they write", async () => {
      await notifyOwner(notice("第一則"));
      for (let hour = 0; hour < 23; hour++) {
        vi.advanceTimersByTime(HOUR);
        await notifyOwner(notice(`第 ${hour} 小時`));
      }
      vi.advanceTimersByTime(2 * HOUR);
      await notifyOwner(notice("隔天"));
      expect(lastText()).not.toContain("第一則");
      expect(lastText().split("\n")).toHaveLength(3);
    });

    it("shows only the latest twelve lines of someone who writes a lot", async () => {
      for (let i = 1; i <= 16; i++) {
        await notifyOwner(notice(`第${i}則`));
        vi.advanceTimersByTime(MINUTE);
      }
      const lines = lastText().split("\n");
      expect(lines).toHaveLength(14);
      expect(lines[1]).toContain("「第5則」");
      expect(lines[12]).toContain("「第16則」");
    });

    it("sends the stack afresh if the owner deleted the notice by hand", async () => {
      await notifyOwner(notice("一"));
      vi.advanceTimersByTime(MINUTE);
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith("/editMessageText")
          ? { ok: false, status: 400 }
          : { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 555 } }) }
      );
      expect(await notifyOwner(notice("二"))).toBe(true);

      expect(methods()).toEqual(["sendMessage", "editMessageText", "sendMessage", "deleteMessage"]);
      expect(lastText()).toContain("15:53「一」\n15:54「二」");
    });

    it("does not mind if the old copy cannot be removed", async () => {
      await notifyOwner(notice("一"));
      vi.advanceTimersByTime(45 * MINUTE);
      fetchMock.mockImplementation(async (url: string) =>
        String(url).endsWith("/deleteMessage")
          ? { ok: false, status: 400 }
          : { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 200 } }) }
      );
      expect(await notifyOwner(notice("二"))).toBe(true);
    });

    it("reports a rejected notice without throwing, and tries the whole stack again next time", async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 401 });
      expect(await notifyOwner(notice("一"))).toBe(false);

      telegramAccepts();
      expect(await notifyOwner(notice("二"))).toBe(true);
      expect(lastText()).toContain("「二」");
    });

    it("never writes the bot token to the log, even when the request blows up", async () => {
      fetchMock.mockRejectedValue(
        new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`)
      );
      expect(await notifyOwner(notice("一"))).toBe(false);

      const logged = errorSpy.mock.calls.flat().map(String).join(" ");
      expect(logged).not.toContain(TOKEN);
      expect(logged).not.toContain("SECRET");
    });

    it("keeps the token out of what it stores", async () => {
      await notifyOwner(notice("一"));
      const stored = [...fakeRedis.store.entries()].flat().map((v) => JSON.stringify(v)).join(" ");
      expect(stored).not.toContain("SECRET");
    });

    it("wins over the webhook when both are configured", async () => {
      vi.stubEnv("TRIAGE_NOTIFY_URL", "https://hooks.example.com/triage");
      await notifyOwner(notice("一"));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toContain("api.telegram.org");
    });
  });

  describe("a draft under the notice", () => {
    beforeEach(configureTelegram);

    const DRAFT = "可以呀～你是想合作哪一種形式呢？";
    const AT = Date.parse("2026-11-21T07:53:00Z");
    const draft = (logId = "clog0000000000000000000a", text = DRAFT, at = AT) => ({ logId, text, at });
    const withDraft = (messageText: string, d: ReturnType<typeof draft> | null) => ({
      ...notice(messageText),
      draft: d,
    });
    const BUTTONS = {
      inline_keyboard: [
        [
          { text: "送出", callback_data: "t:s:clog0000000000000000000a" },
          { text: "修改", callback_data: "t:e:clog0000000000000000000a" },
        ],
      ],
    };

    // Two since 2026-12-02: the owner asked for 送出 and 修改 alone.
    it("shows the draft under the message, with its two buttons", async () => {
      expect(await notifyOwner(withDraft("想找你合作", draft()))).toBe(true);
      expect(calls()).toEqual([
        [
          "sendMessage",
          {
            chat_id: "987",
            text: [
              "IG 私訊需要你回：fan",
              "15:53「想找你合作」",
              `草稿：${DRAFT}`,
              "https://www.instagram.com/fan/",
            ].join("\n"),
            disable_web_page_preview: true,
            reply_markup: BUTTONS,
          },
        ],
      ]);
    });

    it("keeps what a button carries within Telegram's 64 bytes", () => {
      for (const row of draftKeyboard("c".repeat(25)).inline_keyboard) {
        for (const button of row) {
          expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
        }
      }
    });

    it("asks once more before sending: the second keyboard is confirm or cancel", () => {
      expect(draftKeyboard("clog0000000000000000000a", "confirm")).toEqual({
        inline_keyboard: [
          [
            { text: "✅ 確定送出", callback_data: "t:y:clog0000000000000000000a" },
            { text: "取消", callback_data: "t:n:clog0000000000000000000a" },
          ],
        ],
      });
    });

    it("keeps the draft and its buttons when the next message comes without one", async () => {
      await notifyOwner(withDraft("想找你合作", draft()));
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(notice("［圖片］"));

      const [method, body] = calls()[1];
      expect(method).toBe("editMessageText");
      expect(body.reply_markup).toEqual(BUTTONS);
      expect(body.text).toBe(
        [
          "IG 私訊需要你回：fan",
          "15:53「想找你合作」",
          "15:54「［圖片］」",
          `草稿：${DRAFT}`,
          "https://www.instagram.com/fan/",
        ].join("\n")
      );
    });

    it("shows the draft for the later message once there is one", async () => {
      await notifyOwner(withDraft("想找你合作", draft()));
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(
        withDraft("請問合作多少錢", draft("clog0000000000000000000b", "你的預算大概多少呢？", AT + MINUTE))
      );

      const body = calls()[1][1];
      expect(body.text).toContain("草稿：你的預算大概多少呢？");
      expect(body.text).not.toContain(DRAFT);
      expect(body.reply_markup.inline_keyboard[0][0].callback_data).toBe(
        "t:s:clog0000000000000000000b"
      );
    });

    it("does not let the draft for an earlier message replace a later one that got there first", async () => {
      await notifyOwner(
        withDraft("請問合作多少錢", draft("clog0000000000000000000b", "你的預算大概多少呢？", AT + MINUTE))
      );
      await notifyOwner(withDraft("想找你合作", draft("clog0000000000000000000a", DRAFT, AT)));

      const body = calls()[1][1];
      expect(body.text).toContain("草稿：你的預算大概多少呢？");
      expect(body.reply_markup.inline_keyboard[0][0].callback_data).toBe(
        "t:s:clog0000000000000000000b"
      );
    });

    it("takes the draft and its buttons off when told the owner has answered by hand", async () => {
      await notifyOwner(withDraft("想找你合作", draft()));
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(withDraft("那預算大概多少", null));

      const body = calls()[1][1];
      expect(body).not.toHaveProperty("reply_markup");
      expect(body.text).toBe(
        [
          "IG 私訊需要你回：fan",
          "15:53「想找你合作」",
          "15:54「那預算大概多少」",
          "https://www.instagram.com/fan/",
        ].join("\n")
      );
    });

    it("carries the draft and its buttons along when the notice is sent afresh", async () => {
      await notifyOwner(withDraft("想找你合作", draft()));
      vi.advanceTimersByTime(45 * MINUTE);
      await notifyOwner(notice("在嗎"));

      expect(methods()).toEqual(["sendMessage", "sendMessage", "deleteMessage"]);
      expect(calls()[1][1].reply_markup).toEqual(BUTTONS);
      expect(calls()[1][1].text).toContain(`草稿：${DRAFT}`);
    });

    it("sends the plain notice if Telegram will not take it with the draft and buttons", async () => {
      fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
        "reply_markup" in JSON.parse(init.body)
          ? { ok: false, status: 400 }
          : { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 300 } }) }
      );
      expect(await notifyOwner(withDraft("想找你合作", draft()))).toBe(true);

      expect(methods()).toEqual(["sendMessage", "sendMessage"]);
      expect(calls()[1][1]).toEqual({
        chat_id: "987",
        text: "IG 私訊需要你回：fan\n15:53「想找你合作」\nhttps://www.instagram.com/fan/",
        disable_web_page_preview: true,
      });
      // And it does not go on showing a draft it could not post.
      telegramAccepts();
      vi.advanceTimersByTime(MINUTE);
      await notifyOwner(notice("在嗎"));
      expect(lastText()).not.toContain("草稿");
      expect(calls().at(-1)![1]).not.toHaveProperty("reply_markup");
    });

    it("shows a draft with line breaks exactly as it would be sent", async () => {
      await notifyOwner(withDraft("沒收到", draft(undefined, "不好意思～\n連結在這裡")));
      expect(lastText()).toContain("草稿：不好意思～\n連結在這裡\nhttps://www.instagram.com/fan/");
    });

    describe("after the owner acts on it", () => {
      const sentReply = (thread: Parameters<Parameters<typeof updateNotice>[2]>[0]) => ({
        ...thread,
        draft: null,
        lines: [...thread.lines, { at: Date.now(), text: DRAFT, kind: "out" as const }],
      });

      it("redraws the notice with the reply in it and the buttons gone, without ringing", async () => {
        await notifyOwner(withDraft("想找你合作", draft()));
        vi.advanceTimersByTime(2 * MINUTE);
        expect(await updateNotice("ig_1", "user_1", sentReply)).toBe(100);

        expect(methods()).toEqual(["sendMessage", "editMessageText"]);
        expect(calls()[1][1]).toEqual({
          chat_id: "987",
          message_id: 100,
          text: [
            "IG 私訊已回：fan",
            "15:53「想找你合作」",
            `15:55 ✅ 已回「${DRAFT}」`,
            "https://www.instagram.com/fan/",
          ].join("\n"),
          disable_web_page_preview: true,
        });
      });

      it("asks again once the person writes back, stacking under the reply", async () => {
        await notifyOwner(withDraft("想找你合作", draft()));
        await updateNotice("ig_1", "user_1", sentReply);
        vi.advanceTimersByTime(3 * MINUTE);
        await notifyOwner(notice("想拍一支業配"));

        expect(lastText()).toBe(
          [
            "IG 私訊需要你回：fan",
            "15:53「想找你合作」",
            `15:53 ✅ 已回「${DRAFT}」`,
            "15:56「想拍一支業配」",
            "https://www.instagram.com/fan/",
          ].join("\n")
        );
        expect(calls().at(-1)![1]).not.toHaveProperty("reply_markup");
      });

      it("has nothing to redraw for a person with no notice", async () => {
        expect(await updateNotice("ig_1", "nobody", sentReply)).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("says so when Telegram will not take the edit", async () => {
        await notifyOwner(withDraft("想找你合作", draft()));
        fetchMock.mockResolvedValue({ ok: false, status: 400 });
        expect(await updateNotice("ig_1", "user_1", sentReply)).toBeNull();
      });

      it("does nothing when Telegram is not configured", async () => {
        await notifyOwner(withDraft("想找你合作", draft()));
        vi.unstubAllEnvs();
        fetchMock.mockClear();
        expect(await updateNotice("ig_1", "user_1", sentReply)).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("keeps the buttons of a draft that is still waiting", async () => {
        await notifyOwner(withDraft("想找你合作", draft()));
        await updateNotice("ig_1", "user_1", (thread) => thread);
        expect(calls()[1][1].reply_markup).toEqual(BUTTONS);
      });
    });
  });

  describe("formatNotice", () => {
    const sender = { senderName: "fan", senderId: "user_1" };
    const at = Date.parse("2026-11-21T07:53:00Z");

    it("marks a reply that did not go out", () => {
      expect(
        formatNotice(sender, [
          { at, text: "想找你合作" },
          { at: at + MINUTE, text: "可以呀～", kind: "failed" },
        ])
      ).toBe(
        [
          "IG 私訊需要你回：fan",
          "15:53「想找你合作」",
          "15:54 ⚠️ 沒送出去「可以呀～」",
          "https://www.instagram.com/fan/",
        ].join("\n")
      );
    });

    it("names a person without a username by their id, and gives no link", () => {
      expect(formatNotice({ senderName: null, senderId: "user_9" }, [{ at, text: "嗨" }])).toBe(
        "IG 私訊需要你回：用戶 user_9\n15:53「嗨」"
      );
    });
  });

  describe("on the generic webhook", () => {
    beforeEach(() => {
      vi.stubEnv("TRIAGE_NOTIFY_URL", "https://hooks.example.com/triage");
      vi.stubEnv("TRIAGE_NOTIFY_SECRET", "s3cret");
    });

    it("leaves the draft out, since a webhook has no buttons to act on it", async () => {
      await notifyOwner({
        ...notice("想找你合作"),
        draft: { logId: "clog0000000000000000000a", text: "可以呀～", at: 1 },
      });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).not.toHaveProperty("draft");
      expect(body.text).not.toContain("草稿");
    });

    it("posts the notice with its secret header", async () => {
      expect(await notifyOwner(notice("想找你合作"))).toBe(true);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://hooks.example.com/triage");
      expect(init.headers["x-triage-secret"]).toBe("s3cret");
      expect(JSON.parse(init.body)).toMatchObject({
        senderId: "user_1",
        messageText: "想找你合作",
        text: "IG 私訊需要你回：fan\n15:53「想找你合作」\nhttps://www.instagram.com/fan/",
      });
    });

    it("posts at most one notice per person inside the cooldown, since a post cannot be edited", async () => {
      await notifyOwner(notice("一"));
      vi.advanceTimersByTime(10 * MINUTE);
      expect(await notifyOwner(notice("二"))).toBe(false);
      vi.advanceTimersByTime(25 * MINUTE);
      expect(await notifyOwner(notice("三"))).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("posts at once when asked to ring", async () => {
      await notifyOwner(notice("一"));
      expect(await notifyOwner(notice("要"), { ring: true })).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});

describe("a notice that tells what was done", () => {
  const fetchMock = vi.fn();
  const bodies = (): (Record<string, unknown> & { method: string })[] =>
    fetchMock.mock.calls.map(([url, init]) => ({
      ...(JSON.parse(init.body) as Record<string, unknown>),
      method: String(url).split("/").pop() as string,
    }));
  const texts = () => bodies().filter((b) => b.method !== "deleteMessage").map((b) => b.text as string);

  beforeEach(() => {
    vi.clearAllMocks();
    fakeRedis.store.clear();
    let nextId = 100;
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).endsWith("/sendMessage")
          ? { ok: true, result: { message_id: nextId++ } }
          : { ok: true, result: true },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TRIAGE_TELEGRAM_BOT_TOKEN", TOKEN);
    vi.stubEnv("TRIAGE_TELEGRAM_CHAT_ID", "987");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-21T07:53:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const answered = (messageText: string, reply: string) => ({
    ...notice(messageText),
    handled: { kind: "auto" as const, text: reply },
  });

  it("shows the person's message with the model's reply under it, and asks nothing", async () => {
    await notifyOwner(answered("裝好之後要怎麼確認", "在終端機打 claude --version 就知道了哦～"));

    expect(texts()[0]).toBe(
      [
        "IG 私訊 AI 已處理：fan",
        "15:53「裝好之後要怎麼確認」",
        "15:53 🤖 AI 已回「在終端機打 claude --version 就知道了哦～」",
        "https://www.instagram.com/fan/",
      ].join("\n")
    );
    expect(bodies()[0]).not.toHaveProperty("reply_markup");
  });

  it("says what was done when it was done without words", async () => {
    await notifyOwner({
      ...notice("沒收到"),
      handled: { kind: "did", text: "已用純文字重傳他那支的連結" },
    });
    expect(texts()[0]).toContain("IG 私訊 AI 已處理：fan");
    expect(texts()[0]).toContain("15:53 🤖 已用純文字重傳他那支的連結");
  });

  it("says what a picture showed, between the picture and what was answered", async () => {
    await notifyOwner({
      ...answered("［圖片］", "這是電腦版看不到按鈕，我用文字再傳一次哦～"),
      seen: "電腦版 IG，那則訊息顯示 No longer available",
    });
    const lines = texts()[0].split("\n");
    expect(lines[1]).toBe("15:53「［圖片］」");
    expect(lines[2]).toBe("15:53 🖼 圖片內容：電腦版 IG，那則訊息顯示 No longer available");
    expect(lines[3]).toContain("🤖 AI 已回");
  });

  it("still asks when what the picture showed is all there is", async () => {
    await notifyOwner({ ...notice("［圖片］"), seen: "一張合約的照片" });
    expect(texts()[0]).toContain("IG 私訊需要你回：fan");
    expect(texts()[0]).toContain("🖼 圖片內容：一張合約的照片");
  });

  // The phone rings for what needs the owner, not for what was taken care of.
  it("arrives without a sound", async () => {
    await notifyOwner(answered("裝好之後要怎麼確認", "打 claude --version 哦～"));
    expect(bodies()[0]).toMatchObject({ method: "sendMessage", disable_notification: true });
  });

  it("rings as usual for a message that needs the owner", async () => {
    await notifyOwner(notice("想找你合作"));
    expect(bodies()[0]).not.toHaveProperty("disable_notification");
  });

  it("does not count as the phone having rung: the next message that needs him still rings", async () => {
    await notifyOwner(answered("裝好之後要怎麼確認", "打 claude --version 哦～"));
    vi.advanceTimersByTime(MINUTE);
    await notifyOwner(notice("另外想找你合作"));

    const sends = bodies().filter((b) => b.method === "sendMessage");
    expect(sends).toHaveLength(2);
    expect(sends[1]).not.toHaveProperty("disable_notification");
    expect(sends[1].text).toContain("IG 私訊需要你回：fan");
    // One person, one message: the quiet copy is removed.
    expect(bodies().some((b) => b.method === "deleteMessage")).toBe(true);
  });

  it("is added quietly to a notice the phone rang for a moment ago", async () => {
    await notifyOwner(notice("想找你合作"));
    vi.advanceTimersByTime(MINUTE);
    await notifyOwner(answered("另外怎麼確認安裝", "打 claude --version 哦～"));

    expect(bodies().map((b) => b.method)).toEqual(["sendMessage", "editMessageText"]);
    expect(texts()[1]).toContain("15:53「想找你合作」");
    expect(texts()[1]).toContain("15:54 🤖 AI 已回「打 claude --version 哦～」");
  });

  it("goes on asking while a draft waits, whatever was answered after it", async () => {
    await notifyOwner({
      ...notice("可以再給我連結嗎"),
      draft: { logId: "clogaaaaaaaaaaaaaaaaaaaa1", text: "連結在這裡哦～", at: Date.now() },
    });
    vi.advanceTimersByTime(MINUTE);
    await notifyOwner(answered("謝謝，另外怎麼確認安裝", "打 claude --version 哦～"));

    expect(texts()[1]).toContain("IG 私訊需要你回：fan");
    expect(texts()[1]).toContain("草稿：連結在這裡哦～");
    expect(bodies()[1]).toHaveProperty("reply_markup");
  });

  it("makes the phone ring all the same when it is asked to", async () => {
    await notifyOwner(answered("我要找本人", "好的 已經幫你轉給本人了～"), { ring: true });
    expect(bodies()[0]).not.toHaveProperty("disable_notification");
  });
});

describe("formatNotice, with replies in it", () => {
  const at = new Date("2026-11-21T07:53:00Z").getTime();
  const who = { senderName: "fan", senderId: "user_1" };

  it("heads the notice by its last line", () => {
    const head = (lines: Parameters<typeof formatNotice>[1]) => formatNotice(who, lines).split("\n")[0];
    expect(head([{ at, text: "問題" }])).toBe("IG 私訊需要你回：fan");
    expect(head([{ at, text: "問題" }, { at, text: "答案", kind: "auto" }])).toBe("IG 私訊 AI 已處理：fan");
    expect(head([{ at, text: "沒收到" }, { at, text: "已重傳", kind: "did" }])).toBe("IG 私訊 AI 已處理：fan");
    expect(head([{ at, text: "問題" }, { at, text: "我回的", kind: "out" }])).toBe("IG 私訊已回：fan");
    expect(head([{ at, text: "答案", kind: "auto" }, { at, text: "又問了" }])).toBe("IG 私訊需要你回：fan");
  });
});
