"use server";
import { z } from "zod";
import { changeOwnPasswordNow } from "../auth/change-password";
import { MESSAGES, PASSWORD_MAX, PASSWORD_MIN } from "../auth/policy";
import { AuthError } from "../auth/guards";
import { ActionInputError, userAction } from "./wrap";

const changePasswordInput = z
  .object({
    currentPassword: z.string().min(1, "Enter your current password.").max(PASSWORD_MAX),
    newPassword: z
      .string()
      .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
      .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`),
    confirmPassword: z.string(),
  })
  .refine((v) => v.newPassword === v.confirmPassword, { message: "The new passwords do not match." })
  .refine((v) => v.newPassword !== v.currentPassword, { message: "Choose a password different from the current one." });

/**
 * Change your own password. Allowed while `must_change_password` is set.
 * Everything happens in one transaction (src/server/auth/change-password.ts):
 * the flag is cleared and every other session is signed out; this one stays.
 */
export const changePasswordAction = userAction(
  async (actor, _prev: unknown, formData: FormData): Promise<{ changed: true }> => {
    const parsed = changePasswordInput.safeParse({
      currentPassword: formData.get("currentPassword"),
      newPassword: formData.get("newPassword"),
      confirmPassword: formData.get("confirmPassword"),
    });
    if (!parsed.success) throw new ActionInputError(parsed.error.issues[0]?.message ?? "Invalid input.");
    const result = await changeOwnPasswordNow(
      { userId: actor.userId, sessionId: actor.sessionId },
      parsed.data.currentPassword,
      parsed.data.newPassword,
    );
    if (result === "wrong_password") throw new ActionInputError("The current password is not correct.");
    if (result === "locked") throw new ActionInputError(MESSAGES.passwordChangeLocked);
    if (result === "invalid_password") throw new ActionInputError(`Use ${PASSWORD_MIN}-${PASSWORD_MAX} characters.`);
    if (result === "not_allowed") throw new AuthError(401);
    // No redirect() here: it would render the target in this same request,
    // where the cached session still says must_change_password. The client
    // navigates instead, with a fresh request.
    return { changed: true };
  },
  { allowPasswordChange: true },
);
