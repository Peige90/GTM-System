"use server";
// Goals (PLAN M5.9): targets, the admin's actual override, Mark as final.
import { z } from "zod";
import { serviceCtxFor } from "../services/app-ctx";
import * as goals from "../services/goals";
import { adminAction } from "./wrap";

export const setTargetAction = adminAction(async (actor, key: unknown, target: unknown) => goals.setTarget(serviceCtxFor(actor), key, target));

export const setActualAction = adminAction(async (actor, key: unknown, value: unknown) => goals.setActual(serviceCtxFor(actor), key, value));

/** Marks every goal key given as final (the page sends the year's draft goals); each key is its own transaction. */
export const markFinalAction = adminAction(async (actor, keys: unknown) => {
  const list = z.array(z.unknown()).min(1).max(40).parse(keys);
  const ctx = serviceCtxFor(actor);
  for (const k of list) await goals.markFinal(ctx, k);
  return { marked: list.length };
});
