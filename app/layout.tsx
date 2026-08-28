import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hermes OS — Mission Control",
  description: "Mission-to-outcome control plane for the Hermes agent runtime.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
