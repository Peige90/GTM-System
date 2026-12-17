export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper px-4 py-12">
      <div className="w-full max-w-[420px] rounded-card border border-line bg-white p-10 shadow-[0_1px_2px_rgba(0,30,43,0.04)]">
        <div className="mb-8">
          <p className="eyebrow text-forest">GTM System</p>
          <p className="font-serif text-heading leading-tight text-forest">Pipeline</p>
        </div>
        {children}
      </div>
    </main>
  );
}
