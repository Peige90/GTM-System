import { connection } from "next/server";
import { LoginForm } from "@/components/auth/login-form";
import { googleSignInEnabled } from "@/server/auth/auth";

// Public page: no guard (registry: public). Sign-in posts to /api/auth/sign-in/email;
// "Sign in with Google" (only when GOOGLE_CLIENT_ID/SECRET are set, read per request) to /api/auth/sign-in/social.
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  await connection();
  const { error } = await searchParams;
  return <LoginForm google={googleSignInEnabled()} errorCode={typeof error === "string" ? error.slice(0, 64) : null} />;
}
