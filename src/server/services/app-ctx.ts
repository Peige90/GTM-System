// The service context of a request: the guard's Actor and the app's database
// handle (APP_DATABASE_URL, gtm_app). Server Actions and route handlers may not
// import the database client themselves (lint), so they build it here.
import "server-only";
import type { Actor } from "../auth/guards";
import { getDb } from "../db/client";
import type { ServiceCtx } from "./context";

export function serviceCtxFor(actor: Actor): ServiceCtx {
  return { actor: { userId: actor.userId, role: actor.role }, db: getDb(), tz: process.env.APP_TIMEZONE };
}
