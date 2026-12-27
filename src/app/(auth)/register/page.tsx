import { connection } from "next/server";
import { RegisterForm } from "@/components/auth/register-form";
import { googleSignInEnabled } from "@/server/auth/auth";

// Public page: no guard (registry: public). Sign-up posts to /api/auth/sign-up/email;
// the Google option (only when configured) starts the same flow as the login page.
export default async function RegisterPage() {
  await connection();
  return <RegisterForm google={googleSignInEnabled()} />;
}
