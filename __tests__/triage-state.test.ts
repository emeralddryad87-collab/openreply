import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stand-in for the handful of Redis commands the triage markers use, with
 * real NX and expiry behaviour so the tests exercise the actual logic.
 */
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

import {
  addWaiting,
  dropWaiting,
  getRedirect,
  isTextLinkLimited,
  markTextLinkLimited,
  listWaiting,
  markRedirect,
  claimAiAlert,
  claimNotifySlot,
  claimResend,
  getAttachmentUrls,
  releaseResend,
  saveAttachmentUrls,
  clearAskedHuman,
  clearAskedRegion,
  clearOffered,
  getOffered,
  markOffered,
  getEditPrompt,
  getLastOwnerReplyAt,
  getCourse,
  getNoticeThread,
  getWorkerCapabilities,
  handedOffRecently,
  holdUpdatesPoller,
  releaseUpdatesPoller,
  saveEditPrompt,
  saveNoticeThread,
  markAskedHuman,
  markAskedRegion,
  markBotActivity,
  markCourse,
  markHandoff,
  ownerRepliedRecently,
  recordEcho,
  recordWorkerCapabilities,
  wasAskedHuman,
  wasAskedRegion,
} from "@/lib/triage/state";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

beforeEach(() => {
  fakeRedis.store.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-20T10:00:00Z"));
});

describe("telling the owner's replies from the bot's", () => {
  it("treats an echo as the owner's when the bot sent nothing", async () => {
    expect(await recordEcho("ig_1", "user_1")).toBe(true);
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(true);
  });

  it("treats an echo as the bot's own right after the bot sends", async () => {
    await markBotActivity("ig_1", "user_1");
    expect(await recordEcho("ig_1", "user_1")).toBe(false);
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
  });

  it("covers every message of a multi-part send, not just the first echo", async () => {
    await markBotActivity("ig_1", "user_1");
    expect(await recordEcho("ig_1", "user_1")).toBe(false);
    expect(await recordEcho("ig_1", "user_1")).toBe(false);
  });

  it("sees the owner again once the bot's send is a few minutes old", async () => {
    await markBotActivity("ig_1", "user_1");
    vi.advanceTimersByTime(4 * MINUTE);
    expect(await recordEcho("ig_1", "user_1")).toBe(true);
  });

  it("keeps conversations and accounts apart", async () => {
    await markBotActivity("ig_1", "user_1");
    expect(await recordEcho("ig_1", "user_2")).toBe(true);
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
    expect(await ownerRepliedRecently("ig_2", "user_2")).toBe(false);
  });

  it("stays out of the conversation for 24 hours after the owner's reply, then returns", async () => {
    await recordEcho("ig_1", "user_1");
    vi.advanceTimersByTime(23 * HOUR);
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(true);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
  });

  it("remembers when the owner's reply was last noticed, per account", async () => {
    expect(await getLastOwnerReplyAt("ig_1")).toBeNull();
    await recordEcho("ig_1", "user_1");
    expect(await getLastOwnerReplyAt("ig_1")).toBe("2026-11-20T10:00:00.000Z");
    expect(await getLastOwnerReplyAt("ig_2")).toBeNull();
  });

  it("does not count the bot's own echo as a noticed owner reply", async () => {
    await markBotActivity("ig_1", "user_1");
    await recordEcho("ig_1", "user_1");
    expect(await getLastOwnerReplyAt("ig_1")).toBeNull();
  });
});

describe("the 'do you want the owner?' question", () => {
  it("stays open for half a day, per conversation", async () => {
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(false);
    await markAskedHuman("ig_1", "user_1");
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(true);
    expect(await wasAskedHuman("ig_1", "user_2")).toBe(false);
    vi.advanceTimersByTime(11 * HOUR);
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(true);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(false);
  });

  it("closes as soon as it is answered", async () => {
    await markAskedHuman("ig_1", "user_1");
    await clearAskedHuman("ig_1", "user_1");
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(false);
  });
});

describe("the 'are you in Hong Kong?' question", () => {
  it("stays open for half a day, per conversation", async () => {
    expect(await wasAskedRegion("ig_1", "user_1")).toBe(false);
    await markAskedRegion("ig_1", "user_1");
    expect(await wasAskedRegion("ig_1", "user_1")).toBe(true);
    expect(await wasAskedRegion("ig_1", "user_2")).toBe(false);
    expect(await wasAskedRegion("ig_2", "user_1")).toBe(false);
    vi.advanceTimersByTime(11 * HOUR);
    expect(await wasAskedRegion("ig_1", "user_1")).toBe(true);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await wasAskedRegion("ig_1", "user_1")).toBe(false);
  });

  it("closes as soon as it is answered", async () => {
    await markAskedRegion("ig_1", "user_1");
    await clearAskedRegion("ig_1", "user_1");
    expect(await wasAskedRegion("ig_1", "user_1")).toBe(false);
  });

  it("is a different question from 'do you want the owner?'", async () => {
    await markAskedRegion("ig_1", "user_1");
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(false);
    await markAskedHuman("ig_1", "user_1");
    await clearAskedRegion("ig_1", "user_1");
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(true);
  });
});

describe("handing a conversation to the owner", () => {
  it("keeps the bot out of that conversation for 24 hours", async () => {
    expect(await handedOffRecently("ig_1", "user_1")).toBe(false);
    await markHandoff("ig_1", "user_1");
    expect(await handedOffRecently("ig_1", "user_1")).toBe(true);
    expect(await handedOffRecently("ig_1", "user_2")).toBe(false);
    vi.advanceTimersByTime(23 * HOUR);
    expect(await handedOffRecently("ig_1", "user_1")).toBe(true);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await handedOffRecently("ig_1", "user_1")).toBe(false);
  });

  it("is not the same thing as the owner having replied", async () => {
    await markHandoff("ig_1", "user_1");
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
  });
});

describe("a notice and its draft", () => {
  it("remembers the draft, who the person is, and what the owner sent", async () => {
    const thread = {
      messageId: 100,
      startedAt: Date.now(),
      pingedAt: Date.now(),
      lines: [
        { at: 1, text: "想找你合作" },
        { at: 2, text: "可以呀～", kind: "out" as const },
      ],
      senderName: "fan",
      draft: { logId: "log_1", text: "你的預算大概多少呢？", at: 3 },
    };
    await saveNoticeThread("ig_1", "user_1", thread);
    expect(await getNoticeThread("ig_1", "user_1")).toEqual(thread);
  });

  it("still reads a notice saved before drafts existed", async () => {
    await fakeRedis.set(
      "triage:notice:ig_1:user_1",
      JSON.stringify({ messageId: 7, startedAt: 1, pingedAt: 1, lines: [{ at: 1, text: "嗨" }] })
    );
    const thread = await getNoticeThread("ig_1", "user_1");
    expect(thread?.messageId).toBe(7);
    expect(thread?.draft).toBeUndefined();
  });
});

describe("the question that asks for the owner's own wording", () => {
  it("is found again by the message that asked it, for a day", async () => {
    await saveEditPrompt("987", 101, { logId: "log_1", noticeMessageId: 100 });
    expect(await getEditPrompt("987", 101)).toEqual({ logId: "log_1", noticeMessageId: 100 });

    vi.advanceTimersByTime(23 * HOUR);
    expect(await getEditPrompt("987", 101)).not.toBeNull();
    vi.advanceTimersByTime(2 * HOUR);
    expect(await getEditPrompt("987", 101)).toBeNull();
  });

  it("is not found under another message or in another chat", async () => {
    await saveEditPrompt("987", 101, { logId: "log_1", noticeMessageId: 100 });
    expect(await getEditPrompt("987", 102)).toBeNull();
    expect(await getEditPrompt("555", 101)).toBeNull();
  });

  it("is nothing when what is stored cannot be read", async () => {
    await fakeRedis.set("triage:tg:prompt:987:101", "{not json");
    expect(await getEditPrompt("987", 101)).toBeNull();
    await fakeRedis.set("triage:tg:prompt:987:102", JSON.stringify({ noticeMessageId: 1 }));
    expect(await getEditPrompt("987", 102)).toBeNull();
  });
});

describe("the right to read the bot's updates", () => {
  it("goes to the first process that asks, and to no other", async () => {
    expect(await holdUpdatesPoller("worker_a", 90)).toBe(true);
    expect(await holdUpdatesPoller("worker_b", 90)).toBe(false);
  });

  it("is renewed by the process that holds it", async () => {
    await holdUpdatesPoller("worker_a", 90);
    vi.advanceTimersByTime(60 * 1000);
    expect(await holdUpdatesPoller("worker_a", 90)).toBe(true);
    vi.advanceTimersByTime(60 * 1000);
    // Two minutes after the first claim, but only one after the renewal.
    expect(await holdUpdatesPoller("worker_b", 90)).toBe(false);
  });

  it("passes on when the holder stops renewing", async () => {
    await holdUpdatesPoller("worker_a", 90);
    vi.advanceTimersByTime(91 * 1000);
    expect(await holdUpdatesPoller("worker_b", 90)).toBe(true);
  });

  it("passes on at once when the holder lets go", async () => {
    await holdUpdatesPoller("worker_a", 90);
    await releaseUpdatesPoller("worker_a");
    expect(await holdUpdatesPoller("worker_b", 90)).toBe(true);
  });

  it("cannot be let go by a process that does not hold it", async () => {
    await holdUpdatesPoller("worker_a", 90);
    await releaseUpdatesPoller("worker_b");
    expect(await holdUpdatesPoller("worker_b", 90)).toBe(false);
  });
});

describe("claimNotifySlot", () => {
  it("allows one notice per person inside the cooldown", async () => {
    expect(await claimNotifySlot("ig_1", "user_1")).toBe(true);
    expect(await claimNotifySlot("ig_1", "user_1")).toBe(false);
    expect(await claimNotifySlot("ig_1", "user_2")).toBe(true);
  });

  it("allows another notice once the cooldown has passed", async () => {
    await claimNotifySlot("ig_1", "user_1");
    vi.advanceTimersByTime(31 * MINUTE);
    expect(await claimNotifySlot("ig_1", "user_1")).toBe(true);
  });
});

describe("worker capabilities", () => {
  it("reports whether the buttons under a notice are being heard", async () => {
    await recordWorkerCapabilities({ ai: true, notify: true, replyButtons: true });
    expect((await getWorkerCapabilities())?.replyButtons).toBe(true);
  });

  it("reads back what the worker reported", async () => {
    await recordWorkerCapabilities({ ai: true, notify: false });
    expect(await getWorkerCapabilities()).toEqual({
      ai: true,
      notify: false,
      checkedAt: "2026-11-20T10:00:00.000Z",
    });
  });

  it("is null when no worker has reported lately", async () => {
    expect(await getWorkerCapabilities()).toBeNull();
    await recordWorkerCapabilities({ ai: true, notify: true });
    vi.advanceTimersByTime(3 * MINUTE);
    expect(await getWorkerCapabilities()).toBeNull();
  });

  it("is null when the stored value is not readable", async () => {
    fakeRedis.store.set("triage:worker:capabilities", { value: "{oops", expiresAt: null });
    expect(await getWorkerCapabilities()).toBeNull();
  });
});

describe("an offer waiting for a yes", () => {
  it("stays open for half a day, per conversation, and says which offer it was", async () => {
    expect(await getOffered("ig_1", "user_1")).toBeNull();
    await markOffered("ig_1", "user_1", "quota");
    expect(await getOffered("ig_1", "user_1")).toBe("quota");
    expect(await getOffered("ig_1", "user_2")).toBeNull();
    expect(await getOffered("ig_2", "user_1")).toBeNull();
    vi.advanceTimersByTime(11 * HOUR);
    expect(await getOffered("ig_1", "user_1")).toBe("quota");
    vi.advanceTimersByTime(2 * HOUR);
    expect(await getOffered("ig_1", "user_1")).toBeNull();
  });

  it("closes as soon as it is answered", async () => {
    await markOffered("ig_1", "user_1", "quota");
    await clearOffered("ig_1", "user_1");
    expect(await getOffered("ig_1", "user_1")).toBeNull();
  });

  it("is not the same question as 'do you want the owner?'", async () => {
    await markOffered("ig_1", "user_1", "quota");
    expect(await wasAskedHuman("ig_1", "user_1")).toBe(false);
  });
});

describe("where a talk about the owner's paid service stands", () => {
  it("is remembered per conversation, for a week from the last step", async () => {
    expect(await getCourse("ig_1", "user_1")).toBeNull();
    await markCourse("ig_1", "user_1", "intro");
    expect(await getCourse("ig_1", "user_1")).toBe("intro");
    expect(await getCourse("ig_1", "user_2")).toBeNull();
    expect(await getCourse("ig_2", "user_1")).toBeNull();
    vi.advanceTimersByTime(6 * 24 * HOUR);
    await markCourse("ig_1", "user_1", "form");
    vi.advanceTimersByTime(6 * 24 * HOUR);
    expect(await getCourse("ig_1", "user_1")).toBe("form");
    vi.advanceTimersByTime(2 * 24 * HOUR);
    expect(await getCourse("ig_1", "user_1")).toBeNull();
  });

  it("is nothing when what is stored is not a step", async () => {
    await fakeRedis.set("triage:course:ig_1:user_1", "sold");
    expect(await getCourse("ig_1", "user_1")).toBeNull();
  });

  it("is not one of the reasons to stay quiet for someone", async () => {
    await markCourse("ig_1", "user_1", "invited");
    expect(await ownerRepliedRecently("ig_1", "user_1")).toBe(false);
    expect(await handedOffRecently("ig_1", "user_1")).toBe(false);
  });
});

describe("re-sending a link that never came", () => {
  it("is allowed once a day per person and campaign", async () => {
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(true);
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(false);
    vi.advanceTimersByTime(23 * HOUR);
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(false);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(true);
  });

  // Asked to follow first, the person follows and says so: that must still
  // be able to send the link on the same day.
  it("can be given back, when what went out was not the link", async () => {
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(true);
    await releaseResend("ig_1", "user_1", "auto_1");
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(true);
  });

  it("is counted separately for another person, another campaign and another account", async () => {
    expect(await claimResend("ig_1", "user_1", "auto_1")).toBe(true);
    expect(await claimResend("ig_1", "user_2", "auto_1")).toBe(true);
    expect(await claimResend("ig_1", "user_1", "auto_2")).toBe(true);
    expect(await claimResend("ig_2", "user_1", "auto_1")).toBe(true);
  });
});

describe("telling the owner that a model setting is refused", () => {
  it("is done once in six hours for the same setting", async () => {
    expect(await claimAiAlert("bad_key:abc")).toBe(true);
    expect(await claimAiAlert("bad_key:abc")).toBe(false);
    vi.advanceTimersByTime(5 * HOUR);
    expect(await claimAiAlert("bad_key:abc")).toBe(false);
    vi.advanceTimersByTime(2 * HOUR);
    expect(await claimAiAlert("bad_key:abc")).toBe(true);
  });

  it("is done again for a different key or a different problem", async () => {
    expect(await claimAiAlert("bad_key:abc")).toBe(true);
    expect(await claimAiAlert("bad_key:def")).toBe(true);
    expect(await claimAiAlert("bad_model:abc")).toBe(true);
  });
});

describe("where a picture can be fetched", () => {
  const URLS = ["https://lookaside.fbsbx.com/a", "https://lookaside.fbsbx.com/b"];

  it("is kept for the turn that will look at it", async () => {
    await saveAttachmentUrls("log_1", URLS);
    expect(await getAttachmentUrls("log_1")).toEqual(URLS);
    expect(await getAttachmentUrls("log_2")).toEqual([]);
  });

  it("is kept for half an hour, not longer: the addresses are signed and short-lived", async () => {
    await saveAttachmentUrls("log_1", URLS);
    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(await getAttachmentUrls("log_1")).toEqual(URLS);
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(await getAttachmentUrls("log_1")).toEqual([]);
  });

  it("keeps the first three of a message's pictures", async () => {
    await saveAttachmentUrls("log_1", [...URLS, "https://lookaside.fbsbx.com/c", "https://lookaside.fbsbx.com/d"]);
    expect(await getAttachmentUrls("log_1")).toHaveLength(3);
  });

  it("stores nothing for a message with no pictures", async () => {
    await saveAttachmentUrls("log_1", []);
    expect(await getAttachmentUrls("log_1")).toEqual([]);
  });
});

describe("the links someone is still waiting for", () => {
  it("lists them with the one asked for last first, each once", async () => {
    await addWaiting("ig_1", "user_1", "auto_a");
    await addWaiting("ig_1", "user_1", "auto_b");
    await addWaiting("ig_1", "user_1", "auto_a");

    expect(await listWaiting("ig_1", "user_1")).toEqual(["auto_a", "auto_b"]);
    expect(await listWaiting("ig_1", "user_2")).toEqual([]);
  });

  it("drops one when its link is sent, and forgets the lot with the last", async () => {
    await addWaiting("ig_1", "user_1", "auto_a");
    await addWaiting("ig_1", "user_1", "auto_b");

    await dropWaiting("ig_1", "user_1", "auto_b");
    expect(await listWaiting("ig_1", "user_1")).toEqual(["auto_a"]);
    await dropWaiting("ig_1", "user_1", "auto_x");
    expect(await listWaiting("ig_1", "user_1")).toEqual(["auto_a"]);
    await dropWaiting("ig_1", "user_1", "auto_a");
    expect(await listWaiting("ig_1", "user_1")).toEqual([]);
  });

  it("keeps eight at most, and for a week", async () => {
    for (let i = 0; i < 10; i++) await addWaiting("ig_1", "user_1", `auto_${i}`);
    expect(await listWaiting("ig_1", "user_1")).toHaveLength(8);
    expect((await listWaiting("ig_1", "user_1"))[0]).toBe("auto_9");

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(await listWaiting("ig_1", "user_1")).toEqual([]);
    vi.useRealTimers();
  });
});

describe("links written out that Instagram refuses", () => {
  it("is noted for twelve hours, and is news only the first time", async () => {
    expect(await isTextLinkLimited("ig_1")).toBe(false);
    expect(await markTextLinkLimited("ig_1")).toBe(true);
    expect(await markTextLinkLimited("ig_1")).toBe(false);
    expect(await isTextLinkLimited("ig_1")).toBe(true);
    expect(await isTextLinkLimited("ig_2")).toBe(false);

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 13 * 60 * 60 * 1000);
    expect(await isTextLinkLimited("ig_1")).toBe(false);
    vi.useRealTimers();
  });

  it("a later refusal keeps it noted for twelve hours more", async () => {
    await markTextLinkLimited("ig_1");
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 11 * 60 * 60 * 1000);
    await markTextLinkLimited("ig_1");
    vi.setSystemTime(Date.now() + 11 * 60 * 60 * 1000);
    expect(await isTextLinkLimited("ig_1")).toBe(true);
    vi.useRealTimers();
  });
});

describe("a tap answered with a newer campaign", () => {
  it("is remembered for that button only, for a quarter of an hour", async () => {
    await markRedirect("ig_1", "user_1", "auto_old", "auto_new");

    expect(await getRedirect("ig_1", "user_1", "auto_old")).toBe("auto_new");
    expect(await getRedirect("ig_1", "user_1", "auto_other")).toBeNull();

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    expect(await getRedirect("ig_1", "user_1", "auto_old")).toBeNull();
    vi.useRealTimers();
  });
});
