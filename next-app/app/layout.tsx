import type { Metadata, Viewport } from "next";
import "./globals.css";
import PwaRegister from "./pwa-register";
import InstallApp from "./install-app";

export const metadata: Metadata = {
  title: "SMART MONEY RADAR — Multi-chain Wallet Intelligence",
  description: "Read-only smart money and sniper wallet monitoring across Solana, Ethereum, BNB Chain and Base. No wallet connection or trade execution.",
  applicationName: "SMART MONEY RADAR",
  manifest: "/BTC-RADAR/manifest.json",
  appleWebApp: { capable: true, title: "SMART MONEY", statusBarStyle: "black-translucent" },
  icons: { icon: "/BTC-RADAR/icons/icon.svg", shortcut: "/BTC-RADAR/icons/icon.svg", apple: "/BTC-RADAR/icons/icon.svg" },
};
export const viewport: Viewport = { themeColor: "#080d18", width: "device-width", initialScale: 1, viewportFit: "cover" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ar" dir="rtl"><body><PwaRegister /><InstallApp />{children}</body></html>;
}