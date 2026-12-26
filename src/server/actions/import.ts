"use server";
// Import preview and commit (PLAN M3b, P-3). They run in the function of the
// page that calls them: that page must export `maxDuration = 300`
// (src/server/import-limits.ts; tests/unit/import-limits.test.ts).
import { serviceCtxFor } from "../services/app-ctx";
import { commit, preview } from "../services/ingest";
import { adminAction } from "./wrap";

export const previewAction = adminAction(async (actor, batchId: string, opts: unknown) => preview(serviceCtxFor(actor), batchId, opts));

/** `{ kind: "stale", summary }` when something was written since the preview (P-3): show the new summary and ask again. */
export const commitAction = adminAction(async (actor, batchId: string) => commit(serviceCtxFor(actor), batchId));
