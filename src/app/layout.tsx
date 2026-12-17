import type { Metadata } from "next";
import { Inter, Source_Code_Pro, Source_Serif_4 } from "next/font/google";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin", "vietnamese"] });
const sourceSerif = Source_Serif_4({ variable: "--font-source-serif", subsets: ["latin", "vietnamese"] });
const sourceCode = Source_Code_Pro({ variable: "--font-source-code", subsets: ["latin", "vietnamese"] });

export const metadata: Metadata = {
  title: "GTM System",
  description: "Pipeline workspace",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${sourceSerif.variable} ${sourceCode.variable}`}>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
