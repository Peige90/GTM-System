// PII canary harness (build plan B-4). Runs a command over a fixture whose cells
// contain marker strings and reports every place a marker shows up: stdout,
// stderr, and every file in the evidence directory (and any extra output paths).
// Markers are searched as written, NFC/NFD, lower/upper case, JSON-escaped and
// URL-encoded.
//
// How later gates plug in (G2 parity:real, G3 migrate-excel, G7a): give the
// command a synthetic fixture built with canaryRows() (workbook/inbox written by
// the synthetic generators), point GTM_EVIDENCE_DIR (and any --out path) at a
// temp dir, call runCanary() and expect `leaks` to be empty. Add the test next to
// the command's own tests; it must pass before the first run on real data.
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const MARKER = "ZQXCANARY7F3A";
/** Markers for every kind of cell: plain, accented (NFC vs NFD), email, phone. */
export const MARKERS = [MARKER, "Cty Canary Đặc Biệt ZQX", "canary.zqx7f3a@example.invalid", "+84 999 7373 7373"] as const;

/** Synthetic rows that carry the markers in company, email, phone and free text cells. */
export function canaryRows(n = 5): Record<string, string>[] {
  return Array.from({ length: n }, (_, i) => ({
    Company: i % 2 ? `${MARKER} Holdings ${i}` : `${MARKERS[1]} ${i}`,
    Country: i % 2 ? "Vietnam" : "Australia",
    Email: i === 0 ? MARKERS[2] : `${MARKER.toLowerCase()}${i}@example.invalid`,
    Phone: MARKERS[3],
    Notes: `Met at expo; contact ${MARKERS[2]} about ${MARKER}`,
  }));
}

function variants(m: string): string[] {
  const forms = new Set<string>();
  for (const base of [m, m.normalize("NFC"), m.normalize("NFD")]) {
    forms.add(base);
    forms.add(base.toLowerCase());
    forms.add(base.toUpperCase());
    forms.add(JSON.stringify(base).slice(1, -1).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
    forms.add(encodeURIComponent(base));
  }
  return [...forms];
}

export type Leak = { where: string; marker: string };

export function findLeaks(where: string, text: string, markers: readonly string[] = MARKERS): Leak[] {
  const leaks: Leak[] = [];
  for (const m of markers) if (variants(m).some((v) => text.includes(v))) leaks.push({ where, marker: m });
  return leaks;
}

async function filesUnder(p: string): Promise<string[]> {
  const s = await stat(p).catch(() => null);
  if (!s) return [];
  if (s.isFile()) return [p];
  const out: string[] = [];
  for (const e of await readdir(p)) out.push(...(await filesUnder(path.join(p, e))));
  return out;
}

export type CanaryRun = { code: number; stdout: string; stderr: string; evidenceFiles: string[]; leaks: Leak[] };

/** Runs `command args` with GTM_EVIDENCE_DIR set to a fresh temp dir; scans outputs for markers. */
export async function runCanary(opts: {
  command: string;
  args: string[];
  cwd: string;
  markers?: readonly string[];
  env?: NodeJS.ProcessEnv;
  extraOutputs?: string[];
}): Promise<CanaryRun> {
  const evidenceDir = await mkdtemp(path.join(tmpdir(), "gtm-canary-evidence-"));
  try {
    const child = spawn(opts.command, opts.args, { cwd: opts.cwd, env: { ...process.env, ...opts.env, GTM_EVIDENCE_DIR: evidenceDir } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const code = await new Promise<number>((resolve) => child.on("close", (c) => resolve(c ?? 1)));
    const files = [...(await filesUnder(evidenceDir)), ...(await Promise.all((opts.extraOutputs ?? []).map(filesUnder))).flat()];
    const leaks = [...findLeaks("stdout", stdout, opts.markers), ...findLeaks("stderr", stderr, opts.markers)];
    for (const f of files) leaks.push(...findLeaks(`file:${path.basename(f)}`, await readFile(f, "utf8"), opts.markers));
    return { code, stdout, stderr, evidenceFiles: files.map((f) => path.basename(f)), leaks };
  } finally {
    await rm(evidenceDir, { recursive: true, force: true });
  }
}
