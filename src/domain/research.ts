// Research entry content (D15): how an import row's mapped research cells
// become one entry body, and the normalized content hash stored in
// timeline_events.content_hash. Two entries with the same (account, prospect,
// hash) are the same research; a new source adds a research_sources row.
// Server-only by use (node:crypto); keep it out of client components.
import { createHash } from "node:crypto";

export type ResearchParts = {
  why_now_signal: string | null;
  outreach_angle: string | null;
  notes: string | null;
};

const LABELS: [keyof ResearchParts, string][] = [
  ["why_now_signal", "Why now / Signal"],
  ["outreach_angle", "Outreach angle"],
  ["notes", "Notes"],
];

/** Body of an imported research entry, or null when the row has no research content. */
export function composeResearchBody(parts: ResearchParts): string | null {
  const lines = LABELS.flatMap(([k, label]) => {
    const v = parts[k]?.trim();
    return v ? [`**${label}:** ${v}`] : [];
  });
  return lines.length ? lines.join("\n\n") : null;
}

/** NFC, trimmed, every run of whitespace collapsed to one space; case is kept. */
export function normalizeResearchContent(body: string): string {
  return body.normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function researchContentHash(body: string): string {
  return createHash("sha256").update(normalizeResearchContent(body), "utf8").digest("hex");
}
