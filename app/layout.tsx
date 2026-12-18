import type { Metadata, Viewport } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import "@livekit/components-styles";
import "./globals.css";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import SplashScreen from "@/components/SplashScreen";

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-heading",
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
});

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || "https://huss-six.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Huss — Watch Together",
    template: "%s | Huss",
  },
  description:
    "Watch YouTube, direct links, local files, or shared screens together in real time with voice and video chat.",
  applicationName: "Huss",
  icons: {
    icon: [
      { url: "/icons/icon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/huss-mark.svg", type: "image/svg+xml" },
    ],
    shortcut: ["/icons/icon-32.png"],
    apple: [
      {
        url: "/icons/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  openGraph: {
    type: "website",
    siteName: "Huss",
    url: "/",
    title: "Huss — Watch Together",
    description:
      "Watch YouTube, direct links, local files, or shared screens together in real time with voice and video chat.",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "Huss — Watch Together in Sync",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Huss — Watch Together",
    description:
      "Watch YouTube, direct links, local files, or shared screens together in real time with voice and video chat.",
    images: ["/opengraph-image"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${plusJakartaSans.variable} ${inter.variable} dark h-full antialiased`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("huss_theme");if(t){document.documentElement.dataset.theme=t;}if(sessionStorage.getItem("huss_splash_seen")==="1"||window.matchMedia("(prefers-reduced-motion: reduce)").matches){document.documentElement.dataset.skipSplash="1";}}catch(e){}})();`,
          }}
        />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-full flex flex-col bg-[var(--huss-bg)] text-zinc-100 selection:bg-amber-500/30 selection:text-amber-200"
      >
        <SplashScreen />
        <ServiceWorkerRegister />
        {children}
      </body>
    </html>
  );
}
