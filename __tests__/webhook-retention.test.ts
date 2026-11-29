/**
 * Raw webhook deliveries are deleted after a month.
 *
 * What is deleted cannot be brought back, so these tests are mostly about
 * what must never go: anything younger than the limit, and anything at all
 * when deleting is switched off or the setting is a slip of the hand.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    webhookEvent: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));

import {
  DEFAULT_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  getWebhookRetentionDays,
  pruneWebhookEvents,
} from "../lib/ops/webhook-retention";

const DAY_MS = 24 * 60 * 60_000;
const NOW = new Date("2026-11-29T12:00:00.000Z");
const ids = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => ({ id: `evt_${from + i}` }));

/** A table holding `total` rows that are past their time. */
function tableWith(total: number) {
  let left = total;
  mockPrisma.webhookEvent.findMany.mockImplementation(async ({ take }: { take: number }) =>
    ids(Math.min(take, left), total - left)
  );
  mockPrisma.webhookEvent.deleteMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) => {
      const count = Math.min(where.id.in.length, left);
      left -= count;
      return { count };
    }
  );
  mockPrisma.webhookEvent.findFirst.mockImplementation(async () =>
    left > 0 ? { id: "evt_left" } : null
  );
  return { left: () => left };
}

beforeEach(() => {
  mockPrisma.webhookEvent.findMany.mockReset();
  mockPrisma.webhookEvent.deleteMany.mockReset();
  mockPrisma.webhookEvent.findFirst.mockReset();
  delete process.env.WEBHOOK_EVENT_RETENTION_DAYS;
});

afterEach(() => {
  delete process.env.WEBHOOK_EVENT_RETENTION_DAYS;
});

describe("how long a delivery is kept", () => {
  it("is a month when nothing is set", () => {
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
    expect(getWebhookRetentionDays()).toBe(30);
  });

  it("is what the setting says", () => {
    process.env.WEBHOOK_EVENT_RETENTION_DAYS = "45";
    expect(getWebhookRetentionDays()).toBe(45);
    process.env.WEBHOOK_EVENT_RETENTION_DAYS = " 90 ";
    expect(getWebhookRetentionDays()).toBe(90);
  });

  it("is never less than a week, so a slip of the hand cannot empty the table", () => {
    expect(MIN_RETENTION_DAYS).toBe(7);
    for (const value of ["1", "3", "6"]) {
      process.env.WEBHOOK_EVENT_RETENTION_DAYS = value;
      expect(getWebhookRetentionDays()).toBe(7);
    }
  });

  it("falls back to a month on anything that is not a whole number", () => {
    for (const value of ["thirty", "-5", "2.5", "30d", "1e3"]) {
      process.env.WEBHOOK_EVENT_RETENTION_DAYS = value;
      expect(getWebhookRetentionDays()).toBe(30);
    }
  });

  it("is switched off by 0", () => {
    process.env.WEBHOOK_EVENT_RETENTION_DAYS = "0";
    expect(getWebhookRetentionDays()).toBeNull();
  });
});

describe("deleting what is past its time", () => {
  it("touches nothing when switched off", async () => {
    process.env.WEBHOOK_EVENT_RETENTION_DAYS = "0";
    await expect(pruneWebhookEvents({ now: NOW, pauseMs: 0 })).resolves.toEqual({
      deleted: 0,
      days: null,
      more: false,
    });
    expect(mockPrisma.webhookEvent.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.webhookEvent.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes nothing when nothing is old enough", async () => {
    tableWith(0);
    await expect(pruneWebhookEvents({ now: NOW, pauseMs: 0 })).resolves.toEqual({
      deleted: 0,
      days: 30,
      more: false,
    });
    expect(mockPrisma.webhookEvent.deleteMany).not.toHaveBeenCalled();
  });

  it("only ever asks for rows older than the limit, when finding and when deleting", async () => {
    tableWith(1500);
    await pruneWebhookEvents({ now: NOW, pauseMs: 0 });

    const cutoff = new Date(NOW.getTime() - 30 * DAY_MS);
    for (const [args] of mockPrisma.webhookEvent.findMany.mock.calls) {
      expect(args.where).toEqual({ createdAt: { lt: cutoff } });
      expect(args.select).toEqual({ id: true });
    }
    expect(mockPrisma.webhookEvent.deleteMany.mock.calls.length).toBeGreaterThan(0);
    for (const [args] of mockPrisma.webhookEvent.deleteMany.mock.calls) {
      expect(args.where.createdAt).toEqual({ lt: cutoff });
      expect(Array.isArray(args.where.id.in)).toBe(true);
      expect(args.where.id.in.length).toBeGreaterThan(0);
    }
  });

  it("uses the configured number of days for the limit", async () => {
    process.env.WEBHOOK_EVENT_RETENTION_DAYS = "60";
    tableWith(10);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0 });
    expect(result.days).toBe(60);
    const [args] = mockPrisma.webhookEvent.findMany.mock.calls[0];
    expect(args.where).toEqual({ createdAt: { lt: new Date(NOW.getTime() - 60 * DAY_MS) } });
  });

  it("deletes in batches of at most a thousand", async () => {
    const table = tableWith(2500);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0 });
    expect(result).toEqual({ deleted: 2500, days: 30, more: false });
    expect(table.left()).toBe(0);
    const sizes = mockPrisma.webhookEvent.deleteMany.mock.calls.map(
      (call) => (call[0] as { where: { id: { in: string[] } } }).where.id.in.length
    );
    expect(sizes).toEqual([1000, 1000, 500]);
  });

  it("stops at the limit for one run and says more is left", async () => {
    const table = tableWith(7000);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0, maxRows: 3000 });
    expect(result).toEqual({ deleted: 3000, days: 30, more: true });
    expect(table.left()).toBe(4000);
  });

  it("says nothing is left when the limit and the backlog are the same size", async () => {
    tableWith(3000);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0, maxRows: 3000 });
    expect(result).toEqual({ deleted: 3000, days: 30, more: false });
  });

  it("clears a backlog larger than one look-up across several look-ups", async () => {
    const table = tableWith(12_345);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0 });
    expect(result).toEqual({ deleted: 12_345, days: 30, more: false });
    expect(table.left()).toBe(0);
  });

  it("never deletes more than the default limit in one run", async () => {
    const table = tableWith(80_000);
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0 });
    expect(result).toEqual({ deleted: 50_000, days: 30, more: true });
    expect(table.left()).toBe(30_000);
  });

  it("gives up instead of looping when rows are found but will not go", async () => {
    mockPrisma.webhookEvent.findMany.mockResolvedValue(ids(1000));
    mockPrisma.webhookEvent.deleteMany.mockResolvedValue({ count: 0 });
    const result = await pruneWebhookEvents({ now: NOW, pauseMs: 0 });
    expect(result).toEqual({ deleted: 0, days: 30, more: true });
    expect(mockPrisma.webhookEvent.findMany).toHaveBeenCalledTimes(1);
  });

  it("passes on what the database throws", async () => {
    mockPrisma.webhookEvent.findMany.mockRejectedValue(new Error("Server has closed the connection."));
    await expect(pruneWebhookEvents({ now: NOW, pauseMs: 0 })).rejects.toThrow("closed the connection");
  });
});
