"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  FileVideo,
  Film,
  Lock,
  MonitorPlay,
  Pencil,
  Plus,
  Users,
} from "lucide-react";
import ProfileModal from "@/components/ProfileModal";
import {
  UserAvatar,
  loadStoredProfile,
  saveStoredProfile,
  type UserProfile,
} from "@/lib/avatars";

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRoomId(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join(
    ""
  );
}

function extractRoomCode(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/\/room\/([A-Za-z0-9]+)/);
  if (match?.[1]) {
    return match[1].toUpperCase();
  }
  return trimmed.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export default function LobbyPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<UserProfile>({
    displayName: "",
    avatar: "preset:cinema-cat",
  });
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [roomCode, setRoomCode] = useState("");
  const [showPinInput, setShowPinInput] = useState(false);
  const [roomPin, setRoomPin] = useState("");
  const [joinLockedForCode, setJoinLockedForCode] = useState<string | null>(
    null
  );
  const [joinPin, setJoinPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isNavigating, setIsNavigating] = useState(false);

  // Load saved profile after mount to avoid SSR hydration mismatches
  useEffect(() => {
    queueMicrotask(() => {
      const stored = loadStoredProfile();
      setProfile(stored);
    });
  }, []);

  const handleCreateRoom = () => {
    const trimmedName = profile.displayName.trim();
    if (!trimmedName) {
      setError("Enter a display name before creating a room.");
      return;
    }

    const trimmedPin = showPinInput ? roomPin.trim() : "";
    if (trimmedPin && !/^\d{4}$/.test(trimmedPin)) {
      setError("Room PIN must be exactly 4 digits (or leave it empty).");
      return;
    }

    setError(null);
    setIsNavigating(true);
    saveStoredProfile({ ...profile, displayName: trimmedName });

    const newRoomId = generateRoomId(6);
    try {
      sessionStorage.setItem(`huss_creator_${newRoomId}`, "1");
      if (trimmedPin) {
        sessionStorage.setItem(`huss_pin_${newRoomId}`, trimmedPin);
      }
    } catch {
      // Ignore sessionStorage errors
    }
    router.push(`/room/${newRoomId}`);
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = profile.displayName.trim();
    const code = extractRoomCode(roomCode);

    if (!trimmedName) {
      setError("Enter a display name before joining a room.");
      return;
    }
    if (!code) {
      setError("Enter a valid room code or invite link.");
      return;
    }

    setError(null);
    setRoomCode(code);
    saveStoredProfile({ ...profile, displayName: trimmedName });

    let savedPin: string | null = null;
    try {
      const storedPin = sessionStorage.getItem(`huss_pin_${code}`);
      if (storedPin && /^\d{4}$/.test(storedPin)) {
        savedPin = storedPin;
      }
    } catch {
      // Ignore sessionStorage errors
    }

    if (joinLockedForCode === code) {
      const cleanedPin = joinPin.trim();
      if (!/^\d{4}$/.test(cleanedPin)) {
        setError("Enter the 4-digit room PIN.");
        return;
      }
      setIsNavigating(true);
      try {
        const res = await fetch("/api/livekit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: code,
            username: trimmedName,
            avatar: profile.avatar,
            pin: cleanedPin,
          }),
        });
        const data = (await res.json()) as {
          token?: string;
          error?: string;
        };
        if (!res.ok || !data.token) {
          setError(data.error ?? "Incorrect 4-digit PIN.");
          setIsNavigating(false);
          return;
        }
        try {
          sessionStorage.setItem(`huss_pin_${code}`, cleanedPin);
        } catch {
          // Ignore sessionStorage errors
        }
        router.push(`/room/${code}`);
      } catch {
        setError("Could not verify room PIN. Please try again.");
        setIsNavigating(false);
      }
      return;
    }

    setIsNavigating(true);
    try {
      const res = await fetch(
        `/api/livekit?room=${encodeURIComponent(code)}`
      );
      const data = (await res.json()) as {
        exists?: boolean;
        isLocked?: boolean;
        isFull?: boolean;
        error?: string;
      };

      if (res.status === 429) {
        setError(
          data.error ?? "Too many requests. Please wait a minute and try again."
        );
        setIsNavigating(false);
        return;
      }

      if (res.ok && data.isFull) {
        setError("This room is full (max 5 people).");
        setIsNavigating(false);
        return;
      }

      if (res.ok && data.isLocked && !savedPin) {
        setJoinLockedForCode(code);
        setJoinPin("");
        setIsNavigating(false);
        return;
      }
    } catch {
      // If status check fails, fall through to room page where server still enforces PIN/cap
    }

    router.push(`/room/${code}`);
  };

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-[var(--huss-bg)] px-4 py-12 text-zinc-100">
      {/* Compact Top-Right Profile & Preferences Pill */}
      <button
        type="button"
        onClick={() => setShowProfileModal(true)}
        title="Profile, Pinned Rooms & Themes"
        aria-label="Open Profile & Preferences"
        className="absolute right-4 top-4 z-20 flex items-center gap-2 rounded-full border border-white/[0.1] bg-[#121317]/90 py-1.5 pl-1.5 pr-3 text-xs font-medium text-zinc-200 shadow-lg backdrop-blur-md transition hover:border-amber-500/40 hover:bg-[#1A1B21]"
      >
        <UserAvatar
          name={profile.displayName || "Guest"}
          avatar={profile.avatar}
          size="sm"
          className="!h-6 !w-6 !text-[9px] ring-1 ring-amber-500/70"
        />
        <span className="max-w-[90px] truncate">
          {profile.displayName.trim() || "Profile"}
        </span>
      </button>

      {/* Theme radial spotlight glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-[8%] h-[460px] w-[720px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,var(--huss-glow)_0%,transparent_70%)] blur-2xl" />
      </div>

      <div className="relative z-10 w-full max-w-md">
        {/* Brand Header */}
        <div className="mb-8 text-center">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#121317] px-3 py-1 text-xs font-medium text-zinc-400">
            <span className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_#f59e0b]" />
            Private Cinema &amp; Hangout
          </div>
          <div className="flex items-center justify-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500 shadow-[0_0_12px_#f59e0b]" />
            <h1 className="font-heading text-5xl font-extrabold tracking-tight text-white">
              huss<span className="text-amber-500">.</span>
            </h1>
          </div>
          <p className="mt-2.5 text-sm text-zinc-400">
            Watch movies in sync, stream your screen in 1080p, and hang out
            with crystal-clear voice &amp; chat.
          </p>
        </div>

        {/* Main Obsidian Lobby Card */}
        <div className="rounded-3xl border border-white/[0.08] bg-[#121317] p-6 shadow-[0_0_80px_-25px_rgba(245,158,11,0.22)]">
          {/* Interactive Profile Chip */}
          <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#1A1B21]/80 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <UserAvatar
                name={profile.displayName || "Guest"}
                avatar={profile.avatar}
                size="md"
                className="ring-2 ring-amber-500/70"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">
                  {profile.displayName.trim() || "Guest"}
                </p>
                <p className="text-[11px] text-zinc-400">Your room avatar</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowProfileModal(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-[#121317] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-amber-500/40 hover:bg-zinc-800"
            >
              <Pencil className="h-3 w-3 text-amber-400" />
              Edit
            </button>
          </div>

          {/* Display Name */}
          <div className="space-y-2">
            <label
              htmlFor="display-name"
              className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
            >
              Display Name
            </label>
            <input
              id="display-name"
              type="text"
              maxLength={20}
              value={profile.displayName}
              onChange={(e) => {
                setProfile((prev) => ({
                  ...prev,
                  displayName: e.target.value,
                }));
                if (error) setError(null);
              }}
              placeholder="e.g. Zayan"
              className="w-full rounded-xl border border-white/[0.08] bg-[#1A1B21] px-4 py-3 text-sm text-white placeholder-zinc-500 outline-none transition focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/20"
            />
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}

          {/* Optional 4-Digit Room PIN Toggle */}
          <div className="mt-4">
            <button
              type="button"
              onClick={() => {
                setShowPinInput((prev) => {
                  const next = !prev;
                  if (!next) setRoomPin("");
                  return next;
                });
                if (error) setError(null);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-amber-400"
            >
              <Lock className="h-3.5 w-3.5 text-amber-500/80" />
              <span>
                {showPinInput
                  ? "Remove 4-digit PIN"
                  : "Add 4-digit PIN (optional)"}
              </span>
            </button>

            {showPinInput && (
              <div className="huss-empty-enter mt-2 flex items-center gap-2">
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={4}
                  value={roomPin}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
                    setRoomPin(digits);
                    if (error) setError(null);
                  }}
                  placeholder="e.g. 2580"
                  className={`w-36 rounded-xl border bg-[#1A1B21] px-3.5 py-2 font-mono text-sm tracking-[0.3em] text-white placeholder:font-sans placeholder:tracking-normal placeholder-zinc-500 outline-none transition focus:ring-2 ${
                    roomPin.length === 0
                      ? "border-white/[0.08] focus:border-amber-500/60 focus:ring-amber-500/20"
                      : /^\d{4}$/.test(roomPin)
                      ? "border-emerald-500/50 focus:border-emerald-500/70 focus:ring-emerald-500/20"
                      : "border-rose-500/50 focus:border-rose-500/70 focus:ring-rose-500/20"
                  }`}
                />
                <span className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                  {roomPin.length > 0 && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full transition-colors ${
                        /^\d{4}$/.test(roomPin)
                          ? "bg-emerald-400"
                          : "bg-rose-400"
                      }`}
                    />
                  )}
                  <span>
                    {roomPin.length === 0
                      ? "Guests will need this PIN to join"
                      : /^\d{4}$/.test(roomPin)
                      ? "Valid 4-digit PIN"
                      : `${roomPin.length}/4 digits`}
                  </span>
                </span>
              </div>
            )}
          </div>

          {/* Create Watch Room (Marquee Amber CTA) */}
          <button
            type="button"
            onClick={handleCreateRoom}
            disabled={isNavigating}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[#09090B] shadow-[0_0_24px_-4px_rgba(245,158,11,0.45)] transition hover:bg-amber-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
            Create Watch Room
          </button>

          {/* Divider */}
          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-white/[0.08]" />
            <span className="text-[11px] font-medium uppercase tracking-widest text-zinc-500">
              or join existing
            </span>
            <div className="h-px flex-1 bg-white/[0.08]" />
          </div>

          {/* Join Existing Room */}
          <form onSubmit={(e) => void handleJoinRoom(e)} className="space-y-2.5">
            <div className="flex gap-2">
              <input
                type="text"
                value={roomCode}
                onChange={(e) => {
                  const raw = e.target.value;
                  const normalized = raw.includes("/room/")
                    ? extractRoomCode(raw)
                    : raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
                  setRoomCode(normalized);
                  if (joinLockedForCode && normalized !== joinLockedForCode) {
                    setJoinLockedForCode(null);
                    setJoinPin("");
                  }
                  if (error) setError(null);
                }}
                placeholder="Room code (e.g. 77UHCM)"
                className="min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-[#1A1B21] px-4 py-3 font-mono text-sm uppercase tracking-wider text-white placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder-zinc-500 outline-none transition focus:border-white/25 focus:ring-2 focus:ring-white/10"
              />
              <button
                type="submit"
                disabled={isNavigating}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-white px-4 py-3 text-sm font-semibold text-[#09090B] transition hover:bg-zinc-200 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {joinLockedForCode === extractRoomCode(roomCode)
                  ? "Unlock"
                  : "Join"}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            {joinLockedForCode &&
              joinLockedForCode === extractRoomCode(roomCode) && (
                <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span className="text-[11px] font-medium text-amber-200">
                    This room is locked — enter the 4-digit PIN
                  </span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    autoFocus
                    maxLength={4}
                    value={joinPin}
                    onChange={(e) => {
                      setJoinPin(
                        e.target.value.replace(/\D/g, "").slice(0, 4)
                      );
                      if (error) setError(null);
                    }}
                    placeholder="••••"
                    className={`ml-auto w-24 rounded-lg border bg-[#121317] px-2.5 py-1 text-center font-mono text-sm tracking-[0.3em] text-white placeholder-zinc-500 outline-none transition ${
                      joinPin.length === 0
                        ? "border-white/15 focus:border-amber-500/60"
                        : /^\d{4}$/.test(joinPin)
                        ? "border-emerald-500/60 focus:border-emerald-500/80"
                        : "border-rose-500/60 focus:border-rose-500/80"
                    }`}
                  />
                </div>
              )}
          </form>
        </div>

        {/* Subtle Dark Glass Feature Pills */}
        <div className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="flex flex-col items-center rounded-2xl border border-white/[0.08] bg-[#121317]/80 px-2.5 py-3 text-center">
            <Film className="mb-1.5 h-4 w-4 text-amber-500" />
            <p className="text-[11px] font-medium text-zinc-200">Link Sync</p>
          </div>
          <div className="flex flex-col items-center rounded-2xl border border-white/[0.08] bg-[#121317]/80 px-2.5 py-3 text-center">
            <MonitorPlay className="mb-1.5 h-4 w-4 text-amber-500" />
            <p className="text-[11px] font-medium text-zinc-200">
              Screen Share
            </p>
          </div>
          <div className="flex flex-col items-center rounded-2xl border border-white/[0.08] bg-[#121317]/80 px-2.5 py-3 text-center">
            <FileVideo className="mb-1.5 h-4 w-4 text-amber-500" />
            <p className="text-[11px] font-medium text-zinc-200">
              Any Local Video
            </p>
          </div>
          <div className="flex flex-col items-center rounded-2xl border border-white/[0.08] bg-[#121317]/80 px-2.5 py-3 text-center">
            <Users className="mb-1.5 h-4 w-4 text-amber-500" />
            <p className="text-[11px] font-medium text-zinc-200">
              Live Voice &amp; Chat
            </p>
          </div>
        </div>
      </div>

      {showProfileModal && (
        <ProfileModal
          initialProfile={profile}
          onClose={() => setShowProfileModal(false)}
          onSave={(next) => {
            setProfile(next);
            setShowProfileModal(false);
          }}
        />
      )}
    </main>
  );
}
