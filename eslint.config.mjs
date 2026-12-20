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
    rules: { "no-restricted-imports": ["error", { patterns: DB_IMPORT_PATTERNS }] },
  },
  {
    files: ["scripts/smoke-prod.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: DB_IMPORT_PATTERNS }] },
  },
  {
    // Every "use server" export must be wrapped; the registry test enforces the
    // wrapper, this rule keeps Server Actions inside src/server/actions.
    files: ["src/app/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...commonSyntax,
        {
          selector: "Program > ExpressionStatement[directive='use server']",
          message: "Declare Server Actions in src/server/actions with userAction()/adminAction() (plan §3.5).",
        },
        {
          selector: "FunctionDeclaration > BlockStatement > ExpressionStatement[directive='use server']",
          message: "Inline Server Actions are not allowed; use src/server/actions (plan §3.5).",
        },
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "drizzle/**"]),
]);

export default eslintConfig;
