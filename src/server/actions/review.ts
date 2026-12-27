"use server";
// Review & data (PLAN M5.7): answer a merge review, Yes (merge B into A) or No.
import { serviceCtxFor } from "../services/app-ctx";
import { decide } from "../services/review";
import { adminAction } from "./wrap";

export const decideAction = adminAction(async (actor, reviewId: string, answer: unknown) => decide(serviceCtxFor(actor), reviewId, answer));
