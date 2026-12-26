"use server";
// List search (user decision 26/12): the free-text search runs through this
// action — a POST body — so it never appears in a URL or the Vercel request log.
// The other filters come from the list's URL query string, parsed with the same
// codec as the page, so the result is the page's list narrowed by the search.
import { z } from "zod";
import { AccountFilter, ProspectFilter } from "../../domain/filters";
import { parseListState } from "../../domain/url";
import { searchAccounts } from "../queries/accounts";
import { readCtx } from "../queries/context";
import { searchProspects } from "../queries/prospects";
import { ActionInputError, userAction } from "./wrap";

const Input = z.strictObject({ query: z.string().max(4_000), q: z.string().max(200), page: z.int().min(1).max(100_000) });

export const searchListAction = userAction(async (actor, input: unknown) => {
  const parsed = Input.safeParse(input);
  if (!parsed.success) throw new ActionInputError("Invalid search.");
  const state = parseListState(new URLSearchParams(parsed.data.query));
  if (!state.success) throw new ActionInputError("Invalid list address.");
  const q = parsed.data.q.trim() || undefined;
  const ctx = readCtx(actor);
  if (state.data.mode === "accounts") {
    const f = AccountFilter.safeParse({ ...state.data.filter, q, page: parsed.data.page });
    if (!f.success) throw new ActionInputError("Invalid search.");
    return searchAccounts(ctx, f.data);
  }
  const f = ProspectFilter.safeParse({ ...state.data.filter, q, page: parsed.data.page });
  if (!f.success) throw new ActionInputError("Invalid search.");
  return searchProspects(ctx, f.data);
});
