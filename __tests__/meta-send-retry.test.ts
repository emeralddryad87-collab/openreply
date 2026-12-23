import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendDirectMessage, SEND_ATTEMPTS } from "@/lib/meta/client";

// The owner's wish of 2026-12-23: a reply lost to a dropped line is tried again.
describe("sendDirectMessage when the line drops", () => {
  const fetchMock = vi.fn();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const SENT = { recipient_id: "user_1", message_id: "m_1" };
  const ok = (body: unknown) => ({ ok: true, status: 200, url: "https://graph.instagram.com/x", json: async () => body });
  const dropped = () => Promise.reject(new TypeError("fetch failed"));
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  const looks = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/conversations"));
  const conversation = (messages: unknown[]) => ok({ data: [{ id: "c_1", messages: { data: messages } }] });

  const send = async () => {
    const result = sendDirectMessage("TOKEN", "ig_1", "user_1", "好的 有問題再問我");
    await vi.runAllTimersAsync();
    return result;
  };

  beforeEach(() => {
    fetchMock.mockReset();
    errorSpy.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T03:34:39Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends once when nothing goes wrong, and reads nothing", async () => {
    fetchMock.mockResolvedValue(ok(SENT));
    expect(await send()).toEqual(SENT);
    expect(posts()).toHaveLength(1);
    expect(looks()).toHaveLength(0);
  });

  it("tries again when the line dropped and the message is not there", async () => {
    fetchMock
      .mockImplementationOnce(dropped)
      .mockResolvedValueOnce(conversation([]))
      .mockResolvedValueOnce(ok(SENT));
    expect(await send()).toEqual(SENT);
    expect(posts()).toHaveLength(2);
    expect(looks()).toHaveLength(1);
  });

  it("does not send twice when the message got there before the line dropped", async () => {
    fetchMock
      .mockImplementationOnce(dropped)
      .mockResolvedValueOnce(
        conversation([
          { id: "m_9", message: "好的 有問題再問我", from: { id: "ig_1" }, created_time: "2026-12-23T03:34:40+0000" },
        ])
      );
    expect(await send()).toEqual({ recipient_id: "user_1", message_id: "m_9" });
    expect(posts()).toHaveLength(1);
  });

  it("does not take an older copy of the same words for this one", async () => {
    fetchMock
      .mockImplementationOnce(dropped)
      .mockResolvedValueOnce(
        conversation([
          { id: "m_8", message: "好的 有問題再問我", from: { id: "ig_1" }, created_time: "2026-12-22T03:00:00+0000" },
        ])
      )
      .mockResolvedValueOnce(ok(SENT));
    expect(await send()).toEqual(SENT);
    expect(posts()).toHaveLength(2);
  });

  it("gives up after the last try, with the network error", async () => {
    fetchMock.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === "POST" ? dropped() : Promise.resolve(conversation([]))
    );
    const result = sendDirectMessage("TOKEN", "ig_1", "user_1", "好的 有問題再問我");
    const caught = result.catch((error) => error);
    await vi.runAllTimersAsync();
    expect(await caught).toBeInstanceOf(TypeError);
    expect(posts()).toHaveLength(SEND_ATTEMPTS);
  });

  it("does not try again when Instagram answered with an error", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      url: "https://graph.instagram.com/x",
      json: async () => ({ error: { message: "outside the window", code: 10 } }),
    });
    const result = sendDirectMessage("TOKEN", "ig_1", "user_1", "好的");
    const caught = result.catch((error) => error);
    await vi.runAllTimersAsync();
    expect(await caught).toBeInstanceOf(Error);
    expect(posts()).toHaveLength(1);
  });
});
