import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchImage,
  fetchImages,
  isAttachmentUrl,
  sniffImage,
} from "@/lib/triage/attachments";

const URL_1 = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1&signature=abc";

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2];
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

/** A response that serves these bytes. */
function served(bytes: number[], over: { ok?: boolean; length?: string } = {}) {
  return {
    ok: over.ok ?? true,
    status: over.ok === false ? 403 : 200,
    headers: { get: (name: string) => (name === "content-length" ? over.length ?? null : null) },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

describe("isAttachmentUrl", () => {
  it.each([
    URL_1,
    "https://scontent.xx.fbcdn.net/v/t1/abc.jpg",
    "https://scontent-tpe1-1.cdninstagram.com/v/abc.jpg",
    "https://fbsbx.com/x",
  ])("takes Instagram's own address %s", (url) => {
    expect(isAttachmentUrl(url)).toBe(true);
  });

  it.each([
    "http://lookaside.fbsbx.com/x",
    "https://evil.example.com/x.jpg",
    "https://lookaside.fbsbx.com.evil.example.com/x",
    "https://notfbsbx.com/x",
    "https://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "not a url",
    "",
  ])("refuses %s", (url) => {
    expect(isAttachmentUrl(url)).toBe(false);
  });
});

describe("sniffImage", () => {
  it("knows the four kinds of picture the model takes, from their first bytes", () => {
    expect(sniffImage(new Uint8Array(JPEG))).toBe("image/jpeg");
    expect(sniffImage(new Uint8Array(PNG))).toBe("image/png");
    expect(sniffImage(new Uint8Array(GIF))).toBe("image/gif");
    expect(sniffImage(new Uint8Array(WEBP))).toBe("image/webp");
  });

  it("is nothing for anything else", () => {
    expect(sniffImage(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull(); // a PDF
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeNull(); // a WAV
    expect(sniffImage(new Uint8Array([]))).toBeNull();
  });
});

describe("fetchImage", () => {
  const fetchMock = vi.fn();
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  beforeEach(() => {
    fetchMock.mockReset();
    errorSpy.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the picture, base64-encoded, with the kind its bytes say it is", async () => {
    fetchMock.mockResolvedValue(served(PNG));
    expect(await fetchImage(URL_1)).toEqual({
      mediaType: "image/png",
      data: Buffer.from(PNG).toString("base64"),
    });
    expect(fetchMock.mock.calls[0][0]).toBe(URL_1);
  });

  it("does not fetch an address that is not Instagram's", async () => {
    expect(await fetchImage("https://evil.example.com/x.jpg")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is nothing when the server refuses", async () => {
    fetchMock.mockResolvedValue(served(JPEG, { ok: false }));
    expect(await fetchImage(URL_1)).toBeNull();
  });

  it("is nothing for a file too large for the model, by what the server declares or by what arrives", async () => {
    fetchMock.mockResolvedValue(served(JPEG, { length: String(8 * 1024 * 1024) }));
    expect(await fetchImage(URL_1)).toBeNull();

    const huge = { ...served([]), arrayBuffer: async () => new ArrayBuffer(8 * 1024 * 1024) };
    fetchMock.mockResolvedValue(huge);
    expect(await fetchImage(URL_1)).toBeNull();
  });

  it("is nothing for what is not a picture, whatever it is called", async () => {
    fetchMock.mockResolvedValue(served([0x25, 0x50, 0x44, 0x46]));
    expect(await fetchImage(URL_1)).toBeNull();
    fetchMock.mockResolvedValue(served([]));
    expect(await fetchImage(URL_1)).toBeNull();
  });

  // The address is signed: anyone holding it can open the picture.
  it("is nothing when the fetch fails, and does not log the address", async () => {
    fetchMock.mockRejectedValue(new Error(`request to ${URL_1} failed`));
    expect(await fetchImage(URL_1)).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("signature=abc");
  });
});

describe("fetchImages", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches the first three, and leaves out the ones that fail", async () => {
    const urls = [1, 2, 3, 4].map((n) => `https://lookaside.fbsbx.com/p${n}`);
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("p2") ? served(JPEG, { ok: false }) : served(JPEG)
    );
    const images = await fetchImages(urls);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(images).toHaveLength(2);
    expect(images[0].mediaType).toBe("image/jpeg");
  });

  it("is an empty list for no addresses", async () => {
    expect(await fetchImages([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
