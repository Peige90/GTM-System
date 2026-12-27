// Saved column layouts (AC-18, services/preferences): stored as the ordered
// visible ids followed by every other column known at save time, prefixed `!`
// (hidden). On read, ids that no longer exist are dropped and columns added to
// the app since the save are appended (shown). Pure.

/** The visible columns of a stored layout; null when nothing is left (the caller uses its defaults). */
export function resolveSavedColumns(known: readonly string[], stored: readonly string[]): string[] | null {
  const ids = new Set(known);
  const seen = new Set(stored.map((c) => c.replace(/^!/, "")));
  const visible = stored.filter((c) => !c.startsWith("!") && ids.has(c));
  const out = [...visible, ...known.filter((c) => !seen.has(c))];
  return out.length ? out : null;
}

/** The stored form of a layout: visible ids in order, then every other known id as `!id`. */
export function storedColumns(known: readonly string[], visible: readonly string[]): string[] {
  return [...visible, ...known.filter((c) => !visible.includes(c)).map((c) => `!${c}`)];
}
