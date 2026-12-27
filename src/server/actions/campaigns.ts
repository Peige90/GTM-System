"use server";
// Campaigns (PLAN M5.8): create a campaign (a tag with dates) and edit its dates.
import { serviceCtxFor } from "../services/app-ctx";
import * as campaigns from "../services/campaigns";
import { adminAction } from "./wrap";

export const createCampaignAction = adminAction(async (actor, name: unknown, dates: unknown) => campaigns.createCampaign(serviceCtxFor(actor), name, dates));

export const setDatesAction = adminAction(async (actor, tagId: unknown, dates: unknown) => campaigns.setDates(serviceCtxFor(actor), tagId, dates));
