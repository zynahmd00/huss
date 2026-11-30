"use client";

import { useRef, useState } from "react";
import { Check, Upload, X } from "lucide-react";
import {
  AVATAR_PRESETS,
  UserAvatar,
  saveStoredProfile,
  type UserProfile,
} from "@/lib/avatars";

interface ProfileModalProps {
  initialProfile: UserProfile;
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
  onClose,
  onSave,
}: ProfileModalProps) {
  const [displayName, setDisplayName] = useState(
    initialProfile.displayName || ""
  );
  const [avatar, setAvatar] = useState(
    initialProfile.avatar || "preset:cinema-cat"
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-3xl border border-white/[0.1] bg-[#121317] p-6 shadow-2xl"
      >
        {/* Top Row */}
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-heading text-lg font-bold text-white">
            Customize Profile
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile editor"
            className="rounded-xl p-1.5 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Live Preview Header */}
        <div className="mb-5 flex flex-col items-center gap-2 rounded-2xl border border-white/[0.06] bg-[#1A1B21]/70 py-4">
          <UserAvatar
            name={displayName || "Guest"}
            avatar={avatar}
            size="lg"
            className="ring-2 ring-amber-500 shadow-[0_0_24px_rgba(245,158,11,0.35)]"
          />
          <p className="text-sm font-semibold text-white">
            {displayName.trim() || "Your Name"}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Display Name Input */}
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

          {/* Template Avatar Grid */}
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

            <div className="grid grid-cols-4 gap-2.5 pt-1">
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
                        <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-zinc-950 shadow">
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
            className="mt-2 w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save Profile
          </button>
        </form>
      </div>
    </div>
  );
}
