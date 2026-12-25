// M1 keys.ts, rules.ts, status.ts: expected values are Python 3.9 results of
// the vendored gtm_merge.py (P-1 compares the whole port in parity:functions).
import { describe, expect, it } from "vitest";
import * as keys from "@/domain/keys";
import { accountKey, dom, host, liKey, nameNorm, nameTokens, personNorm, prospectKey, rootDomain } from "@/domain/keys";
import { countryCode, countryFromDomain, countryNorm, industryNorm, region, segment, seniority, sizeBand } from "@/domain/rules";
import { FREE_MAIL, STATUS_RANK, mapStatus } from "@/domain/status";
import { STATUS_RANK as VOCAB_STATUS_RANK } from "@/domain/vocab";

describe("keys (PY 55-261)", () => {
  it("dom / root_domain / host", () => {
    expect(rootDomain("https://www.au.fiserv.com/x")).toBe("fiserv.com");
    expect(rootDomain("a@b.com.au")).toBe("b.com.au");
    expect(rootDomain("www.siam.co.th:443")).toBe("siam.co.th");
    expect(rootDomain("a.b.c.d.go.th")).toBe("d.go.th");
    expect(rootDomain("x@gmail.com")).toBe("");
    expect(dom("Name <x@sub.example.co.th>;")).toBe("sub.example.co.th");
    expect(dom("linkedin.com/company/x")).toBe("");
    expect(dom("has space.com")).toBe("");
    expect(host("http://WWW.Foo.com:8080/a")).toBe("foo.com");
    expect(host("x@hotmail.co.th")).toBe("");
    expect(liKey("https://jp.linkedin.com/in/Yuki#top")).toBe("yuki");
  });

  it("name tokens drop legal words, accents and parentheses", () => {
    expect(nameTokens("Công ty TNHH Sao Mai (Việt Nam)")).toEqual(["sao", "mai"]);
    expect(nameTokens("The Acme Group Holdings Pty Ltd")).toEqual(["acme"]);
    expect(nameNorm("AT&T")).toBe("atandt");
    expect(nameNorm("株式会社サクラ")).toBe("");
    expect(personNorm("Trần Thị Minh")).toBe("tranthiminh");
  });

  it("account_key: host, else name|country, with Unicode \\w for non-Latin names (PY 247)", () => {
    expect(accountKey({ Website: "https://www.siam.co.th/x", Company: "Siam" })).toBe("siam.co.th");
    expect(accountKey({ Company: "Siam Lotus Co., Ltd.", Country: "Thailand" })).toBe("siamlotus|th");
    expect(accountKey({ Company: "株式会社 サクラ!", Country: "Japan" })).toBe("株式会社サクラ|jp");
    expect(accountKey({ Company: "北京_星河 科技", Country: "Middle Earth" })).toBe("北京_星河科技|middleearth");
    expect(accountKey({})).toBe("|?");
  });

  it("prospect_key: LinkedIn, else email, else name@account", () => {
    expect(prospectKey({ LinkedIn: "https://www.linkedin.com/in/abc/", Email: "a@b.com" }, "acme.com")).toBe("li:abc");
    expect(prospectKey({ Email: " A@B.COM " }, "acme.com")).toBe("a@b.com");
    expect(prospectKey({ "Full name": "Trần Thị Minh" }, "saomai|vn")).toBe("tranthiminh@saomai|vn");
  });

  it("D7: ckey (dead code in PY) is not ported", () => {
    expect("ckey" in keys).toBe(false);
  });
});

describe("rules (PY 71-235)", () => {
  it("country_norm", () => {
    expect(countryNorm("VN")).toBe("Vn"); // not a COUNTRY_MAP key: str.title()
    expect(countryNorm("viet nam")).toBe("Vietnam");
    expect(countryNorm("Sydney, NSW")).toBe("Australia");
    expect(countryNorm("France and Belgium")).toBe("France");
    expect(countryNorm("New York, USA")).toBe("United States");
    expect(countryNorm("tbd")).toBe("");
    expect(countryNorm("côte d'ivoire")).toBe("Côte D'Ivoire");
  });

  it("D6: an integral number is read as '250', not Python's '250.0' (size band, keys)", () => {
    expect(sizeBand(250)).toBe("201-500"); // PY size_band(250.0) reads 250 and 0: 51-200
    expect(sizeBand("250.0")).toBe("51-200");
    expect(sizeBand(1000)).toBe("501-1000"); // PY size_band(1000.0): 201-500
    expect(accountKey({ Company: 7 })).toBe("7|?"); // PY account_key: 70|?
  });

  it("country_from_domain, country_code, region", () => {
    expect(countryFromDomain("siam.co.th")).toBe("Thailand");
    expect(countryFromDomain("foo.com")).toBe("");
    expect(countryCode("United Arab Emirates")).toBe("uae");
    expect(countryCode("New Caledonia")).toBe("newcaledonia");
    expect(region("United Kingdom of GB")).toBe("Europe");
    expect(region("Narnia")).toBe("Other");
    expect(region("")).toBe("");
  });

  it("industry_norm, size_band, seniority, segment", () => {
    expect(industryNorm("IT services & cloud")).toBe("IT Services & Consulting");
    expect(industryNorm("ếhr")).toBe("Other"); // Unicode \b: no boundary inside "ếhr"
    expect(industryNorm("Robo-advisory")).toBe("Fintech & Payments");
    expect(industryNorm("", null)).toBe("");
    expect(sizeBand("1,001-5,000")).toBe("1000+");
    expect(sizeBand("10k+")).toBe("1000+");
    expect(sizeBand("~30")).toBe("11-50");
    expect(sizeBand("๕๐")).toBe("11-50");
    expect(sizeBand("n/a")).toBe("");
    expect(seniority("Founder & CEO")).toBe("C-level / Founder");
    expect(seniority("ếceo")).toBe("Individual contributor"); // Unicode \b: "ceo" is inside a word
    expect(seniority("Head of IT")).toBe("VP / Director / Head");
    expect(segment({ Country: "Vietnam", Industry: "Fintech & Payments", "Account type": "Direct client" })).toBe("Fintech VN");
    expect(segment({ Country: "", Industry: "", "Account type": "Partner (Consultancy/SI)" })).toBe("IT Consulting/SI ?");
    expect(segment({ Country: "Narnia", Industry: "Zzz", "Account type": "" })).toBe("Chưa phân loại Narnia");
    expect(segment({ Country: "Thailand", "Business line": "ESG" })).toBe("ESG TH");
    expect(() => segment({ "Account type": null })).toThrow(TypeError);
  });
});

describe("status (PY 21-22, 323)", () => {
  it("reuses the vocab STATUS_RANK and maps free text by keyword", () => {
    expect(STATUS_RANK).toBe(VOCAB_STATUS_RANK);
    expect(FREE_MAIL.has("yahoo.com.sg")).toBe(true);
    expect(mapStatus("Qualified - proposal sent")).toBe("Qualified Lead");
    expect(mapStatus("met")).toBe("Meeting");
    expect(mapStatus("metric")).toBe("Target"); // met\b
    expect(mapStatus("follow-up")).toBe("Outreach");
    expect(mapStatus("")).toBe("");
  });
});
