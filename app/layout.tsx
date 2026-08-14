import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Market Battlefield",
  description: "Choose crypto assets and turn their live multi-exchange order books into interactive 3D market battlefields.",
  other: {
    "codex-preview": "development",
  },
  icons: {
    icon: [{ url: "/favicon-tab-logo.png", type: "image/png" }, { url: "/favicon.ico" }],
    shortcut: ["/favicon.ico", "/favicon-tab-logo.png"],
    apple: "/apple-touch-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        {children}
      </body>
    </html>
  );
}
