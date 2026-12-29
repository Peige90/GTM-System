import Link from "@/components/app-link";

// The app's 404 (also what non-admins get for admin pages: requireAdmin → notFound()).
// Replaces Next.js's built-in page, whose inline <style> has no CSP nonce (G4 security S5).
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper px-4">
      <div className="max-w-md rounded-card border border-line bg-white p-10 text-center">
        <p className="eyebrow text-leaf-soft">404</p>
        <h1 className="mt-2 font-serif text-heading text-forest">This page could not be found.</h1>
        <p className="mt-2 text-meta text-cool-gray">The address may be old, or the page is only for admins.</p>
        <Link href="/" className="mt-6 inline-block rounded-xl bg-neon px-4 py-2 text-meta font-semibold text-forest hover:brightness-95">
          Back to the dashboard
        </Link>
      </div>
    </main>
  );
}
