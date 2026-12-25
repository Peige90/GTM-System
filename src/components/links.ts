// Drill-down links: a dashboard number's filter → the list URL that shows the
// same records (SPEC §3.2 "Mọi số đều là link sang list"). Uses the shared URL
// codecs, so the list page parses back exactly the filter that was counted.
import { AccountFilter, ProspectFilter, type AccountFilterInput, type ProspectFilterInput } from "@/domain/filters";
import { serializeListState } from "@/domain/url";

export function accountsHref(filter: AccountFilterInput = {}): string {
  const qs = serializeListState({ mode: "accounts", filter: AccountFilter.parse(filter) }).toString();
  return qs ? `/accounts?${qs}` : "/accounts";
}

export function prospectsHref(filter: ProspectFilterInput = {}): string {
  return `/accounts?${serializeListState({ mode: "prospects", filter: ProspectFilter.parse(filter) }).toString()}`;
}

export function listHref(mode: "account" | "prospect", filter: AccountFilterInput | ProspectFilterInput): string {
  return mode === "account" ? accountsHref(filter as AccountFilterInput) : prospectsHref(filter as ProspectFilterInput);
}

/** Current query string with some keys replaced (undefined / empty array removes the key). */
export function withParams(current: string, changes: Record<string, string | string[] | undefined>, path = ""): string {
  const sp = new URLSearchParams(current);
  for (const [k, v] of Object.entries(changes)) {
    sp.delete(k);
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) sp.append(k, x);
  }
  const qs = sp.toString();
  return `${path}${qs ? `?${qs}` : path ? "" : "?"}`;
}
