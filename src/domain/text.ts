// C0 control characters XML 1.0 cannot hold (0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F;
// tab, LF and CR stay). They cannot reach an .xlsx file (exceljs drops them on
// write, openpyxl refuses them), so the app strips them on input — imported
// cells (services/ingest) and typed text (records, notes, tags) — and
// check-invariants counts any stored one (gate G5, Critic C7). Pure.
export const C0_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
const C0_ALL = new RegExp(C0_CONTROL.source, "g");

/** `v` without the C0 controls an .xlsx file cannot carry. */
export const stripControl = (v: string): string => (C0_CONTROL.test(v) ? v.replace(C0_ALL, "") : v);

/** Postgres regex (POSIX class) of the same characters, for check-invariants (NUL cannot be stored in text). */
export const C0_CONTROL_SQL = "[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f]";
