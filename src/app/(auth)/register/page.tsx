import { RegisterForm } from "@/components/auth/register-form";

// Public page: no guard (registry: public). Sign-up posts to /api/auth/sign-up/email.
export default function RegisterPage() {
  return <RegisterForm />;
}
