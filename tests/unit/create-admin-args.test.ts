// create-admin argv and the --google-only checks (user request 28/12). Synthetic addresses only.
import { describe, expect, it } from "vitest";
import { parseCreateAdminArgs, validateGoogleOnlyAdmin } from "../../scripts/lib/create-admin-core";

describe("parseCreateAdminArgs", () => {
  it("the password mode takes only --target and asks for the rest", () => {
    expect(parseCreateAdminArgs([])).toEqual({ googleOnly: false });
    expect(parseCreateAdminArgs(["--target", "production"])).toEqual({ googleOnly: false });
    expect(() => parseCreateAdminArgs(["--email", "owner.synthetic@gmail.com"])).toThrow(/go with --google-only/);
    expect(() => parseCreateAdminArgs(["--name", "Owner"])).toThrow(/go with --google-only/);
  });

  it("--google-only needs --email; --name defaults to Admin; flags in any order", () => {
    expect(parseCreateAdminArgs(["--google-only", "--email", "owner.synthetic@gmail.com", "--name", "Owner Synthetic"])).toEqual({
      googleOnly: true,
      email: "owner.synthetic@gmail.com",
      name: "Owner Synthetic",
    });
    expect(parseCreateAdminArgs(["--target", "production", "--email", "owner.synthetic@gmail.com", "--google-only"])).toEqual({
      googleOnly: true,
      email: "owner.synthetic@gmail.com",
      name: "Admin",
    });
    expect(() => parseCreateAdminArgs(["--google-only"])).toThrow(/needs --email/);
    expect(() => parseCreateAdminArgs(["--google-only", "--email"])).toThrow(/--email needs a value/);
    expect(() => parseCreateAdminArgs(["--google-only", "--email", "--name", "X"])).toThrow(/--email needs a value/);
  });

  it("refuses unknown arguments, a password flag included", () => {
    expect(() => parseCreateAdminArgs(["--password", "x"])).toThrow(/Unknown argument --password/);
    expect(() => parseCreateAdminArgs(["--google-only", "--email", "owner.synthetic@gmail.com", "extra"])).toThrow(/Unknown argument extra/);
  });
});

describe("validateGoogleOnlyAdmin", () => {
  it("accepts an @gmail.com address after normalising", () => {
    expect(validateGoogleOnlyAdmin({ email: "  Owner.Synthetic@GMAIL.com ", name: "Owner" })).toBeNull();
  });

  it.each(["owner.synthetic@example.test", "owner.synthetic@gmail.example", "owner.synthetic@googlemail.com", "owner.synthetic@gmail.com.example.test"])(
    "refuses %s and says why",
    (email) => {
      expect(validateGoogleOnlyAdmin({ email, name: "Owner" })).toMatch(/needs an @gmail\.com address.*GOOGLE_ADMIN_SUBS/);
    },
  );

  it("refuses an invalid email or an empty name", () => {
    expect(validateGoogleOnlyAdmin({ email: "not-an-email", name: "Owner" })).toMatch(/valid email/);
    expect(validateGoogleOnlyAdmin({ email: "owner.synthetic@gmail.com", name: "  " })).toMatch(/name/);
  });
});
