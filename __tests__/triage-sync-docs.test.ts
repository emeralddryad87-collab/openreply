import { describe, expect, it, vi } from "vitest";

// The reader is tested here; the database it files into is not touched.
vi.mock("@/lib/db/client", () => ({ prisma: {} }));

import { readDocsList } from "../scripts/triage-sync-docs";

describe("the list of Google Docs copies", () => {
  it("reads each page's key and the address of its copy", () => {
    const { entries, refused } = readDocsList(
      JSON.stringify({
        "K35_Claude六個隱藏功能": " https://docs.google.com/document/d/1AbC_dEf-1/edit ",
        K22_LTX: "https://drive.google.com/file/d/1XyZ/view",
      })
    );
    expect(entries).toEqual([
      { key: "K35_Claude六個隱藏功能", url: "https://docs.google.com/document/d/1AbC_dEf-1/edit" },
      { key: "K22_LTX", url: "https://drive.google.com/file/d/1XyZ/view" },
    ]);
    expect(refused).toEqual([]);
  });

  // The row an entry fills is where a link is sent from without a campaign's
  // follow check in front of it: nothing but a Google address may be filed.
  it("refuses, by name, an entry that is not a Google address", () => {
    const { entries, refused } = readDocsList(
      JSON.stringify({
        good: "https://docs.google.com/document/d/1/edit",
        plain: "http://docs.google.com/document/d/1/edit",
        other: "https://claude.ai/artifact/abc",
        lookalike: "https://docs.google.com.evil.example/document/d/1",
        empty: "",
        notText: 42,
      })
    );
    expect(entries.map((entry) => entry.key)).toEqual(["good"]);
    expect(refused).toEqual(["plain", "other", "lookalike", "empty", "notText"]);
  });

  it("wants one object, not a list or a bare value", () => {
    expect(() => readDocsList("[]")).toThrow();
    expect(() => readDocsList('"https://docs.google.com/document/d/1"')).toThrow();
    expect(() => readDocsList("null")).toThrow();
  });
});
