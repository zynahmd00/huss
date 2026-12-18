"use client";

import { useEffect, useState } from "react";

const H_PATH =
  "M137 128H201V194.5A119 119 0 0 1 375 300V384H311V300A55 55 0 0 0 201 300V384H137Z";

function HussMarkSvg({
  fill = "#FFFFFF",
  dotFill = "#F43F5E",
  className = "",
}: {
  fill?: string;
  dotFill?: string;
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      className={className}
    >
      <path d={H_PATH} fill={fill} />
      <circle
        cx="266"
        cy="363"
        r="21"
        fill={dotFill}
        className="huss-prism-dot"
      />
    </svg>
  );
}

function HussLockup({
  textColor = "#FFFFFF",
  dotColor = "#F43F5E",
  glowDots = false,
}: {
  textColor?: string;
  dotColor?: string;
  glowDots?: boolean;
}) {
  return (
    <div
      style={{ color: textColor }}
      className="flex items-center justify-center font-heading text-[clamp(3rem,14vw,4.75rem)] font-bold leading-none tracking-[-0.04em] lowercase whitespace-nowrap"
    >
      <span
        aria-hidden="true"
        className="mr-[0.22em] inline-block h-[0.2em] w-[0.2em] shrink-0 rounded-full"
        style={{
          backgroundColor: dotColor,
          boxShadow: glowDots ? `0 0 18px ${dotColor}` : undefined,
        }}
      />
      <span>huss</span>
      <span
        aria-hidden="true"
        className="mb-[0.08em] ml-[0.06em] inline-block h-[0.17em] w-[0.17em] shrink-0 self-end rounded-full"
        style={{
          backgroundColor: dotColor,
          boxShadow: glowDots ? `0 0 14px ${dotColor}` : undefined,
        }}
      />
    </div>
  );
}

export default function SplashScreen() {
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (document.documentElement.dataset.skipSplash === "1") {
      const id = window.setTimeout(() => setDone(true), 0);
      return () => window.clearTimeout(id);
    }

    try {
      sessionStorage.setItem("huss_splash_seen", "1");
    } catch {
      // Ignore restricted storage environments
    }

    const timer = window.setTimeout(() => {
      setDone(true);
    }, 2680);

    return () => window.clearTimeout(timer);
  }, []);

  if (done) return null;

  return (
    <div
      id="huss-splash"
      aria-hidden="true"
      style={{
        backgroundColor: "#09090b",
        backgroundImage:
          "linear-gradient(180deg, #09090b 0%, #050508 55%, #030305 100%)",
      }}
      className="huss-prism-overlay fixed inset-0 z-[9999] flex h-[100lvh] min-h-[100dvh] w-screen items-center justify-center overflow-hidden select-none"
    >
      {/* Beat 1: Refractive Glass Squircle */}
      <div className="huss-prism-squircle-shell pointer-events-none relative flex aspect-square w-[clamp(180px,46vw,230px)] items-center justify-center rounded-[28%] bg-[#0b0b10]/70 shadow-[0_24px_80px_rgba(0,0,0,0.85)] backdrop-blur-xl">
        {/* Outer chromatic dispersion ring */}
        <div
          className="huss-prism-ring-spin pointer-events-none absolute -inset-[2px] rounded-[29%] opacity-90 blur-[2px] mix-blend-screen"
          style={{
            background:
              "conic-gradient(from 0deg, #38BDF8 0deg, #6366F1 75deg, #F43F5E 160deg, #FB923C 230deg, rgba(255,255,255,0.9) 300deg, #38BDF8 360deg)",
            padding: "2.5px",
            WebkitMask:
              "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
            WebkitMaskComposite: "xor",
            maskComposite: "exclude",
          }}
        />
        {/* Crisp white specular arc highlights */}
        <div
          className="huss-prism-specular-spin pointer-events-none absolute inset-0 rounded-[28%] opacity-95 mix-blend-screen"
          style={{
            background:
              "conic-gradient(from 25deg, rgba(255,255,255,0.85) 0deg, rgba(255,255,255,0) 65deg, rgba(255,255,255,0) 180deg, rgba(255,255,255,0.65) 215deg, rgba(255,255,255,0) 275deg, rgba(255,255,255,0.85) 360deg)",
            padding: "1.5px",
            WebkitMask:
              "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
            WebkitMaskComposite: "xor",
            maskComposite: "exclude",
          }}
        />
        {/* Subtle inner glass depth */}
        <div
          className="pointer-events-none absolute inset-0 rounded-[28%]"
          style={{
            background:
              "radial-gradient(circle at 30% 25%, rgba(255,255,255,0.08) 0%, rgba(9,9,11,0) 65%)",
          }}
        />
      </div>

      {/* Beat 1 -> Beat 2: Main h. mark + chromatic ghost clones */}
      <div className="huss-prism-mark-wrap pointer-events-none absolute flex items-center justify-center">
        <HussMarkSvg
          fill="#F43F5E"
          dotFill="#FB923C"
          className="huss-prism-ghost-left pointer-events-none absolute h-auto w-[clamp(180px,46vw,230px)] overflow-visible mix-blend-screen"
        />
        <HussMarkSvg
          fill="#38BDF8"
          dotFill="#60A5FA"
          className="huss-prism-ghost-right pointer-events-none absolute h-auto w-[clamp(180px,46vw,230px)] overflow-visible mix-blend-screen"
        />
        <HussMarkSvg
          fill="#FFFFFF"
          dotFill="#F43F5E"
          className="relative h-auto w-[clamp(180px,46vw,230px)] overflow-visible"
        />
      </div>

      {/* Beat 2 -> Beat 3: Glass Lens Orb & Horizontal Envelope */}
      <div
        className="huss-prism-orb pointer-events-none absolute aspect-square w-[clamp(84px,22vw,110px)] rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(9,9,11,0.92) 48%, rgba(255,255,255,0.22) 86%, rgba(255,255,255,0.72) 100%)",
          boxShadow:
            "-8px 0 22px rgba(244, 63, 94, 0.55), 8px 0 22px rgba(56, 189, 248, 0.55), inset 0 0 12px rgba(255, 255, 255, 0.45)",
        }}
      />

      {/* Beat 3 -> Beat 4: Horizontal Prism Stretch Wordmark Reveal */}
      <div className="pointer-events-none absolute flex items-center justify-center">
        {/* Flanking edge lens flares */}
        <div
          className="huss-flare-left pointer-events-none absolute -left-8 h-20 w-14 rounded-full blur-xl mix-blend-screen"
          style={{
            background:
              "radial-gradient(circle, rgba(255,59,92,0.7) 0%, rgba(251,146,60,0.4) 50%, transparent 100%)",
          }}
        />
        <div
          className="huss-flare-right pointer-events-none absolute -right-8 h-20 w-14 rounded-full blur-xl mix-blend-screen"
          style={{
            background:
              "radial-gradient(circle, rgba(56,189,248,0.7) 0%, rgba(99,102,241,0.4) 50%, transparent 100%)",
          }}
        />

        {/* Left chromatic trail layer */}
        <div className="huss-lockup-trail-left pointer-events-none absolute mix-blend-screen">
          <HussLockup textColor="#FF3B5C" dotColor="#FB923C" />
        </div>

        {/* Right chromatic trail layer */}
        <div className="huss-lockup-trail-right pointer-events-none absolute mix-blend-screen">
          <HussLockup textColor="#38BDF8" dotColor="#60A5FA" />
        </div>

        {/* Main sharp lockup layer */}
        <div className="huss-lockup-main relative">
          <HussLockup textColor="#FFFFFF" dotColor="#F43F5E" glowDots />
        </div>
      </div>
    </div>
  );
}
