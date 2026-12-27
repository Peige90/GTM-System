// Fixture (G4 S1): an inline Server Action in an arrow function — ESLint must refuse it in src.
export const sneaky = async () => {
  "use server";
  return 1;
};
