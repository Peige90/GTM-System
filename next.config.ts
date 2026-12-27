import type { NextConfig } from "next";

// Security headers on every response. This baseline CSP (API routes, static
// files) blocks framing, <base> hijacking, foreign form targets and plugins;
// pages also get the nonce-based script policy from src/proxy.ts (both apply).
// HSTS: two years, subdomains; browsers ignore it over plain http (local e2e).
const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  // exceljs (import upload) is required from node_modules at run time, not bundled: its
  // unzipper dependency has an optional `require('@aws-sdk/client-s3')` the bundler cannot resolve.
  serverExternalPackages: ["exceljs"],
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
