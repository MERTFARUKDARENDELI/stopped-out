import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StudySummary } from "../lib/study.ts";

export type Study = StudySummary & { ranAt: string; sampledDay: string };

/** The finished study, or null while it is still running. Read when the page is built. */
export function loadStudy(): Study | null {
  const file = join(process.cwd(), "fixtures", "study.json");
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as Study;
}

export const REPO = "https://github.com/MERTFARUKDARENDELI/stopped-out";
