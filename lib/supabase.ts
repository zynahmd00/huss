import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;

export function getNormalizedSupabaseUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!raw || raw.includes("your-project.supabase.co")) {
    return null;
  }
  const normalized = raw.replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
  if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
    return null;
  }
  return normalized;
}

export function isSupabaseConfigured(): boolean {
  const url = getNormalizedSupabaseUrl();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !key || key.includes("your_supabase_anon_key")) {
    return false;
  }

  return true;
}

export function isPublishableKey(): boolean {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  return key.startsWith("sb_publishable_");
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) {
    return null;
  }

  if (!cachedClient) {
    const url = getNormalizedSupabaseUrl()!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!.trim();

    cachedClient = createClient(url, key, {
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  }

  return cachedClient;
}
