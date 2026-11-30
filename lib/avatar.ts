const PASTEL_PALETTE = [
  "#BAE6FD", // sky
  "#BBF7D0", // mint
  "#FED7AA", // peach
  "#DDD6FE", // lavender
  "#FDE68A", // soft butter
  "#FBCFE8", // rose
] as const;

export function getMonogramInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return "??";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export function getPastelColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return PASTEL_PALETTE[Math.abs(hash) % PASTEL_PALETTE.length];
}
