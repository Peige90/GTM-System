import Link from "next/link";

// Public page: no guard (registry: public).
export default function PendingPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-card-title font-semibold">Waiting for approval</h1>
      <p>Your account was created. An admin has to approve it before you can sign in.</p>
      <p className="text-meta text-cool-gray">Ask your admin to approve your account, then sign in again.</p>
      <Link href="/login" className="inline-block font-medium text-leaf hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
