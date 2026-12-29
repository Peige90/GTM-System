import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Project rules from plan §3.2, §3.5 and M0.7. Each rule protects PII or the
// single write path; do not relax them without updating the plan.

/** Folders allowed to import the database client or schema. */
const DB_ALLOWED = [
  "src/server/services/**",
  "src/server/queries/**",
  "src/server/auth/**",
  "src/server/cron/**",
  "src/server/db/**",
  "scripts/migrate-excel.ts",
  "scripts/create-admin.ts",
  "scripts/unlock-user.ts",
  "scripts/post-rebuild.ts",
  "scripts/check-db.ts",
  "scripts/check-invariants.ts",
  "scripts/gate-pooler-lock.ts",
  "scripts/lib/**",
  "scripts/db/**",
  "tests/**",
];

const DB_IMPORT_PATTERNS = [
  { group: ["@/server/db/*", "**/server/db/*"], message: "Only services, queries, auth, cron and the listed scripts may use the database (plan M0.7)." },
];

/** Links go through src/components/app-link.tsx, which turns prefetching off (29/12, smoke AC-4 navigate). */
const LINK_PATHS = [
  { name: "next/link", message: "Use @/components/app-link: prefetching a session-reading page is a full server render (29/12)." },
];


const commonSyntax = [
  {
    selector: "MemberExpression[property.name='stream'][object.name=/^(ExcelJS|Excel|exceljs)$/]",
    message: "exceljs streaming API is banned (breaks under the unzipper@0.12.5 override): load the ≤4 MB upload with workbook.xlsx.load(buffer).",
  },
  {
    selector: "MemberExpression[property.name=/^Workbook(Reader|Writer)$/]",
    message: "exceljs streaming WorkbookReader/WorkbookWriter is banned: load the ≤4 MB upload with workbook.xlsx.load(buffer).",
  },
  {
    selector: "Property[key.name='rejectUnauthorized'][value.value=false]",
    message: "TLS verification must stay on (plan §3.2).",
  },
  {
    selector: "CallExpression[callee.property.name='prepare']",
    message: "No named prepared statements: the app runs behind a transaction-mode pooler (plan §3.2).",
  },
  {
    selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^(DATABASE_URL.*|POSTGRES_.*|PG.*)$/]",
    message: "The app reads only APP_DATABASE_URL (plan §3.2).",
  },
  {
    selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.value=/^(DATABASE_URL.*|POSTGRES_.*|PG.*)$/]",
    message: "The app reads only APP_DATABASE_URL (plan §3.2).",
  },
  {
    selector: "CallExpression[callee.object.name='console'] > MemberExpression[property.name=/^(email|password)$/]",
    message: "Never log emails or passwords; log the email hash (plan §3.5).",
  },
];

// Selectors on the DECODED value of the literal (`value`), so escapes such as
// "use \u0073erver" or 'use\x20server' — a directive for Next.js too — are caught
// (G4 security re-review).
const MODULE_USE_SERVER = {
  selector: "Program > ExpressionStatement > Literal[value='use server']",
  message: "Declare Server Actions in src/server/actions with userAction()/adminAction() (plan §3.5).",
};
const INLINE_USE_SERVER = [
  {
    selector: ":not(Program) > ExpressionStatement > Literal[value='use server']",
    message: "Inline Server Actions are not allowed; use src/server/actions (plan §3.5).",
  },
];
/** Every JavaScript / TypeScript source under src (the registry test scans the same set). */
const SRC_FILES = "src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{ts,tsx,mts}"],
    rules: { "no-restricted-syntax": ["error", ...commonSyntax] },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: DB_ALLOWED,
    rules: { "no-restricted-imports": ["error", { patterns: DB_IMPORT_PATTERNS, paths: LINK_PATHS }] },
  },
  {
    // The one wrapper around next/link.
    files: ["src/components/app-link.tsx"],
    rules: { "no-restricted-imports": ["error", { patterns: DB_IMPORT_PATTERNS }] },
  },
  {
    files: ["scripts/smoke-prod.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: DB_IMPORT_PATTERNS }] },
  },
  {
    // Every "use server" export must be wrapped; the registry test enforces the
    // wrapper and imports every module under src/server/actions. Server Actions
    // live only there: a module-level directive anywhere else in src, or an
    // inline directive in any function (declaration, expression, arrow) anywhere
    // in src, is an error (G4 security review S1).
    files: [SRC_FILES],
    ignores: ["src/server/actions/**"],
    rules: { "no-restricted-syntax": ["error", ...commonSyntax, MODULE_USE_SERVER, ...INLINE_USE_SERVER] },
  },
  {
    files: ["src/server/actions/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    rules: { "no-restricted-syntax": ["error", ...commonSyntax, ...INLINE_USE_SERVER] },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/**"]),
]);

export default eslintConfig;
