import { requireUser } from "@/server/auth/guards";

export default async function HomePage() {
  const actor = await requireUser();
  return (
    <section>
      <p className="eyebrow text-cool-gray">Dashboard</p>
      <h1 className="text-title">Welcome, {actor.name}</h1>
      <p className="mt-2 text-meta text-cool-gray">
        Signed in as {actor.role}. The dashboard arrives in a later milestone.
      </p>
    </section>
  );
}
