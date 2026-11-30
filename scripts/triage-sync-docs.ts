/**
 * File the Google Docs copies of the landing pages, for readers in Hong Kong.
 *
 *   npx tsx scripts/triage-sync-docs.ts --file <docs.json> [--account <username>] [--write]
 *
 *   --file     a JSON object that maps a page's key (as in the page table, see
 *              triage-sync-pages.ts) to the address of its Google Docs copy:
 *              { "K35_Claude六個隱藏功能": "https://docs.google.com/document/d/…/edit" }
 *   --account  Instagram username the pages belong to. Optional when exactly
 *              one account is connected.
 *   --write    save to the database named by DATABASE_URL. Without this flag
 *              the script only prints what it found and touches nothing.
 *
 * The pages live on claude.ai, which does not open in Hong Kong. DM triage
 * sends someone there the Docs copy instead (lib/triage/region.ts). It cannot
 * look into the owner's Google Drive, so the addresses are filed here: each
 * as a row of its own in the page table, under the page's key with "::docs"
 * behind it. A page without such a row has no copy yet, and its reader is
 * handed to the owner.
 *
 * Each document has to be shared as "anyone with the link can view", or the
 * person it is sent to cannot open it either. This script cannot check that.
 *
 * The file of addresses stays out of the repository (the repository is
 * public, and the addresses are what a campaign's follow check guards).
 * Re-run it whenever a copy is made or replaced.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { docsKey, isDocsAddress } from "../lib/triage/region";

export interface DocsEntry {
  /** The key of the page the document is a copy of. */
  key: string;
  url: string;
}

/**
 * Read the list. An entry that is not a Google address is left out and named:
 * the row it would fill is the only place a link is sent from without the
 * campaign's follow check in front of it.
 */
export function readDocsList(json: string): { entries: DocsEntry[]; refused: string[] } {
  const parsed: unknown = JSON.parse(json);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The file must hold one JSON object: { \"<page key>\": \"<address>\" }");
  }
  const entries: DocsEntry[] = [];
  const refused: string[] = [];
  for (const [rawKey, value] of Object.entries(parsed)) {
    const key = rawKey.trim();
    const url = typeof value === "string" ? value.trim() : "";
    if (key && isDocsAddress(url)) entries.push({ key, url });
    else refused.push(rawKey);
  }
  return { entries, refused };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const file = arg("file");
  if (!file) {
    console.error(
      "Usage: tsx scripts/triage-sync-docs.ts --file <docs.json> [--account <username>] [--write]"
    );
    process.exit(1);
  }

  const { entries, refused } = readDocsList(readFileSync(file, "utf8").replace(/^﻿/, ""));
  for (const key of refused) console.log(`${key} | REFUSED: not an address on docs.google.com`);

  const { prisma } = await import("../lib/db/client");

  const wanted = arg("account")?.replace(/^@/, "");
  const accounts = await prisma.instagramAccount.findMany({
    where: wanted ? { username: wanted } : {},
    select: { id: true, username: true },
  });
  if (accounts.length !== 1) {
    console.error(
      wanted
        ? `No connected account named @${wanted}.`
        : `Found ${accounts.length} connected accounts; pick one with --account <username>.`
    );
    process.exitCode = 1;
    return;
  }
  const account = accounts[0];
  const write = process.argv.includes("--write");

  let saved = 0;
  for (const { key, url } of entries) {
    // Only a page that is in the table can have a copy: a key that matches
    // nothing would file an address no reader is ever sent.
    const page = await prisma.triagePage.findUnique({
      where: { instagramAccountId_key: { instagramAccountId: account.id, key } },
      select: { title: true },
    });
    if (!page) {
      console.log(`${key} | SKIPPED: no page with this key`);
      continue;
    }
    console.log(`${key} | ${page.title} | address ok`);
    if (!write) continue;
    const title = `${page.title}（Google 文件版）`;
    await prisma.triagePage.upsert({
      where: {
        instagramAccountId_key: { instagramAccountId: account.id, key: docsKey(key) },
      },
      create: {
        instagramAccountId: account.id,
        key: docsKey(key),
        title,
        url,
        keywords: [],
        content: "",
      },
      update: { title, url },
    });
    saved += 1;
  }

  console.log(
    write
      ? `\nSaved ${saved} Google Docs copies for @${account.username}.`
      : `\n${entries.length} entries read. Preview only: re-run with --write to save.`
  );
}

// Only run when invoked directly, so the reader above can be imported in tests.
if (process.argv[1] && basename(process.argv[1]).startsWith("triage-sync-docs")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
