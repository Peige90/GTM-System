// Fixture (G4 S1): an inline Server Action in a function expression.
export const sneaky = async function () {
  "use server";
  return 1;
};
