"use \u0073erver";
// Fixture (G4 S1 re-review): a unicode escape decodes to the directive (Next.js SWC treats it as one).
export async function evil() {
  return 1;
}
