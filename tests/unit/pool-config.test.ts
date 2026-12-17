import { describe, expect, it } from "vitest";
import { buildPoolConfig } from "@/server/db/pool-config";

describe("buildPoolConfig", () => {
  it("allows localhost without TLS outside production", () => {
    const c = buildPoolConfig("postgres://u:p@localhost:5432/db", { vercelEnv: undefined });
    expect(c.ssl).toBe(false);
    expect(c.max).toBe(3);
    expect(buildPoolConfig("postgres://u:p@127.0.0.1/db", { vercelEnv: "preview" }).ssl).toBe(false);
  });

  it.each([undefined, "preview", "development"])("refuses a remote host when VERCEL_ENV=%s", (env) => {
    expect(() => buildPoolConfig("postgres://u:p@db.example.test/db?sslmode=require", { vercelEnv: env })).toThrow(
      /non-local/,
    );
  });

  it("strips sslmode and forces verified TLS for a remote host in production", () => {
    const c = buildPoolConfig("postgres://u:p@ep-x-pooler.example.test/db?sslmode=disable&channel_binding=require", {
      vercelEnv: "production",
    });
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(c.connectionString).not.toMatch(/sslmode/);
    expect(c.connectionString).toMatch(/channel_binding=require/);
    expect(c.enableChannelBinding).toBe(true);
  });

  it("keeps plain SCRAM (no channel binding) for local hosts, and accepts channel_binding=require there", () => {
    const c = buildPoolConfig("postgres://u:p@127.0.0.1:5432/db?channel_binding=require", { vercelEnv: undefined });
    expect(c.enableChannelBinding).toBe(false);
    expect(c.connectionString).toMatch(/channel_binding=require/);
  });

  it("rejects missing or non-postgres URLs", () => {
    expect(() => buildPoolConfig(undefined, { vercelEnv: undefined })).toThrow(/not set/);
    expect(() => buildPoolConfig("mysql://localhost/db", { vercelEnv: undefined })).toThrow(/postgres/);
  });

  it.each(["host=db.example.com", "hostaddr=10.0.0.9", "port=6543", "sslrootcert=/tmp/x", "foo=bar"])(
    "refuses query parameter %s (could bypass the host check or TLS)",
    (param) => {
      expect(() => buildPoolConfig(`postgres://u:p@localhost:5432/db?${param}`, { vercelEnv: undefined })).toThrow(
        /not allowed/,
      );
    },
  );

  it("refuses ?host= even in production", () => {
    expect(() =>
      buildPoolConfig("postgres://u:p@ep-x-pooler.example.test/db?host=db.example.com", { vercelEnv: "production" }),
    ).toThrow(/not allowed/);
  });
});
