"use server";
// Notes and research entries on the timeline (PLAN M5.5): create, edit, soft
// delete. services/notes enforces that only entries a person wrote by hand change.
import { serviceCtxFor } from "../services/app-ctx";
import * as notes from "../services/notes";
import { adminAction } from "./wrap";

export const createEntryAction = adminAction(async (actor, entry: unknown) => notes.createEntry(serviceCtxFor(actor), entry));

export const updateEntryAction = adminAction(async (actor, id: string, patch: unknown) => notes.updateEntry(serviceCtxFor(actor), id, patch));

export const deleteEntryAction = adminAction(async (actor, id: string) => notes.deleteEntry(serviceCtxFor(actor), id));
