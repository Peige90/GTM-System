// List → Export page handoff (PLAN M6, gate G5 security S2): the list's filter
// query, search text, chip labels and selected ids go through sessionStorage —
// never a URL (the search text can be a person's name, user decision 26/12).
// The Export page takes the entry once: it is copied into memory and removed
// from storage at the first read, ignored when older than 15 minutes, and
// cleared at sign-out. Browser only; no data leaves the page.
export type ExportHandoff = { mode: "accounts" | "prospects"; query: string; q: string; labels: string[]; ids: string[]; savedAt: number };

export const EXPORT_HANDOFF = "gtm.export-handoff";
export const HANDOFF_MAX_AGE_MS = 15 * 60 * 1000;

/** The entry taken from storage for the current visit of the Export page (undefined: not read yet). */
let taken: ExportHandoff | null | undefined;
let release: ReturnType<typeof setTimeout> | null = null;

export function parseHandoff(raw: string | null, now: number): ExportHandoff | null {
  try {
    if (!raw) return null;
    const h = JSON.parse(raw) as Partial<ExportHandoff>;
    if ((h.mode !== "accounts" && h.mode !== "prospects") || typeof h.query !== "string" || typeof h.savedAt !== "number") return null;
    if (now - h.savedAt > HANDOFF_MAX_AGE_MS || h.savedAt > now + 60_000) return null;
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return { mode: h.mode, query: h.query, q: typeof h.q === "string" ? h.q : "", labels: strings(h.labels), ids: strings(h.ids), savedAt: h.savedAt };
  } catch {
    return null;
  }
}

/** The list: store the handoff (replaces any earlier one) right before opening /export. */
export function handOffToExport(h: Omit<ExportHandoff, "savedAt">): void {
  taken = undefined;
  try {
    sessionStorage.setItem(EXPORT_HANDOFF, JSON.stringify({ ...h, savedAt: Date.now() }));
  } catch {
    // Storage blocked or full: the Export page then offers Everything only.
  }
}

/** The Export page (useSyncExternalStore snapshot): the first read copies the entry and removes it from storage. */
export function takeHandoff(): ExportHandoff | null {
  if (taken === undefined) {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(EXPORT_HANDOFF);
      sessionStorage.removeItem(EXPORT_HANDOFF);
    } catch {
      raw = null;
    }
    taken = parseHandoff(raw, Date.now());
  }
  return taken;
}

/** The Export page mounted: keep the taken entry (cancels a release scheduled by a remount, e.g. React StrictMode). */
export function holdHandoff(): void {
  if (release) clearTimeout(release);
  release = null;
}

/** The Export page unmounted: forget the taken entry, so the next visit starts from storage again. */
export function releaseHandoff(): void {
  release = setTimeout(() => {
    taken = undefined;
    release = null;
  }, 0);
}

/** Sign-out: nothing of the list's state survives in this tab. */
export function clearExportHandoff(): void {
  taken = undefined;
  try {
    sessionStorage.removeItem(EXPORT_HANDOFF);
  } catch {
    // nothing stored
  }
}
