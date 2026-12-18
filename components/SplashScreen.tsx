"use client";

import { useEffect, useState } from "react";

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
    }, 1400);

    return () => window.clearTimeout(timer);
  }, []);

  if (done) return null;

  return (
    <div
      id="huss-splash"
      aria-hidden="true"
      className="huss-splash-overlay fixed inset-0 z-[9999] flex flex-col items-center justify-center overflow-hidden bg-[#09090b] select-none"
    >
      {/* Subtle coral-rose radial ambient glow */}
      <div
        className="huss-splash-glow pointer-events-none absolute h-[380px] w-[380px] rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(244, 63, 94, 0.22) 0%, rgba(244, 63, 94, 0.06) 45%, rgba(9, 9, 11, 0) 72%)",
        }}
      />

      {/* Brand mark + wordmark */}
      <div className="relative flex flex-col items-center justify-center">
        <div className="huss-splash-mark flex items-center justify-center">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            fill="none"
            className="h-auto w-[clamp(210px,56vw,270px)] overflow-visible"
          >
            <path
              d="M137 128H201V194.5A119 119 0 0 1 375 300V384H311V300A55 55 0 0 0 201 300V384H137Z"
              fill="#FFFFFF"
            />
            <circle
              cx="266"
              cy="363"
              r="21"
              fill="none"
              stroke="#F43F5E"
              strokeWidth="4"
              className="huss-splash-ripple"
            />
            <circle
              cx="266"
              cy="363"
              r="21"
              fill="#F43F5E"
              className="huss-splash-dot"
            />
          </svg>
        </div>

        <span className="huss-splash-wordmark -mt-4 font-heading text-xl font-bold tracking-[0.14em] text-zinc-100 lowercase">
          huss.
        </span>
      </div>
    </div>
  );
}
