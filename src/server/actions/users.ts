"use server";
// Users (PLAN M5.10, §3.5): every command is one transaction in services/users
// (status, ban, role, password, sessions, user_audit). The temporary password is
// returned once to the admin's browser and never logged.
import { serviceCtxFor } from "../services/app-ctx";
import * as users from "../services/users";
import { adminAction } from "./wrap";

export const approveAction = adminAction(async (actor, userId: string) => users.approve(serviceCtxFor(actor), userId));

export const rejectAction = adminAction(async (actor, userId: string) => users.reject(serviceCtxFor(actor), userId));

export const rejectManyAction = adminAction(async (actor, userIds: string[]) => users.rejectMany(serviceCtxFor(actor), userIds));

export const disableAction = adminAction(async (actor, userId: string) => users.disable(serviceCtxFor(actor), userId));

export const enableAction = adminAction(async (actor, userId: string) => users.enable(serviceCtxFor(actor), userId));

export const changeRoleAction = adminAction(async (actor, userId: string, role: unknown) => users.changeRole(serviceCtxFor(actor), userId, role));

export const setTempPasswordAction = adminAction(async (actor, userId: string) => {
  const out = await users.setTempPassword(serviceCtxFor(actor), userId);
  return { password: out.password, expiresAt: out.expiresAt.toISOString() };
});
