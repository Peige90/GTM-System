import type { Metadata } from "next";
import { Inter, Source_Code_Pro, Source_Serif_4 } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin", "vietnamese"] });
const sourceSerif = Source_Serif_4({ variable: "--font-source-serif", subsets: ["latin", "vietnamese"] });
const sourceCode = Source_Code_Pro({ variable: "--font-source-code", subsets: ["latin", "vietnamese"] });

export const metadata: Metadata = {
  title: "GTM System",
  description: "Pipeline workspace",
  robots: { index: false, follow: false },
};

/**
 * Every page renders at request time, shell included (G4 security S5). The
 * nonce CSP (src/proxy.ts) needs it: Next.js puts the request's nonce on its
 * scripts only when it renders them, and a prerendered shell (static page or
 * partial prerender) ships scripts without one, which the CSP blocks (Next.js
 * guide "Content Security Policy": nonces need dynamic rendering; PPR is not
 * compatible). `instant = false` allows this blocking root.
 */
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  return (
    <html lang="en" className={`${inter.variable} ${sourceSerif.variable} ${sourceCode.variable}`}>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
