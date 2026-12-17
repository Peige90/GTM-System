import { describe, expect, it } from "vitest";
import { isCronAuthorized } from "@/server/cron/secret";

const secret = "s3cr3t-value-for-unit-tests-0123";

describe("isCronAuthorized (M0.9)", () => {
  it("accepts the exact bearer secret", () => {
    expect(isCronAuthorized(`Bearer ${secret}`, secret)).toBe(true);
  });
  it("rejects a missing header, a wrong secret and a different scheme", () => {
    expect(isCronAuthorized(null, secret)).toBe(false);
    expect(isCronAuthorized(`Bearer ${secret}x`, secret)).toBe(false);
    expect(isCronAuthorized(secret, secret)).toBe(false);
    expect(isCronAuthorized(`bearer ${secret}`, secret)).toBe(false);
  });
  it("fails closed when no secret (or a too-short one) is configured", () => {
    expect(isCronAuthorized("Bearer ", undefined)).toBe(false);
    expect(isCronAuthorized("Bearer undefined", undefined)).toBe(false);
    expect(isCronAuthorized("Bearer ", "")).toBe(false);
    expect(isCronAuthorized("Bearer short", "short")).toBe(false);
  });
});
