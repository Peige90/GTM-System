"use server";
// Import preview and commit (PLAN M3b, P-3). They run in the function of the
// page that calls them: that page must export `maxDuration = 300`
// (src/server/import-limits.ts; tests/unit/import-limits.test.ts).
import { serviceCtxFor } from "../services/app-ctx";
import { commit, discard, preview } from "../services/ingest";
import { adminAction } from "./wrap";

export const previewAction = adminAction(async (actor, batchId: string, opts: unknown) => preview(serviceCtxFor(actor), batchId, opts));

/**
 * Commits the preview the admin saw (`previewId` of its summary). `{ kind: "stale", summary }` when another preview or
 * a write happened since (P-3, G4 security S2): show the new summary and ask again.
 */
export const commitAction = adminAction(async (actor, batchId: string, previewId: unknown) => commit(serviceCtxFor(actor), batchId, previewId));

/** Drops a staged import without writing anything (G6): its staged rows are deleted, the batch becomes expired. */
export const discardAction = adminAction(async (actor, batchId: string) => discard(serviceCtxFor(actor), batchId));
