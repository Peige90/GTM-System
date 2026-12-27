// Fixture (G4 S1 re-review): an escaped inline directive in a function body.
export const evil = async () => {
  "use\u0020server";
  return 1;
};
