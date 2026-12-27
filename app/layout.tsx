import type { Metadata, Viewport } from "next";
import Image from "next/image";
import { Suspense } from "react";
import localFont from "next/font/local";
import "./globals.css";
import "./workspace-v5.css";
import { AppShellGate } from "@/components/rextora/shell/AppShellGate";

const sans = localFont({
  src: "./fonts/plus-jakarta-sans/PlusJakartaSans-wght.ttf",
  weight: "200 800",
  style: "normal",
  variable: "--font-sans",
  display: "swap",
  adjustFontFallback: "Arial",
});

const SOCIAL_PREVIEW = "/brand/rextora-share-1200x630-v2.png";
const FULL_LOGO = "/brand/rextora-v2-horizontal-v5.svg";
const PRODUCT_TITLE = "Rextora — AI Quant Research Lab";
const PRODUCT_DESCRIPTION =
  "AI Trading Employee가 실제 저장된 탐색·백테스트 근거를 정리합니다. 추천 검토와 모의매매 시작은 사용자 승인 후 진행됩니다.";

export const metadata: Metadata = {
  metadataBase: new URL("https://rextora.com"),
  title: PRODUCT_TITLE,
  description: PRODUCT_DESCRIPTION,
  applicationName: "Rextora",
  icons: {
    icon: [
      { url: "/icons/favicon-v6.ico", sizes: "any", type: "image/x-icon" },
      { url: "/icons/favicon-16-v6.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/favicon-32-v6.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192-v6.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/rextora-v2-mark-v6.svg", type: "image/svg+xml" },
    ],
    shortcut: [{ url: "/icons/favicon-v6.ico", type: "image/x-icon" }],
    apple: [
      { url: "/icons/apple-touch-icon-180-v6.png", sizes: "180x180", type: "image/png" },
    ],
  },
  appleWebApp: {
    capable: true,
    title: "Rextora",
    statusBarStyle: "black-translucent",
  },
  openGraph: {
    title: PRODUCT_TITLE,
    description: PRODUCT_DESCRIPTION,
    url: "https://rextora.com",
    siteName: "Rextora",
    type: "website",
    locale: "ko_KR",
    images: [
      {
        url: SOCIAL_PREVIEW,
        width: 1200,
        height: 630,
        alt: "Rextora — AI Trading Employee",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: PRODUCT_TITLE,
    description: PRODUCT_DESCRIPTION,
    images: [SOCIAL_PREVIEW],
  },
};

export const viewport: Viewport = {
  themeColor: "#080d13",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" className={sans.variable}>
      <head>
        <style>{`
          .dashboard-shell{display:grid;grid-template-columns:221px minmax(0,1fr);min-height:100vh}
          .rextora-mobile-header{display:none}
          @media(min-width:1180px) and (max-width:1399px){
            .dashboard-shell{grid-template-columns:92px minmax(0,1fr)}
          }
          @media(max-width:1179px){
            .dashboard-shell{display:block}
            .rextora-desktop-sidebar{display:none!important}
            .rextora-mobile-header{display:block}
          }
          #rextora-launch{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:#0a0f16}
          #rextora-launch img{width:min(256px,64vw);height:auto;object-fit:contain}
          .rextora-launch-screen{min-height:100vh;display:grid;place-items:center;background:#0a0f16}
          .rextora-launch-screen img{width:min(256px,64vw);height:auto;object-fit:contain}
        `}</style>
      </head>
      <body>
        <Suspense
          fallback={
            <div id="rextora-launch" data-testid="rextora-launch-branding">
              <Image
                src={FULL_LOGO}
                alt="Rextora"
                width={397}
                height={64}
                unoptimized
              />
            </div>
          }
        >
          <AppShellGate>{children}</AppShellGate>
        </Suspense>
      </body>
    </html>
  );
}
