import "server-only";
import { getDb } from "../db/client";
import { createAuth, type Auth } from "./config";
import { readGoogleEnv } from "./policy";

let instance: Auth | undefined;

/** The app's Better Auth instance, created on first use so `next build` needs no secrets. */
export function getAuth(): Auth {
  if (instance) return instance;
  const baseURL = process.env.BETTER_AUTH_URL;
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!baseURL) throw new Error("BETTER_AUTH_URL is not set.");
  if (!secret || secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be set (at least 32 characters).");
  instance = createAuth(getDb(), { baseURL, secret, google: readGoogleEnv(process.env) });
  return instance;
}

/** Whether the login and register pages offer "Sign in with Google" (both GOOGLE_* variables set; read at request time). */
export function googleSignInEnabled(): boolean {
  return readGoogleEnv(process.env) !== null;
}
