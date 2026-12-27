"use server";
// Export page (PLAN M6, gate G5): the counts of a scope before downloading. The
// scope (the list's filter and search text, or the ids picked on the list)
// arrives in the POST body of this action, never in a URL. The file itself is
// POST /api/export (a Server Action cannot stream a download).
import { countExportScope, ExportScope } from "../services/export-model";
import { serviceCtxFor } from "../services/app-ctx";
import { ActionInputError, adminAction } from "./wrap";

export const countScopeAction = adminAction(async (actor, input: unknown) => {
  const scope = ExportScope.safeParse(input);
  if (!scope.success) throw new ActionInputError("Invalid export scope.");
  return countExportScope(serviceCtxFor(actor), scope.data);
});
