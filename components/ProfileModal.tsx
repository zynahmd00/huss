"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  Palette,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Upload,
  User,
  X,
} from "lucide-react";
import {
  AVATAR_PRESETS,
  UserAvatar,
  saveStoredProfile,
  type UserProfile,
} from "@/lib/avatars";
import {
  HUSS_THEMES,
  PREFERENCES_UPDATED_EVENT,
  getPinnedRooms,
  getStoredTheme,
  setStoredTheme,
  togglePinRoom,
  unpinRoom,
  updatePinnedRoomLabel,
  type PinnedRoom,
  type ThemeId,
} from "@/lib/preferences";

type ProfileModalTab = "profile" | "pinned" | "themes";

interface ProfileModalProps {
  initialProfile: UserProfile;
  currentRoomCode?: string;
  initialTab?: ProfileModalTab;
  onClose: () => void;
  onSave: (profile: UserProfile) => void;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const imgUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 96;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(imgUrl);
          reject(new Error("Canvas unavailable"));
          return;
        }

        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;

        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
        URL.revokeObjectURL(imgUrl);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(imgUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(imgUrl);
      reject(new Error("Could not load selected image"));
    };
    img.src = imgUrl;
  });
}

export default function ProfileModal({
  initialProfile,
  currentRoomCode,
  initialTab = "profile",
  onClose,
  onSave,
}: ProfileModalProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<ProfileModalTab>(initialTab);

  // Profile state
  const [displayName, setDisplayName] = useState(
    initialProfile.displayName || ""
  );
  const [avatar, setAvatar] = useState(
    initialProfile.avatar || "preset:cinema-cat"
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Theme & Pinned Rooms state
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() =>
    getStoredTheme()
  );
  const [pinnedRooms, setPinnedRooms] = useState<PinnedRoom[]>(() =>
    getPinnedRooms()
  );
  const [currentRoomLabel, setCurrentRoomLabel] = useState("");
  const [editingRoomCode, setEditingRoomCode] = useState<string | null>(null);
  const [editingLabelDraft, setEditingLabelDraft] = useState("");

  useEffect(() => {
    const syncPrefs = () => {
      setActiveTheme(getStoredTheme());
      setPinnedRooms(getPinnedRooms());
    };
    window.addEventListener(PREFERENCES_UPDATED_EVENT, syncPrefs);
    return () => {
      window.removeEventListener(PREFERENCES_UPDATED_EVENT, syncPrefs);
    };
  }, []);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadError(null);
    try {
      const compressed = await compressImageToDataUrl(file);
      setAvatar(compressed);
    } catch {
      setUploadError("Could not process that image. Try a JPG or PNG.");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = displayName.trim().slice(0, 20);
    if (!cleanName) return;

    const next: UserProfile = {
      displayName: cleanName,
      avatar,
    };
    saveStoredProfile(next);
    onSave(next);
  };

  const isCustomPhoto = avatar.startsWith("data:image/");
  const normalizedCurrentCode = currentRoomCode?.trim().toUpperCase() || "";
  const isCurrentPinned = Boolean(
    normalizedCurrentCode &&
      pinnedRooms.some((r) => r.code === normalizedCurrentCode)
  );

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-white/[0.1] bg-[#121317] shadow-2xl"
      >
        {/* Top Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <h2 className="font-heading text-base font-bold text-white sm:text-lg">
            Profile &amp; Preferences
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile & preferences"
            className="rounded-xl p-1.5 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Compact Pill Tabs */}
        <div className="shrink-0 px-5 pt-3">
          <div className="grid grid-cols-3 gap-1 rounded-2xl border border-white/[0.08] bg-[#1A1B21]/80 p-1">
            <button
              type="button"
              onClick={() => setActiveTab("profile")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition ${
                activeTab === "profile"
                  ? "bg-amber-500 font-semibold text-[var(--huss-accent-fg)] shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <User className="h-3.5 w-3.5" />
              <span>Profile</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("pinned")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition ${
                activeTab === "pinned"
                  ? "bg-amber-500 font-semibold text-[var(--huss-accent-fg)] shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
              <span>Pinned</span>
              {pinnedRooms.length > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    activeTab === "pinned"
                      ? "bg-black/20 text-current"
                      : "bg-white/10 text-zinc-200"
                  }`}
                >
                  {pinnedRooms.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("themes")}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition ${
                activeTab === "themes"
                  ? "bg-amber-500 font-semibold text-[var(--huss-accent-fg)] shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Palette className="h-3.5 w-3.5" />
              <span>Themes</span>
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {activeTab === "profile" && (
            <>
              {/* Live Preview Header */}
              <div className="mb-4 flex flex-col items-center gap-2 rounded-2xl border border-white/[0.06] bg-[#1A1B21]/70 py-3.5">
                <UserAvatar
                  name={displayName || "Guest"}
                  avatar={avatar}
                  size="lg"
                  className="ring-2 ring-amber-500 shadow-[0_0_24px_var(--huss-glow)]"
                />
                <p className="text-sm font-semibold text-white">
                  {displayName.trim() || "Your Name"}
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-display-name"
                    className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-400"
                  >
                    Display Name
                  </label>
                  <input
                    id="profile-display-name"
                    type="text"
                    maxLength={20}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Zayan"
                    className="w-full rounded-xl border border-white/[0.08] bg-[#1A1B21] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 outline-none transition focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/20"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      Choose Avatar
                    </span>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={(e) => void handlePhotoUpload(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                        isCustomPhoto
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                          : "border-white/10 bg-[#1A1B21] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      <Upload className="h-3 w-3" />
                      Upload Photo
                    </button>
                  </div>

                  {uploadError && (
                    <p className="text-[11px] text-red-400">{uploadError}</p>
                  )}

                  <div className="grid grid-cols-4 gap-2 pt-1">
                    {AVATAR_PRESETS.map((preset) => {
                      const isSelected = avatar === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setAvatar(preset.id)}
                          title={preset.label}
                          className={`relative flex flex-col items-center gap-1 rounded-xl border p-2 transition ${
                            isSelected
                              ? "scale-105 border-amber-500/60 bg-amber-500/10"
                              : "border-white/[0.06] bg-[#1A1B21]/70 hover:bg-[#1A1B21]"
                          }`}
                        >
                          <div className="relative">
                            <UserAvatar
                              name={displayName || "HU"}
                              avatar={preset.id}
                              size="md"
                              className={
                                isSelected ? "ring-2 ring-amber-500" : ""
                              }
                            />
                            {isSelected && (
                              <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[var(--huss-accent-fg)] shadow">
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              </span>
                            )}
                          </div>
                          <span className="max-w-full truncate text-[10px] font-medium text-zinc-300">
                            {preset.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={!displayName.trim()}
                  className="mt-2 w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[var(--huss-accent-fg)] transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Save Profile
                </button>
              </form>
            </>
          )}

          {activeTab === "pinned" && (
            <div className="space-y-4">
              {normalizedCurrentCode && (
                <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-white">
                        Current Room{" "}
                        <span className="font-mono text-amber-400">
                          {normalizedCurrentCode}
                        </span>
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        {isCurrentPinned
                          ? "Saved to your pinned rooms"
                          : "Pin for one-tap access anytime"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const pinned = togglePinRoom(
                          normalizedCurrentCode,
                          currentRoomLabel
                        );
                        if (!pinned) setCurrentRoomLabel("");
                      }}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                        isCurrentPinned
                          ? "border border-amber-500/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                          : "bg-amber-500 text-[var(--huss-accent-fg)] hover:bg-amber-400"
                      }`}
                    >
                      {isCurrentPinned ? (
                        <>
                          <PinOff className="h-3.5 w-3.5" />
                          <span>Pinned ({normalizedCurrentCode})</span>
                        </>
                      ) : (
                        <>
                          <Pin className="h-3.5 w-3.5" />
                          <span>Pin Room</span>
                        </>
                      )}
                    </button>
                  </div>

                  {!isCurrentPinned && (
                    <input
                      type="text"
                      maxLength={24}
                      value={currentRoomLabel}
                      onChange={(e) => setCurrentRoomLabel(e.target.value)}
                      placeholder="Optional nickname (e.g. Movie Night, Us)"
                      className="mt-2.5 w-full rounded-xl border border-white/10 bg-[#121317]/80 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-amber-500/60"
                    />
                  )}
                </div>
              )}

              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Saved Rooms ({pinnedRooms.length}/8)
                </p>

                {pinnedRooms.length === 0 ? (
                  <div className="rounded-2xl border border-white/[0.06] bg-[#1A1B21]/50 px-4 py-6 text-center text-xs text-zinc-400">
                    No pinned rooms yet. Pin a room while watching to jump back
                    in anytime.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {pinnedRooms.map((room) => {
                      const isEditing = editingRoomCode === room.code;
                      const isCurrent = room.code === normalizedCurrentCode;

                      return (
                        <div
                          key={room.code}
                          className="flex items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#1A1B21]/80 px-3 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  updatePinnedRoomLabel(
                                    room.code,
                                    editingLabelDraft
                                  );
                                  setEditingRoomCode(null);
                                }}
                                className="flex items-center gap-1.5"
                              >
                                <input
                                  type="text"
                                  maxLength={24}
                                  autoFocus
                                  value={editingLabelDraft}
                                  onChange={(e) =>
                                    setEditingLabelDraft(e.target.value)
                                  }
                                  placeholder="Room nickname..."
                                  className="min-w-0 flex-1 rounded-lg border border-amber-500/40 bg-[#121317] px-2 py-1 text-xs text-white outline-none"
                                />
                                <button
                                  type="submit"
                                  aria-label="Save nickname"
                                  className="rounded-lg bg-amber-500 p-1 text-[var(--huss-accent-fg)]"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                              </form>
                            ) : (
                              <>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-xs font-bold tracking-wider text-amber-400">
                                    {room.code}
                                  </span>
                                  {isCurrent && (
                                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-zinc-300">
                                      Here
                                    </span>
                                  )}
                                </div>
                                {room.label && (
                                  <p className="truncate text-xs text-zinc-300">
                                    {room.label}
                                  </p>
                                )}
                              </>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {!isEditing && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRoomCode(room.code);
                                  setEditingLabelDraft(room.label ?? "");
                                }}
                                title="Rename room"
                                aria-label="Rename pinned room"
                                className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-200"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => unpinRoom(room.code)}
                              title="Unpin room"
                              aria-label="Unpin room"
                              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                            {!isCurrent && (
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  router.push(`/room/${room.code}`);
                                }}
                                className="inline-flex items-center gap-1 rounded-xl bg-amber-500 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--huss-accent-fg)] transition hover:bg-amber-400"
                              >
                                <span>Open</span>
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === "themes" && (
            <div className="space-y-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Cinema Theme
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {HUSS_THEMES.map((theme) => {
                  const isActive = activeTheme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => setStoredTheme(theme.id)}
                      className={`relative flex flex-col items-start gap-2.5 rounded-2xl border p-3 text-left transition ${
                        isActive
                          ? "border-amber-500/70 bg-amber-500/10 ring-1 ring-amber-500/40"
                          : "border-white/[0.08] bg-[#1A1B21]/75 hover:border-white/20 hover:bg-[#1A1B21]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-4 w-4 rounded-full border border-white/20"
                            style={{ backgroundColor: theme.bg }}
                          />
                          <span
                            className="h-4 w-4 rounded-full border border-white/20"
                            style={{ backgroundColor: theme.surface }}
                          />
                          <span
                            className="h-4 w-4 rounded-full border border-white/20 shadow-sm"
                            style={{ backgroundColor: theme.accent }}
                          />
                        </div>
                        {isActive && (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-[var(--huss-accent-fg)]">
                            <Check className="h-3 w-3 stroke-[3]" />
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-semibold text-white">
                        {theme.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
