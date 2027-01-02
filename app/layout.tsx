import type { Metadata, Viewport } from "next";
import AndroidBack from "@/components/AndroidBack";
import "./globals.css";

export const metadata: Metadata = {
  title: "Transcription Audio",
  description: "Transcrivez vos enregistrements audio en temps réel",
  manifest: "/manifest.json",
  icons: { apple: "/icon-192.png" },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Transcription",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#020617",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="fr">
      <body className="min-h-screen min-h-dvh">
        <AndroidBack />
        {children}
      </body>
    </html>
  );
}
