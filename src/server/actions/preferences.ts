"use server";
// Column picker (PLAN M5.4, AC-18, P-8): each user saves their own visible
// columns per list mode. Viewers too; not business data (no data_version).
import { serviceCtxFor } from "../services/app-ctx";
import { saveColumns } from "../services/preferences";
import { userAction } from "./wrap";

export const saveColumnsAction = userAction(async (actor, mode: unknown, columns: unknown) => saveColumns(serviceCtxFor(actor), mode, columns));
