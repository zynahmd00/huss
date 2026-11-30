import type { ReactNode } from "react";
import { getMonogramInitials, getPastelColor } from "@/lib/avatar";

export interface UserProfile {
  displayName: string;
  avatar: string;
}

export const PROFILE_STORAGE_KEY = "huss_profile";
const LEGACY_NAME_KEY = "huss_display_name";

export interface AvatarPreset {
  id: string;
  label: string;
  bg: string;
}

export const AVATAR_PRESETS: AvatarPreset[] = [
  { id: "preset:popcorn", label: "Popcorn", bg: "#FDE68A" },
  { id: "preset:cinema-cat", label: "Cinema Cat", bg: "#FED7AA" },
  { id: "preset:astro", label: "Astro", bg: "#BAE6FD" },
  { id: "preset:ghost", label: "Cozy Ghost", bg: "#DDD6FE" },
  { id: "preset:fox", label: "Chill Fox", bg: "#FDBA74" },
  { id: "preset:bot", label: "Retro Bot", bg: "#A7F3D0" },
  { id: "preset:bunny", label: "DJ Bunny", bg: "#FBCFE8" },
  { id: "preset:frog", label: "Vibe Frog", bg: "#BBF7D0" },
  { id: "preset:bear", label: "Night Bear", bg: "#C7D2FE" },
  { id: "preset:alien", label: "Alien", bg: "#99F6E4" },
  { id: "preset:owl", label: "Night Owl", bg: "#E9D5FF" },
  { id: "monogram", label: "Initials", bg: "#BAE6FD" },
];

export function loadStoredProfile(): UserProfile {
  if (typeof window === "undefined") {
    return { displayName: "", avatar: "preset:cinema-cat" };
  }
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      if (typeof parsed.displayName === "string") {
        return {
          displayName: parsed.displayName.slice(0, 20),
          avatar:
            typeof parsed.avatar === "string" && parsed.avatar
              ? parsed.avatar
              : "preset:cinema-cat",
        };
      }
    }
    const legacyName = localStorage.getItem(LEGACY_NAME_KEY)?.trim() ?? "";
    return {
      displayName: legacyName.slice(0, 20),
      avatar: "preset:cinema-cat",
    };
  } catch {
    return { displayName: "", avatar: "preset:cinema-cat" };
  }
}

export function saveStoredProfile(profile: UserProfile): void {
  if (typeof window === "undefined") return;
  const clean: UserProfile = {
    displayName: profile.displayName.trim().slice(0, 20),
    avatar: profile.avatar || "monogram",
  };
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(clean));
    if (clean.displayName) {
      localStorage.setItem(LEGACY_NAME_KEY, clean.displayName);
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

function renderPresetSvg(presetId: string): ReactNode {
  switch (presetId) {
    case "preset:popcorn":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <circle cx="14" cy="13" r="4.5" fill="#FFFBEB" />
          <circle cx="20" cy="11" r="5" fill="#FEF3C7" />
          <circle cx="26" cy="13" r="4.5" fill="#FFFBEB" />
          <path d="M11 16h18l-2.2 16H13.2L11 16z" fill="#EF4444" />
          <path d="M15 16h3l-.6 16h-2L15 16zm7 0h3l-.4 16h-2l-.6-16z" fill="#FFFFFF" />
          <circle cx="17.5" cy="23" r="1.2" fill="#09090B" />
          <circle cx="22.5" cy="23" r="1.2" fill="#09090B" />
          <path d="M18 26c1.2 1.2 2.8 1.2 4 0" stroke="#09090B" strokeWidth="1.5" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "preset:cinema-cat":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M10 15l3-7 5 5h4l5-5 3 7v11c0 4.5-4.5 8-10 8s-10-3.5-10-8V15z" fill="#27272A" />
          <rect x="11" y="16" width="8" height="5.5" rx="1.5" fill="#EF4444" stroke="#FFFFFF" strokeWidth="1.2" />
          <rect x="21" y="16" width="8" height="5.5" rx="1.5" fill="#3B82F6" stroke="#FFFFFF" strokeWidth="1.2" />
          <path d="M19 18.5h2" stroke="#FFFFFF" strokeWidth="1.4" />
          <path d="M18.5 24.5l1.5 1.5 1.5-1.5" stroke="#F59E0B" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      );
    case "preset:astro":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <circle cx="20" cy="20" r="12" fill="#F4F4F5" />
          <rect x="12" y="14" width="16" height="10" rx="5" fill="#0F172A" />
          <path d="M15 17c1.5-1 3.5-1 5 0" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          <circle cx="24" cy="18" r="1.2" fill="#38BDF8" />
          <rect x="15" y="27" width="10" height="4" rx="2" fill="#F59E0B" />
        </svg>
      );
    case "preset:ghost":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M11 22c0-6 4-11 9-11s9 5 9 11v9l-3-2.5-3 2.5-3-2.5-3 2.5-3-2.5-3 2.5v-9z" fill="#FFFFFF" />
          <circle cx="16.5" cy="19" r="1.6" fill="#09090B" />
          <circle cx="23.5" cy="19" r="1.6" fill="#09090B" />
          <ellipse cx="20" cy="23" rx="2" ry="1.4" fill="#A855F7" />
        </svg>
      );
    case "preset:fox":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M10 11l6 5h8l6-5-1 13-9 7-9-7-1-13z" fill="#EA580C" />
          <path d="M12 22l8 8 8-8-4 2h-8l-4-2z" fill="#FFF7ED" />
          <circle cx="16" cy="20" r="1.5" fill="#09090B" />
          <circle cx="24" cy="20" r="1.5" fill="#09090B" />
          <circle cx="20" cy="25" r="1.6" fill="#09090B" />
        </svg>
      );
    case "preset:bot":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M20 8v4" stroke="#09090B" strokeWidth="2" strokeLinecap="round" />
          <circle cx="20" cy="8" r="2" fill="#F59E0B" />
          <rect x="10" y="12" width="20" height="17" rx="4" fill="#18181B" />
          <rect x="13.5" y="16" width="4.5" height="4.5" rx="1" fill="#10B981" />
          <rect x="22" y="16" width="4.5" height="4.5" rx="1" fill="#10B981" />
          <path d="M15 24.5h10" stroke="#A1A1AA" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "preset:bunny":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <ellipse cx="15" cy="12" rx="2.6" ry="7" fill="#FFFFFF" />
          <ellipse cx="25" cy="12" rx="2.6" ry="7" fill="#FFFFFF" />
          <circle cx="20" cy="23" r="9.5" fill="#FFFFFF" />
          <path d="M10 22c0-6 4.5-10 10-10s10 4 10 10" stroke="#EC4899" strokeWidth="2.2" fill="none" />
          <rect x="8.5" y="19" width="3" height="6" rx="1.5" fill="#EC4899" />
          <rect x="28.5" y="19" width="3" height="6" rx="1.5" fill="#EC4899" />
          <circle cx="17" cy="22" r="1.4" fill="#09090B" />
          <circle cx="23" cy="22" r="1.4" fill="#09090B" />
          <circle cx="20" cy="25" r="1.3" fill="#F472B6" />
        </svg>
      );
    case "preset:frog":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <circle cx="14" cy="15" r="4" fill="#16A34A" />
          <circle cx="26" cy="15" r="4" fill="#16A34A" />
          <ellipse cx="20" cy="23" rx="11" ry="8.5" fill="#22C55E" />
          <circle cx="14" cy="15" r="2.2" fill="#FFFFFF" />
          <circle cx="26" cy="15" r="2.2" fill="#FFFFFF" />
          <circle cx="14.3" cy="15" r="1.1" fill="#09090B" />
          <circle cx="26.3" cy="15" r="1.1" fill="#09090B" />
          <path d="M15 24c2.5 2 7.5 2 10 0" stroke="#052E16" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "preset:bear":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <circle cx="12" cy="14" r="4" fill="#78350F" />
          <circle cx="28" cy="14" r="4" fill="#78350F" />
          <circle cx="20" cy="22" r="10" fill="#92400E" />
          <ellipse cx="20" cy="24.5" rx="4.5" ry="3.5" fill="#FDE68A" />
          <circle cx="16.5" cy="19.5" r="1.4" fill="#09090B" />
          <circle cx="23.5" cy="19.5" r="1.4" fill="#09090B" />
          <circle cx="20" cy="23.5" r="1.5" fill="#09090B" />
        </svg>
      );
    case "preset:alien":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M20 9c6 0 10 4.5 10 10.5 0 5.5-5 11.5-10 11.5s-10-6-10-11.5C10 13.5 14 9 20 9z" fill="#10B981" />
          <ellipse cx="15.5" cy="19" rx="2.6" ry="3.8" transform="rotate(-15 15.5 19)" fill="#09090B" />
          <ellipse cx="24.5" cy="19" rx="2.6" ry="3.8" transform="rotate(15 24.5 19)" fill="#09090B" />
          <path d="M17.5 25.5c1.5 1 3.5 1 5 0" stroke="#09090B" strokeWidth="1.5" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "preset:owl":
      return (
        <svg viewBox="0 0 40 40" className="h-full w-full">
          <path d="M11 13l4 3h10l4-3 1 11c0 5-4.5 8-10 8s-10-3-10-8l1-11z" fill="#6D28D9" />
          <circle cx="15.5" cy="20" r="4" fill="#FEF3C7" />
          <circle cx="24.5" cy="20" r="4" fill="#FEF3C7" />
          <circle cx="15.5" cy="20" r="1.7" fill="#09090B" />
          <circle cx="24.5" cy="20" r="1.7" fill="#09090B" />
          <path d="M18.5 23l1.5 2.5 1.5-2.5h-3z" fill="#F59E0B" />
        </svg>
      );
    default:
      return null;
  }
}

interface UserAvatarProps {
  name: string;
  avatar?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const SIZE_CLASSES: Record<"sm" | "md" | "lg", string> = {
  sm: "h-7 w-7 text-[10px]",
  md: "h-10 w-10 text-xs",
  lg: "h-16 w-16 text-lg",
};

export function UserAvatar({
  name,
  avatar,
  size = "md",
  className = "",
}: UserAvatarProps) {
  const sizeClass = SIZE_CLASSES[size];

  if (avatar && avatar.startsWith("data:image/")) {
    return (
      <div
        className={`relative shrink-0 overflow-hidden rounded-full bg-[#1A1B21] ${sizeClass} ${className}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={avatar}
          alt={name || "User avatar"}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  const preset = AVATAR_PRESETS.find(
    (p) => p.id === avatar && p.id !== "monogram"
  );
  if (preset) {
    return (
      <div
        style={{ backgroundColor: preset.bg }}
        className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full ${sizeClass} ${className}`}
      >
        {renderPresetSvg(preset.id)}
      </div>
    );
  }

  const initials = getMonogramInitials(name);
  const pastelBg = getPastelColor(name || "Guest");

  return (
    <div
      style={{ backgroundColor: pastelBg }}
      className={`relative flex shrink-0 items-center justify-center rounded-full font-bold text-zinc-950 ${sizeClass} ${className}`}
    >
      {initials}
    </div>
  );
}
