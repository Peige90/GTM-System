// Suspense boundary for (app) pages: they read the session at request time.
export default function Loading() {
  return <p className="text-meta text-cool-gray">Loading…</p>;
}
