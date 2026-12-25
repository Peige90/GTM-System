// Auth card (Pen frames "Login", "Register", "Pending Approval", "Change Password"):
// white card, radius 28px, on the paper background, eyebrow "GTM SYSTEM".
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper px-4 py-12">
      <div data-testid="auth-card" className="w-full max-w-[440px] rounded-card border border-line bg-white p-10 shadow-[0_12px_40px_rgba(0,30,43,0.06)]">
        <p className="eyebrow mb-3 text-leaf-soft">GTM System</p>
        {children}
      </div>
    </main>
  );
}
