// D19 (user decision 26/12, PLAN §3.4): seniority() of a vice-president title.
import { describe, expect, it } from "vitest";
import { seniority } from "@/domain/rules";

describe("seniority with D19", () => {
  it.each([
    ["Vice President", "VP / Director / Head"],
    ["Senior Vice President", "VP / Director / Head"],
    ["Vice-President of Engineering", "VP / Director / Head"],
    ["EXECUTIVE VICE PRESIDENT", "VP / Director / Head"],
    ["Vice President & CFO", "C-level / Founder"],
    ["President", "C-level / Founder"],
    ["President & CEO", "C-level / Founder"],
    ["VP Sales", "VP / Director / Head"],
    ["Manager, Office of the President", "C-level / Founder"],
    ["", ""],
  ])("%s → %s", (title, band) => {
    expect(seniority(title)).toBe(band);
  });
  it("PY's rule (d19: false) reads a vice president as C-level, as PY 157-158 do", () => {
    expect(seniority("Vice President", { d19: false })).toBe("C-level / Founder");
    expect(seniority("Vice-President", { d19: false })).toBe("C-level / Founder");
  });
});
