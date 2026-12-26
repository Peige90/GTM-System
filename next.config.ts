import type { NextConfig } from "next";

// Security headers on every response. The CSP deliberately has no script-src
// (Next's inline bootstrap scripts would need nonces); it blocks framing,
// <base> hijacking, foreign form targets and plugins.
const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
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
