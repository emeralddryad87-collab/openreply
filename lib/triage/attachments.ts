import { ATTACHMENT_MAX_IMAGES } from "@/lib/triage/config";

/**
 * The pictures people send.
 *
 * A screenshot from someone who is stuck is usually the whole question: the
 * error on it is what they are asking about. Instagram's webhook carries an
 * address for each picture, and this fetches it so the model can look.
 *
 * Only pictures. A video, a voice note or a file is something the model
 * cannot see or hear, and stays the owner's.
 *
 * The address is signed and short-lived, and anyone holding it can open the
 * picture, so it is never logged and never stored in the database. What is
 * kept of a picture is the one sentence the model writes about it.
 */

export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export interface FetchedImage {
  mediaType: ImageMediaType;
  /** The picture's bytes, base64-encoded. */
  data: string;
}

// The API takes 10 MB of base64 for one image, and base64 is a third larger
// than the file it encodes.
const MAX_BYTES = 7 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

// Where Instagram serves message attachments from. The address arrives in a
// webhook Meta signed, so this is a second lock, not the first: a forged
// payload must not be able to make the worker fetch an address of its choosing.
const META_CDN = /(?:^|\.)(?:fbsbx\.com|fbcdn\.net|cdninstagram\.com)$/i;

/** Whether an address is one of Instagram's own, over HTTPS. */
export function isAttachmentUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && META_CDN.test(url.hostname);
  } catch {
    return false;
  }
}

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((byte, i) => bytes[at + i] === byte);

/**
 * What kind of picture the bytes are, read from the bytes themselves: the
 * type a server declares is not always the type it sends. Null for anything
 * that is not one of the four kinds the model takes.
 */
export function sniffImage(bytes: Uint8Array): ImageMediaType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  // "RIFF" …. "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/**
 * Fetch one picture. Null when it cannot be had: not Instagram's address, not
 * reachable, too large, or not a picture. Never throws.
 */
export async function fetchImage(url: string): Promise<FetchedImage | null> {
  if (!isAttachmentUrl(url)) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return null;
    if (Number(response.headers.get("content-length") ?? "0") > MAX_BYTES) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return null;
    const mediaType = sniffImage(bytes);
    if (!mediaType) return null;
    return { mediaType, data: Buffer.from(bytes).toString("base64") };
  } catch (error) {
    // The kind of failure only: the address is signed, and must not be logged.
    const name = error instanceof Error ? error.name : "Error";
    console.error(`[Triage] Could not fetch a picture (${name})`);
    return null;
  }
}

/** Fetch a turn's pictures, the first few of them. The ones that fail are left out. */
export async function fetchImages(urls: string[]): Promise<FetchedImage[]> {
  const fetched = await Promise.all(urls.slice(0, ATTACHMENT_MAX_IMAGES).map(fetchImage));
  return fetched.filter((image): image is FetchedImage => image !== null);
}
