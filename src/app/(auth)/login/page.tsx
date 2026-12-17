import { LoginForm } from "@/components/auth/login-form";

// Public page: no guard (registry: public). Sign-in posts to /api/auth/sign-in/email.
export default function LoginPage() {
  return <LoginForm />;
}
