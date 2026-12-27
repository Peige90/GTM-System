// Fixture (G4 S1): an inline Server Action in an object method.
export const handlers = {
  async save() {
    "use server";
    return 1;
  },
};
