"use server";
// Tags on accounts and prospects (PLAN M5.4 bulk tag, M5.5 detail): one event
// per record that changed (AC-10). `tag` is a tag id, or `{ name }` for a new tag.
import { serviceCtxFor } from "../services/app-ctx";
import * as tags from "../services/tags";
import { adminAction } from "./wrap";

type Entity = tags.TagEntity;

export const addTagAction = adminAction(async (actor, entity: Entity, id: string, tag: tags.TagInput) => tags.addTag(serviceCtxFor(actor), entity, id, tag));

/** Removes the tag from one record or from every selected record. */
export const removeTagAction = adminAction(async (actor, entity: Entity, ids: string[], tagId: string) => tags.bulkUntag(serviceCtxFor(actor), entity, ids, tagId));

export const bulkTagAction = adminAction(async (actor, entity: Entity, ids: string[], tag: tags.TagInput) => tags.bulkTag(serviceCtxFor(actor), entity, ids, tag));
