// pnpm parity:mutations [--jobs N] [--only <text>]
// Local check (not CI) that parity:functions can see every branch of the port:
// applies each mutation of mutation-list.ts to a temp copy of src/domain, runs
// the same cases against the same PY results, and reports the survivors. PY and
// the case builder run once, on the unmutated port. Exit 1 when a mutant that is
// not documented as equivalent survives, an "equivalent" one is killed, or a
// mutant does not run at all.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { type Mutation, KEYWORD_REGEXES, MUTATIONS } from "./mutation-list";
import { prepareEngineOracle } from "./engine/oracle-prep";
import { oracleRun } from "./oracle-run";
import { type OracleMeta, assertOracleVersion, runOracle } from "./python";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DOMAIN = path.join(ROOT, "src/domain");
const TIMEOUT_MS = 60_000;

/** One mutation per alternative of a `const NAME = pyRegex(String.raw`a|b|c`)` line. */
function keywordMutations(): Mutation[] {
  return KEYWORD_REGEXES.flatMap(({ file, name, equivalent }) => {
    const source = new RegExp(`const ${name} = pyRegex\\(String\\.raw\`([^\`]+)\``).exec(readFileSync(path.join(DOMAIN, file), "utf8"))?.[1];
    if (!source) throw new Error(`${file}: no regex ${name}`);
    const alternatives = source.split("|");
    return alternatives.map((alt, i): Mutation => ({
      file,
      find: `const ${name} = pyRegex(String.raw\`${source}\``,
      replace: `const ${name} = pyRegex(String.raw\`${alternatives.filter((_, j) => j !== i).join("|")}\``,
      ...(equivalent?.[alt] ? { equivalent: equivalent[alt] } : {}),
    }));
  });
}

function mutate(x: Mutation): string {
  const text = readFileSync(path.join(DOMAIN, x.file), "utf8");
  const hits = text.split(x.find).length - 1;
  if (hits !== 1) throw new Error(`${x.file}: mutation target found ${hits} times: ${x.find}`);
  return text.replace(x.find, () => x.replace);
}

function makeCopy(dir: string): void {
  mkdirSync(path.join(dir, "tests/oracle"), { recursive: true });
  cpSync(DOMAIN, path.join(dir, "src/domain"), { recursive: true });
  for (const f of ["compare.ts", "port.ts", "typed.ts", "mutant-worker.ts", "engine-mutant-worker.ts", "engine"]) cpSync(path.join(ROOT, "tests/oracle", f), path.join(dir, "tests/oracle", f), { recursive: true });
  // Engine mutants: the engine unit tests run in the copy too.
  mkdirSync(path.join(dir, "tests/unit/domain"), { recursive: true });
  mkdirSync(path.join(dir, "tests/support"), { recursive: true });
  for (const f of ["engine.test.ts", "engine-deviations.test.ts", "engine-finalize-diff.test.ts", "engine-app-export.test.ts"]) cpSync(path.join(ROOT, "tests/unit/domain", f), path.join(dir, "tests/unit/domain", f));
  for (const f of ["engine-fixtures.ts", "app-export.ts"]) cpSync(path.join(ROOT, "tests/support", f), path.join(dir, "tests/support", f));
  cpSync(path.join(ROOT, "scripts/lib/synthetic"), path.join(dir, "scripts/lib/synthetic"), { recursive: true });
  writeFileSync(
    path.join(dir, "vitest.mutant.mts"),
    `import path from "node:path";\nexport default { resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } }, test: { include: ["tests/unit/domain/engine*.test.ts"], environment: "node" } };\n`,
  );
  symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "esnext", moduleResolution: "bundler", esModuleInterop: true, resolveJsonModule: true, paths: { "@/*": ["./src/*"] } } }));
}

/** "survived", or "killed <by>": a function name, or crash/timeout (reported apart: the mutant may not even compile). */
function runMutant(dir: string, runDir: string, file: string): Promise<string> {
  const engine = file.startsWith("engine/");
  const worker = engine ? ["tests/oracle/engine-mutant-worker.ts", path.join(runDir, "engine")] : ["tests/oracle/mutant-worker.ts", runDir, file];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), ...worker], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", (x) => (out += x));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(out.trim() || `killed ${code === null ? "timeout" : "crash"}`);
    });
  });
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const flag = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const only = flag("--only");
  const jobs = Number(flag("--jobs") ?? Math.max(1, Math.min(5, availableParallelism() - 2)));
  const all = [...keywordMutations(), ...MUTATIONS].filter((x) => !only || `${x.file} ${x.find}`.includes(only));
  all.forEach(mutate); // every target must still exist, before any work
  const work = mkdtempSync(path.join(tmpdir(), "gtm-mutants-"));
  const started = Date.now();
  try {
    const meta = JSON.parse(runOracle(["--mode=meta"])) as OracleMeta;
    assertOracleVersion(meta);
    const runDir = path.join(work, "run");
    mkdirSync(runDir);
    await oracleRun(runDir, meta, { fuzzPerFn: 150, seed: 20261220 });
    const withEngine = all.some((x) => x.file.startsWith("engine/"));
    if (withEngine) {
      mkdirSync(path.join(runDir, "engine"));
      await prepareEngineOracle(path.join(runDir, "engine"));
    }

    const baseline = path.join(work, "baseline");
    makeCopy(baseline);
    const base = await runMutant(baseline, runDir, "");
    if (base !== "survived") throw new Error(`the unmutated port must pass first (${base}); run pnpm parity:functions`);
    if (withEngine) {
      const eb = await runMutant(baseline, runDir, "engine/db.ts");
      if (eb !== "survived") throw new Error(`the unmutated engine must pass first (${eb}); run pnpm parity:synthetic`);
    }

    const verdicts: string[] = new Array(all.length);
    let next = 0;
    // Each lane keeps one copy: it writes a mutated file, runs, and restores the original.
    const lane = async (_: unknown, n: number) => {
      const dir = path.join(work, `lane${n}`);
      makeCopy(dir);
      while (next < all.length) {
        const i = next++;
        const x = all[i]!;
        const target = path.join(dir, "src/domain", x.file);
        writeFileSync(target, mutate(x));
        verdicts[i] = await runMutant(dir, runDir, x.file);
        cpSync(path.join(DOMAIN, x.file), target);
      }
    };
    await Promise.all(Array.from({ length: jobs }, lane));

    let killed = 0;
    let crashed = 0;
    let equivalent = 0;
    let bad = 0;
    all.forEach((x, i) => {
      const alive = verdicts[i] === "survived";
      if (!alive) killed++;
      if (verdicts[i] === "killed crash") {
        crashed++; // an invalid mutation proves nothing: fix it in mutation-list.ts
        bad++;
        console.log(`${verdicts[i]} ${x.file}: ${JSON.stringify(x.find)} -> ${JSON.stringify(x.replace)}`);
      }
      if (alive && x.equivalent) equivalent++;
      if (alive !== Boolean(x.equivalent)) {
        bad++;
        // Source text of the port only; no data values.
        console.log(`${alive ? "SURVIVED" : `NOT EQUIVALENT (${verdicts[i]})`} ${x.file}: ${JSON.stringify(x.find)} -> ${JSON.stringify(x.replace)}`);
      }
    });
    const engineAll = all.filter((x) => x.file.startsWith("engine/"));
    const engineKilled = engineAll.filter((x) => verdicts[all.indexOf(x)] !== "survived").length;
    const by = (v: string) => engineAll.filter((x) => verdicts[all.indexOf(x)] === v).length;
    console.log(
      `parity_mutations_engine mutants=${engineAll.length} killed=${engineKilled} parity_only=${by("killed parity")} unit_only=${by("killed unit")} both=${by("killed parity+unit")} killed_by_parity=${by("killed parity") + by("killed parity+unit")} killed_by_unit=${by("killed unit") + by("killed parity+unit")}`,
    );
    console.log(`parity_mutations mutants=${all.length} killed=${killed} crashed=${crashed} equivalent=${equivalent} unexpected=${bad} jobs=${jobs} seconds=${Math.round((Date.now() - started) / 1000)}`);
    return bad === 0 ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : "parity:mutations failed");
    process.exit(1);
  },
);
