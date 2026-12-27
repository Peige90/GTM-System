"use server";
// Prospect edits from the UI (PLAN M5.5, D13): every call goes through
// services/records with the admin's ServiceCtx. updateFieldsAction returns
// `{ kind: "updated" }` or the D13 collision with display labels; step 2 passes
// the confirmation of step 1 back (STALE when data_version moved).
import { z } from "zod";
import { readCtx } from "../queries/context";
import { describeCollision } from "../queries/detail";
import { serviceCtxFor } from "../services/app-ctx";
import * as records from "../services/records";
import { adminAction } from "./wrap";

const Confirm = z
  .strictObject({
    confirmMergeWith: z.uuid().optional(),
    confirmProspectMerges: z.array(z.uuid()).max(500).optional(),
    expectedDataVersion: z.int().nonnegative().optional(),
  })
  .default({});

export const updateFieldsAction = adminAction(async (actor, id: string, patch: unknown, confirm?: unknown) => {
  const out = await records.updateFields(serviceCtxFor(actor), "prospect", id, patch, Confirm.parse(confirm));
  return out.kind === "key_collision" ? describeCollision(readCtx(actor), "prospect", out) : out;
});

export const setStatusAction = adminAction(async (actor, id: string, status: unknown) => records.setStatus(serviceCtxFor(actor), "prospect", id, status));

export const setOutcomeAction = adminAction(async (actor, id: string, outcome: unknown) => records.setOutcome(serviceCtxFor(actor), "prospect", id, outcome));

export const setNextActionAction = adminAction(async (actor, id: string, next: unknown) => records.setNextAction(serviceCtxFor(actor), "prospect", id, next));

export const unlockFieldAction = adminAction(async (actor, id: string, field: unknown) => records.unlockField(serviceCtxFor(actor), "prospect", id, field));
