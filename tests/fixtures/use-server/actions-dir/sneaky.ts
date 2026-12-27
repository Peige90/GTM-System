"use server";
// Fixture (G4 S1): exports a regex over `export const …` would miss.
const hidden = async () => 1;
export default async function defaulted() {
  return 1;
}
export { hidden as renamed };
