export interface LyricLine {
  time: number | null;
  text: string;
}

export interface CachedLyrics {
  source: "lrclib" | "manual";
  synced: boolean;
  lines: LyricLine[];
  raw: string;
  updatedAt: number;
}

const LYRICS_CACHE_KEY = "huss_music_lyrics_cache";
const MAX_CACHE_ENTRIES = 40;

const NOISE_BRACKET_RE =
  /[\[\(](?:official\s*(?:music\s*)?video|official\s*audio|lyric(?:s|\s*video)?|audio|hd|4k|hq|mv|m\/v|live(?:\s+at[^)\]]*)?|visualizer|full\s*song|with\s*lyrics|remastered(?:\s*\d{4})?|explicit|clean|prod\.?[^)\]]*)[\]\)]/gi;
const NOISE_PIPE_RE =
  /\|\s*(?:song\s+with\s+lyrics|official\s+.*|lyrics?.*|full\s+song.*|audio.*|4k.*|hd.*|mv.*)$/i;
const FEAT_RE = /\s*(?:ft\.?|feat\.?|featuring)\s+[^-|()[\]]+/gi;

export function cleanTrackTitleForLyrics(rawTitle: string): {
  title: string;
  artist?: string;
} {
  const cleaned = rawTitle
    .replace(NOISE_PIPE_RE, "")
    .replace(NOISE_BRACKET_RE, "")
    .replace(FEAT_RE, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[-\s]+|[-\s]+$/g, "")
    .trim();

  const dashMatch = cleaned.match(/^(.+?)\s[-–—]\s(.+)$/);
  if (dashMatch) {
    return {
      artist: dashMatch[1].trim(),
      title: dashMatch[2].trim(),
    };
  }

  return { title: cleaned || rawTitle.trim() };
}

const LRC_TIME_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(rawText: string): { synced: boolean; lines: LyricLine[] } {
  const rawLines = rawText.split(/\r?\n/);
  const timed: LyricLine[] = [];
  const plain: LyricLine[] = [];

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Skip LRC metadata tags like [ar:...], [ti:...], [al:...], [by:...]
    if (/^\[(?:ar|ti|al|au|by|offset|length|re|ve):/i.test(trimmed)) continue;

    const times: number[] = [];
    LRC_TIME_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_TIME_RE.exec(trimmed)) !== null) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracRaw = match[3] ?? "0";
      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
      if (Number.isFinite(mins) && Number.isFinite(secs) && Number.isFinite(frac)) {
        times.push(mins * 60 + secs + frac);
      }
    }

    const text = trimmed.replace(LRC_TIME_RE, "").trim();
    if (!text) continue;

    if (times.length > 0) {
      for (const t of times) {
        timed.push({ time: t, text });
      }
    } else {
      plain.push({ time: null, text });
    }
  }

  if (timed.length > 0) {
    timed.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    return { synced: true, lines: timed };
  }
  return { synced: false, lines: plain };
}

function readLyricsCache(): Record<string, CachedLyrics> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(LYRICS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, CachedLyrics>)
      : {};
  } catch {
    return {};
  }
}

function writeLyricsCache(cache: Record<string, CachedLyrics>) {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(cache).sort(
      (a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0)
    );
    const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES));
    localStorage.setItem(LYRICS_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedLyrics(trackKey: string): CachedLyrics | null {
  if (!trackKey) return null;
  const cache = readLyricsCache();
  return cache[trackKey] ?? null;
}

export function saveManualLyrics(trackKey: string, rawText: string): CachedLyrics {
  const { synced, lines } = parseLrc(rawText);
  const entry: CachedLyrics = {
    source: "manual",
    synced,
    lines,
    raw: rawText,
    updatedAt: Date.now(),
  };
  const cache = readLyricsCache();
  cache[trackKey] = entry;
  writeLyricsCache(cache);
  return entry;
}

export function clearCachedLyrics(trackKey: string): void {
  if (!trackKey) return;
  const cache = readLyricsCache();
  if (trackKey in cache) {
    delete cache[trackKey];
    writeLyricsCache(cache);
  }
}

interface LrcLibRecord {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

function toCachedEntry(record: LrcLibRecord): CachedLyrics | null {
  const raw = record.syncedLyrics?.trim() || record.plainLyrics?.trim() || "";
  if (!raw) return null;
  const { synced, lines } = parseLrc(raw);
  if (lines.length === 0) return null;
  return {
    source: "lrclib",
    synced: synced && Boolean(record.syncedLyrics),
    lines,
    raw,
    updatedAt: Date.now(),
  };
}

export async function fetchLyricsForTrack(
  trackKey: string,
  rawTitle: string,
  signal?: AbortSignal
): Promise<CachedLyrics | null> {
  const cached = getCachedLyrics(trackKey);
  if (cached) return cached;

  const { title, artist } = cleanTrackTitleForLyrics(rawTitle);
  if (!title) return null;

  try {
    if (artist) {
      const getUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(
        title
      )}&artist_name=${encodeURIComponent(artist)}`;
      const res = await fetch(getUrl, { signal });
      if (res.ok) {
        const entry = toCachedEntry((await res.json()) as LrcLibRecord);
        if (entry) {
          const cache = readLyricsCache();
          cache[trackKey] = entry;
          writeLyricsCache(cache);
          return entry;
        }
      }
    }

    const query = artist ? `${artist} ${title}` : title;
    const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
    const searchRes = await fetch(searchUrl, { signal });
    if (!searchRes.ok) return null;
    const list = (await searchRes.json()) as LrcLibRecord[];
    if (!Array.isArray(list) || list.length === 0) return null;

    // Prefer a result with syncedLyrics first
    const best =
      list.find((item) => item?.syncedLyrics && item.syncedLyrics.trim()) ??
      list.find((item) => item?.plainLyrics && item.plainLyrics.trim());
    if (!best) return null;

    const entry = toCachedEntry(best);
    if (!entry) return null;
    const cache = readLyricsCache();
    cache[trackKey] = entry;
    writeLyricsCache(cache);
    return entry;
  } catch {
    return null;
  }
}
