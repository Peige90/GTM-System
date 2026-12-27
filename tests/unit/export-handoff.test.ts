// List → Export handoff (gate G5 security S2): taken once and removed from
// sessionStorage at the first read, ignored after 15 minutes, cleared at sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPORT_HANDOFF, HANDOFF_MAX_AGE_MS, clearExportHandoff, handOffToExport, holdHandoff, parseHandoff, releaseHandoff, takeHandoff } from "@/components/export/handoff";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  clearExportHandoff();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const h = { mode: "accounts" as const, query: "status=Meeting", q: "Synthetic", labels: ["Status: Meeting"], ids: [] };

describe("export handoff (S2)", () => {
  it("the first read copies the entry and removes it from storage; later reads in the same visit keep the copy", () => {
    handOffToExport(h);
    expect(store.has(EXPORT_HANDOFF)).toBe(true);
    const first = takeHandoff();
    expect(first).toMatchObject(h);
    expect(store.has(EXPORT_HANDOFF)).toBe(false);
    expect(takeHandoff()).toBe(first);
  });

  it("leaving the page forgets the copy (a StrictMode remount keeps it); the next visit starts empty", () => {
    vi.useFakeTimers();
    handOffToExport(h);
    expect(takeHandoff()).not.toBeNull();
    releaseHandoff();
    holdHandoff();
    vi.runAllTimers();
    expect(takeHandoff()).not.toBeNull();
    releaseHandoff();
    vi.runAllTimers();
    expect(takeHandoff()).toBeNull();
  });

  it("an entry older than 15 minutes, malformed or from the future is ignored", () => {
    const now = Date.now();
    expect(parseHandoff(JSON.stringify({ ...h, savedAt: now - HANDOFF_MAX_AGE_MS - 1 }), now)).toBeNull();
    expect(parseHandoff(JSON.stringify({ ...h, savedAt: now - HANDOFF_MAX_AGE_MS + 1000 }), now)).not.toBeNull();
    expect(parseHandoff(JSON.stringify({ ...h, savedAt: now + 3_600_000 }), now)).toBeNull();
    expect(parseHandoff(JSON.stringify({ ...h }), now)).toBeNull();
    expect(parseHandoff("{not json", now)).toBeNull();
  });

  it("sign-out clears both the stored entry and the copy", () => {
    handOffToExport(h);
    clearExportHandoff();
    expect(store.has(EXPORT_HANDOFF)).toBe(false);
    expect(takeHandoff()).toBeNull();
  });
});
