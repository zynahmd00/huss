"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function RoomError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Room runtime error:", error);
  }, [error]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#09090B] px-4 text-zinc-100">
      <div className="w-full max-w-md rounded-3xl border border-white/[0.08] bg-[#121317] p-6 text-center shadow-[0_0_80px_-25px_rgba(245,158,11,0.22)]">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/10 text-amber-500">
          <AlertTriangle className="h-6 w-6" />
        </div>

        <h1 className="font-heading text-lg font-bold text-white">
          Room failed to load
        </h1>
        <p className="mt-1.5 text-xs text-zinc-400">
          Something interrupted the theater view. You can reload the room or
          head back to the lobby.
        </p>

        {error?.message && (
          <div className="mt-4 rounded-xl border border-white/[0.06] bg-[#1A1B21] px-3 py-2.5 text-left font-mono text-[11px] break-words text-zinc-400">
            {error.message}
          </div>
        )}

        <div className="mt-5 flex items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              reset();
              if (typeof window !== "undefined") {
                window.location.reload();
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reload
          </button>
          <Link
            href="/"
            className="inline-flex items-center rounded-xl border border-white/10 bg-[#1A1B21] px-4 py-2.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
          >
            Back to Lobby
          </Link>
        </div>
      </div>
    </main>
  );
}
