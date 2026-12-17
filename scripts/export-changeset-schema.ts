// pnpm changeset:schema — writes src/domain/changeset.schema.json from the Zod
// ChangeSet (PLAN M3a: the language-neutral contract for the PY wrapper, B′).
// tests/unit/changeset.test.ts fails when the committed file is stale.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { changeSetJsonSchema } from "../src/domain/changeset";

export const CHANGESET_SCHEMA_FILE = path.resolve(import.meta.dirname, "../src/domain/changeset.schema.json");

export function renderChangeSetSchema(): string {
  return `${JSON.stringify(changeSetJsonSchema(), null, 2)}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  writeFileSync(CHANGESET_SCHEMA_FILE, renderChangeSetSchema());
  console.log(`Wrote ${path.relative(process.cwd(), CHANGESET_SCHEMA_FILE)}`);
}
