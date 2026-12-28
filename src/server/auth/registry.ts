// Registry of every entry point (plan §3.5, test P-4): pages, Server Actions,
// route handlers and the Better Auth paths that stay enabled. A test checks
// that the app directory and the Better Auth instance match this list.

export type Access = "public" | "user" | "user:password-change" | "admin" | "cron" | "backup-key";

/** Pages under src/app, by route. `public` pages still redirect signed-in users where useful. */
export const PAGES = {
  "/login": "public",
  "/register": "public",
  "/pending": "public",
  "/": "user",
  "/account/password": "user:password-change",
  // G-R (read pages), moved from PLANNED as their files appeared.
  "/accounts": "user",
  "/accounts/[id]": "user",
  "/campaigns": "user",
  "/goals": "admin",
  "/admin/users": "admin",
  // G4 (write UI).
  "/import": "admin",
  "/import/[batchId]": "admin",
  "/review": "admin",
  // G5 (M6).
  "/export": "admin",
} as const satisfies Record<string, Access>;

/** Server Actions, by `<module>#<export>` under src/server/actions. Sign-in, sign-up and sign-out post to /api/auth/* from the browser so the IP rate limit applies. */
export const ACTIONS = {
  "account#changePasswordAction": "user:password-change",
  // G3: import actions with their service (the page is G4).
  "import#previewAction": "admin",
  "import#commitAction": "admin",
  // G6: discard a staged import (wizard button; the production perf probe previews, then discards).
  "import#discardAction": "admin",
  // List search by POST (user decision 26/12: no search text in URLs).
  "list#searchListAction": "user",
  // G4: the write UI (PLAN M5).
  "preferences#saveColumnsAction": "user",
  "accounts#updateFieldsAction": "admin",
  "accounts#setStatusAction": "admin",
  "accounts#setOutcomeAction": "admin",
  "accounts#setNextActionAction": "admin",
  "accounts#unlockFieldAction": "admin",
  "prospects#updateFieldsAction": "admin",
  "prospects#setStatusAction": "admin",
  "prospects#setOutcomeAction": "admin",
  "prospects#setNextActionAction": "admin",
  "prospects#unlockFieldAction": "admin",
  "tags#addTagAction": "admin",
  "tags#removeTagAction": "admin",
  "tags#bulkTagAction": "admin",
  "notes#createEntryAction": "admin",
  "notes#updateEntryAction": "admin",
  "notes#deleteEntryAction": "admin",
  "review#decideAction": "admin",
  "campaigns#createCampaignAction": "admin",
  "campaigns#setDatesAction": "admin",
  "goals#setTargetAction": "admin",
  "goals#setActualAction": "admin",
  "goals#markFinalAction": "admin",
  "users#approveAction": "admin",
  "users#rejectAction": "admin",
  "users#rejectManyAction": "admin",
  "users#disableAction": "admin",
  "users#enableAction": "admin",
  "users#changeRoleAction": "admin",
  "users#setTempPasswordAction": "admin",
  // G5: Export page scope counts (M6).
  "export#countScopeAction": "admin",
} as const satisfies Record<string, Access>;

/** Route handlers under src/app/api. */
export const ROUTES = {
  "/api/auth/[...all]": "public",
  "/api/cron/daily": "cron",
  // The Mac reads backups by OIDC through the app (28/12): HMAC-signed with BACKUP_ACCESS_KEY, no session.
  "/api/backup/access": "backup-key",
  "/api/import/upload": "admin",
  // G5 (M6): data export and recovery file.
  "/api/export": "admin",
} as const satisfies Record<string, Access>;

/**
 * Entry points that PLAN M5/M6 will add (pages, routes, Server Actions). An
 * entry may stay here while its file does not exist; once the page/route file
 * or the action export exists it must move to PAGES/ROUTES/ACTIONS (the
 * registry test fails otherwise), and no entry may be in both. Action names
 * follow `<module>#<export>` under src/server/actions; a lane may add entries,
 * the coordinator merges them.
 */
export const PLANNED = {
  pages: {},
  routes: {},
  actions: {},
} as const satisfies { pages: Record<string, Access>; routes: Record<string, Access>; actions: Record<string, Access> };

/**
 * Better Auth endpoints reachable over HTTP at /api/auth/*. Everything else
 * answers 404. Password change is the Server Action `changePasswordAction`
 * (one transaction, src/server/auth/change-password.ts); profile edits are not offered.
 */
export const ENABLED_AUTH_PATHS = [
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/ok",
] as const;

/**
 * Google sign-in (user decision 27/12): enabled only when GOOGLE_CLIENT_ID and
 * GOOGLE_CLIENT_SECRET are set; otherwise /sign-in/social is in `disabledPaths`
 * and the allow-list hook answers 404 for both. /callback/:id only for the
 * `google` id; /sign-in/social only for the redirect flow to "/" (no ID-token
 * sign-in, no extra scopes or parameters).
 */
export const GOOGLE_AUTH_PATHS = ["/sign-in/social", "/callback/:id"] as const;

/**
 * Static Better Auth 1.7.30 paths (core + admin plugin) turned off with
 * `disabledPaths` (plus /sign-in/social while Google is not configured).
 * Parameterised paths (/reset-password/:token) are rejected by the allow-list
 * hook instead. A test fails if the pinned
 * version adds a path that is in neither list.
 */
export const DISABLED_AUTH_PATHS = [
  "/account-info",
  "/change-password",
  "/admin/ban-user",
  "/admin/create-user",
  "/admin/get-user",
  "/admin/has-permission",
  "/admin/impersonate-user",
  "/admin/list-user-sessions",
  "/admin/list-users",
  "/admin/remove-user",
  "/admin/revoke-user-session",
  "/admin/revoke-user-sessions",
  "/admin/set-role",
  "/admin/set-user-password",
  "/admin/stop-impersonating",
  "/admin/unban-user",
  "/admin/update-user",
  "/change-email",
  "/delete-user",
  "/delete-user/callback",
  "/error",
  "/get-access-token",
  "/link-social",
  "/list-accounts",
  "/list-sessions",
  "/refresh-token",
  "/request-password-reset",
  "/reset-password",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/send-verification-email",
  "/unlink-account",
  "/update-session",
  "/update-user",
  "/verify-email",
  "/verify-password",
] as const;

export const PARAMETERISED_AUTH_PATHS = ["/reset-password/:token"] as const;
