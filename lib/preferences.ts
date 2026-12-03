export type ThemeId =
  | "obsidian-amber"
  | "midnight-rose"
  | "emerald-cinema"
  | "cyber-cobalt"
  | "royal-violet";

export interface HussTheme {
  id: ThemeId;
  name: string;
  bg: string;
  surface: string;
  accent: string;
  accentLight: string;
  accentFg: string;
  glow: string;
}

export const HUSS_THEMES: readonly HussTheme[] = [
  {
    id: "obsidian-amber",
    name: "Obsidian Gold",
    bg: "#09090b",
    surface: "#121215",
    accent: "#f59e0b",
    accentLight: "#fbbf24",
    accentFg: "#09090b",
    glow: "rgba(245, 158, 11, 0.14)",
  },
  {
    id: "midnight-rose",
    name: "Midnight Rose",
    bg: "#0b070a",
    surface: "#150e13",
    accent: "#f43f5e",
    accentLight: "#fb7185",
    accentFg: "#ffffff",
    glow: "rgba(244, 63, 94, 0.15)",
  },
  {
    id: "emerald-cinema",
    name: "Emerald Velvet",
    bg: "#060b09",
    surface: "#0d1613",
    accent: "#10b981",
    accentLight: "#34d399",
    accentFg: "#052e16",
    glow: "rgba(16, 185, 129, 0.14)",
  },
  {
    id: "cyber-cobalt",
    name: "Cyber Cobalt",
    bg: "#070a12",
    surface: "#0f1524",
    accent: "#0ea5e9",
    accentLight: "#38bdf8",
    accentFg: "#082f49",
    glow: "rgba(14, 165, 233, 0.15)",
  },
  {
    id: "royal-violet",
    name: "Royal Violet",
    bg: "#09070f",
    surface: "#131020",
    accent: "#8b5cf6",
    accentLight: "#a78bfa",
    accentFg: "#ffffff",
    glow: "rgba(139, 92, 246, 0.16)",
  },
] as const;

export const PREFERENCES_UPDATED_EVENT = "huss-preferences-updated";

const THEME_STORAGE_KEY = "huss_theme";
const PINNED_ROOMS_STORAGE_KEY = "huss_pinned_rooms";
const MAX_PINNED_ROOMS = 8;

const VALID_THEME_IDS = new Set<string>(HUSS_THEMES.map((t) => t.id));

function dispatchPreferencesUpdated() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PREFERENCES_UPDATED_EVENT));
}

export function getStoredTheme(): ThemeId {
  if (typeof window === "undefined") return "obsidian-amber";
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw && VALID_THEME_IDS.has(raw)) {
      return raw as ThemeId;
    }
  } catch {
    // Ignore storage errors
  }
  return "obsidian-amber";
}

export function setStoredTheme(themeId: ThemeId): void {
  if (typeof window === "undefined") return;
  const safeId: ThemeId = VALID_THEME_IDS.has(themeId)
    ? themeId
    : "obsidian-amber";
  try {
    localStorage.setItem(THEME_STORAGE_KEY, safeId);
  } catch {
    // Ignore storage errors
  }
  document.documentElement.dataset.theme = safeId;
  dispatchPreferencesUpdated();
}

export interface PinnedRoom {
  code: string;
  label?: string;
  pinnedAt: number;
}

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

function savePinnedRooms(rooms: PinnedRoom[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      PINNED_ROOMS_STORAGE_KEY,
      JSON.stringify(rooms.slice(0, MAX_PINNED_ROOMS))
    );
  } catch {
    // Ignore storage errors
  }
  dispatchPreferencesUpdated();
}

export function getPinnedRooms(): PinnedRoom[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(PINNED_ROOMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: PinnedRoom[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<PinnedRoom>;
      const code = typeof rec.code === "string" ? normalizeCode(rec.code) : "";
      if (!code || seen.has(code)) continue;
      seen.add(code);
      result.push({
        code,
        ...(typeof rec.label === "string" && rec.label.trim()
          ? { label: rec.label.trim().slice(0, 24) }
          : {}),
        pinnedAt: typeof rec.pinnedAt === "number" ? rec.pinnedAt : Date.now(),
      });
      if (result.length >= MAX_PINNED_ROOMS) break;
    }
    return result;
  } catch {
    return [];
  }
}

export function isRoomPinned(code: string): boolean {
  const norm = normalizeCode(code);
  if (!norm) return false;
  return getPinnedRooms().some((r) => r.code === norm);
}

export function togglePinRoom(code: string, label?: string): boolean {
  const norm = normalizeCode(code);
  if (!norm) return false;
  const current = getPinnedRooms();
  const exists = current.some((r) => r.code === norm);
  if (exists) {
    savePinnedRooms(current.filter((r) => r.code !== norm));
    return false;
  }
  const cleanLabel = label?.trim().slice(0, 24);
  const next: PinnedRoom[] = [
    {
      code: norm,
      ...(cleanLabel ? { label: cleanLabel } : {}),
      pinnedAt: Date.now(),
    },
    ...current,
  ].slice(0, MAX_PINNED_ROOMS);
  savePinnedRooms(next);
  return true;
}

export function updatePinnedRoomLabel(code: string, label: string): void {
  const norm = normalizeCode(code);
  if (!norm) return;
  const cleanLabel = label.trim().slice(0, 24);
  const current = getPinnedRooms();
  const next = current.map((r) => {
    if (r.code !== norm) return r;
    if (cleanLabel) {
      return { ...r, label: cleanLabel };
    }
    return { code: r.code, pinnedAt: r.pinnedAt };
  });
  savePinnedRooms(next);
}

export function unpinRoom(code: string): void {
  const norm = normalizeCode(code);
  if (!norm) return;
  const current = getPinnedRooms();
  savePinnedRooms(current.filter((r) => r.code !== norm));
}
