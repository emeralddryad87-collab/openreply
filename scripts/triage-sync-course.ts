/**
 * File the owner's script for his paid service, or take it off file.
 *
 *   npx tsx scripts/triage-sync-course.ts --file <course.json> [--account <username>] [--write]
 *   npx tsx scripts/triage-sync-course.ts --remove [--account <username>] [--write]
 *
 *   --file     a JSON object with the script's lines (CourseScript in
 *              lib/triage/course.ts): intro, askIndustry, suggestLead,
 *              suggestTail, invite, onlineOnly, price, form (with "{link}"
 *              where the form's address goes), formUrl, seeYou, decline,
 *              services (a list), and optionally example { industry, points }.
 *   --remove   take the script off file. From then on nobody is answered from
 *              it: messages about the service are the owner's again.
 *   --account  Instagram username the script belongs to. Optional when exactly
 *              one account is connected.
 *   --write    save to the database named by DATABASE_URL. Without this flag
 *              the script only prints what it found and touches nothing.
 *
 * DM triage answers someone who asks about the service in the owner's own
 * words, one step at a time (lib/triage/course.ts). The words are filed here,
 * as one row of the page table under COURSE_SCRIPT_KEY. With no such row the
 * feature is off.
 *
 * The file stays out of the repository: the repository is public, and how the
 * owner sells is his own business. Re-run it whenever a line changes.
 *
 * What is printed is lengths and the form's address, never the lines.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { COURSE_SCRIPT_KEY, DM_CHAR_LIMIT } from "../lib/triage/config";
import {
  POINT_COUNT,
  parseCourseScript,
  planCourseReply,
  type CourseRead,
  type CourseScript,
} from "../lib/triage/course";

const TITLE = "課程／AI 陪跑的話術（不是頁面）";
/** The longest a point may be (cleanPoint in course.ts). */
const LONGEST_POINT = 90;

const REQUIRED = [
  "intro",
  "askIndustry",
  "suggestLead",
  "suggestTail",
  "invite",
  "onlineOnly",
  "price",
  "form",
  "formUrl",
  "seeYou",
  "decline",
  "services",
];

/**
 * Read the file. `problems` says, by the name of the line, what keeps the
 * script from being usable; with any problem there is no script.
 */
export function readCourseFile(json: string): { script: CourseScript | null; problems: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.replace(/^﻿/, ""));
  } catch {
    return { script: null, problems: ["the file is not JSON"] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { script: null, problems: ["the file must hold one JSON object"] };
  }
  const raw = parsed as Record<string, unknown>;
  const problems: string[] = [];
  for (const field of REQUIRED) {
    const value = raw[field];
    const empty =
      field === "services"
        ? !Array.isArray(value) || value.filter((v) => typeof v === "string" && v.trim()).length === 0
        : typeof value !== "string" || !value.trim();
    if (empty) problems.push(`${field}: missing or empty`);
  }
  if (typeof raw.form === "string" && !raw.form.includes("{link}")) {
    problems.push('form: has no "{link}" for the address to go');
  }
  if (typeof raw.formUrl === "string" && !/^https:\/\//i.test(raw.formUrl.trim())) {
    problems.push("formUrl: not an https address");
  }

  const script = problems.length === 0 ? parseCourseScript(JSON.stringify(raw)) : null;
  if (!script && problems.length === 0) problems.push("the script could not be read");
  if (script) problems.push(...tooLong(script));
  return { script: problems.length === 0 ? script : null, problems };
}

/**
 * The replies the script can make that would not fit in one Instagram
 * message, with the points at their longest. A reply that does not fit is not
 * sent: the owner gets the message instead, every time.
 */
export function tooLong(script: CourseScript): string[] {
  const points = Array.from({ length: POINT_COUNT }, () => "點".repeat(LONGEST_POINT));
  const read = (over: Partial<CourseRead>): CourseRead => ({
    intent: "inquiry",
    asksPrice: true,
    asksWhere: true,
    industry: "",
    points: [],
    why: "",
    ...over,
  });
  const cases: [string, ReturnType<typeof planCourseReply>][] = [
    ["the first reply", planCourseReply(null, read({}), script)],
    [
      "the first reply to someone who names their line of work at once",
      planCourseReply(null, read({ intent: "industry", points }), script),
    ],
    ["the four points", planCourseReply("intro", read({ intent: "industry", points }), script)],
    ["the form", planCourseReply("invited", read({ intent: "yes" }), script)],
  ];
  return cases
    .filter(([, plan]) => !plan || "owner" in plan)
    .map(([name]) => `${name} would be over ${DM_CHAR_LIMIT} characters: shorten a line`);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const file = arg("file");
  const remove = process.argv.includes("--remove");
  if ((!file && !remove) || (file && remove)) {
    console.error(
      "Usage: tsx scripts/triage-sync-course.ts (--file <course.json> | --remove) [--account <username>] [--write]"
    );
    process.exit(1);
  }

  let script: CourseScript | null = null;
  if (file) {
    const read = readCourseFile(readFileSync(file, "utf8"));
    for (const problem of read.problems) console.log(`PROBLEM | ${problem}`);
    if (!read.script) {
      console.error("\nNothing saved: the script is not usable as it is.");
      process.exitCode = 1;
      return;
    }
    script = read.script;
    console.log(
      `script ok | intro ${script.intro.length} chars | ${script.services.length} services | ` +
        `example ${script.example ? "yes" : "no"} | form address ${script.formUrl}`
    );
  }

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
  const where = {
    instagramAccountId_key: { instagramAccountId: account.id, key: COURSE_SCRIPT_KEY },
  };
  const onFile = await prisma.triagePage.findUnique({ where, select: { updatedAt: true } });
  console.log(
    `@${account.username} | on file now: ${onFile ? `yes, since ${onFile.updatedAt.toISOString()}` : "no"}`
  );

  if (remove) {
    if (!onFile) {
      console.log("Nothing to remove.");
    } else if (!write) {
      console.log("Preview only: re-run with --write to take the script off file.");
    } else {
      await prisma.triagePage.delete({ where });
      console.log("Removed. Messages about the service are the owner's again.");
    }
    return;
  }

  if (!write) {
    console.log("Preview only: re-run with --write to save.");
    return;
  }
  const content = JSON.stringify(script);
  await prisma.triagePage.upsert({
    where,
    // No address and no keywords: it is not a page, and nothing that looks
    // for pages finds it.
    create: {
      instagramAccountId: account.id,
      key: COURSE_SCRIPT_KEY,
      title: TITLE,
      url: null,
      keywords: [],
      content,
    },
    update: { title: TITLE, url: null, keywords: [], content },
  });
  console.log(`Saved the script for @${account.username}.`);
}

// Only run when invoked directly, so the reader above can be imported in tests.
if (process.argv[1] && basename(process.argv[1]).startsWith("triage-sync-course")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
