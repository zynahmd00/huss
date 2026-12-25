"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  getSupabaseClient,
  isPublishableKey,
  isSupabaseConfigured,
} from "@/lib/supabase";
import { safePlay } from "@/lib/media";
import {
  AlertCircle,
  Film,
  Link2,
  Pause,
  Play,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";

type SyncAction = "play" | "pause" | "seek" | "url" | "sync_state";

interface SyncPayload {
  action: SyncAction;
  url: string;
  playing: boolean;
  currentTime: number;
  sentAt: number;
  senderId: string;
}

export interface CinemaPlayerHandle {
  togglePlay: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
}

interface SyncedPlayerProps {
  roomId: string;
  username: string;
  isHost?: boolean;
  isFullscreen?: boolean;
  showCenterControls?: boolean;
  centerFlash?: "play" | "pause" | null;
  onCenterTogglePlay?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onMediaTypeChange?: (isYouTube: boolean) => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  loadVideoById: (videoId: string) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  destroy: () => void;
}

interface YTGlobal {
  Player: new (
    element: HTMLElement | string,
    options: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: {
          data: number;
          target: YTPlayerInstance;
        }) => void;
        onError?: (event: { data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState: {
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const DRIFT_THRESHOLD_SECONDS = 1.5;

function validateRemoteMediaUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractYouTubeId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./, "").toLowerCase();

    if (host === "youtu.be") {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id || null;
    }

    if (
      host === "youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com"
    ) {
      if (url.pathname === "/watch") {
        return url.searchParams.get("v");
      }
      const parts = url.pathname.split("/").filter(Boolean);
      if (
        parts[0] === "shorts" ||
        parts[0] === "embed" ||
        parts[0] === "live"
      ) {
        return parts[1] || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

let ytApiPromise: Promise<YTGlobal> | null = null;

function loadYouTubeIframeAPI(): Promise<YTGlobal> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Window unavailable"));
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTGlobal>((resolve, reject) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      if (window.YT) {
        resolve(window.YT);
      } else {
        reject(new Error("YouTube API loaded without window.YT"));
      }
    };

    const existing = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existing) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        ytApiPromise = null;
        reject(new Error("Failed to load YouTube IFrame API"));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

const SyncedPlayer = forwardRef<CinemaPlayerHandle, SyncedPlayerProps>(
  function SyncedPlayer(
    {
      roomId,
      username,
      isHost = false,
      isFullscreen = false,
      showCenterControls = false,
      centerFlash = null,
      onCenterTogglePlay,
      onPlayingChange,
      onTimeUpdate,
      onMediaTypeChange,
    },
    ref
  ) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const isRemoteRef = useRef(false);
  const [clientId] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${username}-${Date.now()}`
  );

  const [urlInput, setUrlInput] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const [syncStatus, setSyncStatus] = useState<
    "connected" | "connecting" | "error" | "unconfigured"
  >(() => (isSupabaseConfigured() ? "connecting" : "unconfigured"));
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncNote, setLastSyncNote] = useState<string | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const mediaUrlRef = useRef(mediaUrl);
  const playingRef = useRef(playing);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const ytLastTimeRef = useRef(0);
  const ytLastTimestampRef = useRef(0);

  useEffect(() => {
    mediaUrlRef.current = mediaUrl;
  }, [mediaUrl]);

  useEffect(() => {
    playingRef.current = playing;
    onPlayingChange?.(playing);
  }, [playing, onPlayingChange]);

  const youtubeId = mediaUrl ? extractYouTubeId(mediaUrl) : null;

  useEffect(() => {
    onMediaTypeChange?.(Boolean(youtubeId));
  }, [youtubeId, onMediaTypeChange]);

  const getCurrentPlaybackTime = useCallback((): number => {
    if (youtubeId && ytPlayerRef.current) {
      try {
        return ytPlayerRef.current.getCurrentTime() || 0;
      } catch {
        return 0;
      }
    }
    if (videoRef.current) {
      return videoRef.current.currentTime || 0;
    }
    return 0;
  }, [youtubeId]);

  const releaseRemoteGuard = useCallback(() => {
    setTimeout(() => {
      isRemoteRef.current = false;
    }, 450);
  }, []);

  const broadcastEvent = useCallback(
    (action: SyncAction, overrides?: Partial<SyncPayload>) => {
      if (isRemoteRef.current) return;
      const channel = channelRef.current;
      if (!channel) return;

      const payload: SyncPayload = {
        action,
        url: overrides?.url ?? mediaUrlRef.current,
        playing: overrides?.playing ?? playingRef.current,
        currentTime: overrides?.currentTime ?? getCurrentPlaybackTime(),
        sentAt: Date.now(),
        senderId: clientId,
      };

      void channel.send({
        type: "broadcast",
        event: "player-sync",
        payload,
      });
    },
    [clientId, getCurrentPlaybackTime]
  );

  useImperativeHandle(
    ref,
    () => ({
      togglePlay: () => {
        if (youtubeId && ytPlayerRef.current) {
          if (playingRef.current) {
            ytPlayerRef.current.pauseVideo();
          } else {
            ytPlayerRef.current.playVideo();
          }
        } else if (videoRef.current) {
          if (videoRef.current.paused) {
            safePlay(videoRef.current);
          } else {
            videoRef.current.pause();
          }
        }
      },
      seekTo: (seconds: number) => {
        if (!Number.isFinite(seconds)) return;
        if (youtubeId && ytPlayerRef.current) {
          try {
            ytPlayerRef.current.seekTo(seconds, true);
            broadcastEvent("seek", { currentTime: seconds });
          } catch {
            // Ignore transient YT errors
          }
        } else if (videoRef.current) {
          try {
            videoRef.current.currentTime = seconds;
          } catch {
            // Ignore seek errors before metadata loads
          }
        }
      },
      setVolume: (vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        volumeRef.current = clamped;
        if (youtubeId && ytPlayerRef.current) {
          try {
            ytPlayerRef.current.setVolume(Math.round(clamped * 100));
          } catch {
            // Ignore transient YT errors
          }
        } else if (videoRef.current) {
          videoRef.current.volume = clamped;
        }
      },
      setMuted: (muted: boolean) => {
        mutedRef.current = muted;
        if (youtubeId && ytPlayerRef.current) {
          try {
            if (muted) {
              ytPlayerRef.current.mute();
            } else {
              ytPlayerRef.current.unMute();
            }
          } catch {
            // Ignore transient YT errors
          }
        } else if (videoRef.current) {
          videoRef.current.muted = muted;
        }
      },
    }),
    [youtubeId, broadcastEvent]
  );

  // Apply remote sync payload to whichever player is active
  const applyRemoteSync = useCallback(
    (data: SyncPayload) => {
      isRemoteRef.current = true;

      const incomingUrl = data.url ? validateRemoteMediaUrl(data.url) : null;
      const urlChanged = Boolean(
        incomingUrl && incomingUrl !== mediaUrlRef.current
      );
      if (urlChanged && incomingUrl) {
        setPlayerError(null);
        setMediaUrl(incomingUrl);
        setUrlInput(incomingUrl);
      }

      const latencySeconds = Math.max(0, (Date.now() - data.sentAt) / 1000);
      const targetTime =
        data.currentTime + (data.playing ? latencySeconds : 0);

      const targetYtId = extractYouTubeId(incomingUrl || mediaUrlRef.current);

      if (targetYtId && ytPlayerRef.current && !urlChanged) {
        try {
          const localTime = ytPlayerRef.current.getCurrentTime() || 0;
          const drift = Math.abs(localTime - targetTime);
          if (data.action === "seek" || drift > DRIFT_THRESHOLD_SECONDS) {
            ytPlayerRef.current.seekTo(targetTime, true);
          }
          if (data.playing) {
            ytPlayerRef.current.playVideo();
          } else {
            ytPlayerRef.current.pauseVideo();
          }
        } catch {
          // Ignore YouTube player transient errors
        }
      } else if (!targetYtId && videoRef.current && !urlChanged) {
        const videoEl = videoRef.current;
        if (Number.isFinite(targetTime)) {
          const localTime = videoEl.currentTime || 0;
          const drift = Math.abs(localTime - targetTime);
          if (data.action === "seek" || drift > DRIFT_THRESHOLD_SECONDS) {
            try {
              videoEl.currentTime = targetTime;
            } catch {
              // Ignore seek errors before metadata loads
            }
          }
        }
        if (data.playing) {
          safePlay(videoEl);
        } else {
          videoEl.pause();
        }
      }

      setPlaying(data.playing);
      setLastSyncNote(`Synced (${data.action.replace("_", " ")})`);
      releaseRemoteGuard();
    },
    [releaseRemoteGuard]
  );

  // Subscribe to Supabase Realtime sync channel
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return;
    }

    const channel = supabase.channel(`sync-${roomId}`, {
      config: {
        broadcast: { self: false },
      },
    });

    channel
      .on("broadcast", { event: "player-sync" }, ({ payload }) => {
        const data = payload as SyncPayload;
        if (!data || data.senderId === clientId) return;
        applyRemoteSync(data);
      })
      .on("broadcast", { event: "request-sync" }, ({ payload }) => {
        const req = payload as { senderId?: string };
        if (req?.senderId === clientId) return;
        if (!mediaUrlRef.current) return;

        void channel.send({
          type: "broadcast",
          event: "player-sync",
          payload: {
            action: "sync_state",
            url: mediaUrlRef.current,
            playing: playingRef.current,
            currentTime: getCurrentPlaybackTime(),
            sentAt: Date.now(),
            senderId: clientId,
          } satisfies SyncPayload,
        });
      })
      .subscribe((status, err) => {
        if (status === "SUBSCRIBED") {
          setSyncStatus("connected");
          setSyncError(null);
          void channel.send({
            type: "broadcast",
            event: "request-sync",
            payload: { senderId: clientId },
          });
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setSyncStatus("error");
          const hint = isPublishableKey()
            ? "Realtime rejected the sb_publishable_ key. Use the Legacy anon JWT key from Supabase Settings → API."
            : err?.message || "Supabase Realtime sync connection failed.";
          setSyncError(hint);
        }
      });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [roomId, clientId, applyRemoteSync, getCurrentPlaybackTime]);

  // Mount/update YouTube IFrame Player when youtubeId changes
  useEffect(() => {
    if (!youtubeId || !ytContainerRef.current) {
      if (ytPlayerRef.current) {
        ytPlayerRef.current.destroy();
        ytPlayerRef.current = null;
      }
      return;
    }

    let cancelled = false;

    void loadYouTubeIframeAPI()
      .then((YT) => {
        if (cancelled || !ytContainerRef.current) return;

        if (ytPlayerRef.current) {
          ytPlayerRef.current.destroy();
          ytPlayerRef.current = null;
        }

        const mountNode = document.createElement("div");
        mountNode.className = "h-full w-full";
        ytContainerRef.current.innerHTML = "";
        ytContainerRef.current.appendChild(mountNode);

        ytLastTimeRef.current = 0;
        ytLastTimestampRef.current = Date.now();

        ytPlayerRef.current = new YT.Player(mountNode, {
          videoId: youtubeId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: 1,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
          },
          events: {
            onReady: (event) => {
              event.target.setVolume(Math.round(volumeRef.current * 100));
              if (mutedRef.current) {
                event.target.mute();
              } else {
                event.target.unMute();
              }
              if (playingRef.current) {
                event.target.playVideo();
              } else {
                event.target.pauseVideo();
              }
            },
            onStateChange: (event) => {
              if (isRemoteRef.current) return;

              const state = event.data;
              const now = Date.now();
              const currentTime = event.target.getCurrentTime() || 0;

              if (state === YT.PlayerState.PLAYING) {
                const elapsed = (now - ytLastTimestampRef.current) / 1000;
                const expected = ytLastTimeRef.current + elapsed;
                const jumped =
                  ytLastTimestampRef.current > 0 &&
                  Math.abs(currentTime - expected) > 2;

                setPlaying(true);
                broadcastEvent(jumped ? "seek" : "play", {
                  playing: true,
                  currentTime,
                });
                ytLastTimeRef.current = currentTime;
                ytLastTimestampRef.current = now;
              } else if (state === YT.PlayerState.PAUSED) {
                setPlaying(false);
                broadcastEvent("pause", {
                  playing: false,
                  currentTime,
                });
                ytLastTimeRef.current = currentTime;
                ytLastTimestampRef.current = now;
              }
            },
            onError: () => {
              setPlayerError(
                "This YouTube video cannot be embedded or failed to load."
              );
            },
          },
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setPlayerError(
            err instanceof Error
              ? err.message
              : "Failed to initialize YouTube player."
          );
        }
      });

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        ytPlayerRef.current.destroy();
        ytPlayerRef.current = null;
      }
    };
  }, [youtubeId, broadcastEvent]);

  // Sync HTML5 <video> playback state when mediaUrl changes
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!mediaUrl || youtubeId || !videoEl) {
      return;
    }

    videoEl.volume = volumeRef.current;
    videoEl.muted = mutedRef.current;
    if (playingRef.current) {
      safePlay(videoEl);
    }
  }, [mediaUrl, youtubeId]);

  const handleLoadUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHost) return;
    const trimmed = urlInput.trim();
    if (!trimmed) return;

    const safeUrl = validateRemoteMediaUrl(trimmed);
    if (!safeUrl) {
      setPlayerError("Only http:// and https:// video links are allowed.");
      return;
    }

    setPlayerError(null);
    isRemoteRef.current = false;
    setMediaUrl(safeUrl);
    setPlaying(true);

    broadcastEvent("url", {
      url: safeUrl,
      playing: true,
      currentTime: 0,
    });
  };

  const handleNativePlay = () => {
    if (!isHost || isRemoteRef.current) return;
    setPlaying(true);
    broadcastEvent("play", { playing: true });
  };

  const handleNativePause = () => {
    if (!isHost || isRemoteRef.current) return;
    setPlaying(false);
    broadcastEvent("pause", { playing: false });
  };

  const handleNativeSeeked = () => {
    if (!isHost || isRemoteRef.current) return;
    broadcastEvent("seek");
  };

  const handleManualResync = () => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({
      type: "broadcast",
      event: "request-sync",
      payload: { senderId: clientId },
    });
    setLastSyncNote("Requested sync from room");
  };

  return (
    <div
      className={`flex w-full flex-col bg-[#050507] ${
        isFullscreen ? "h-full" : "lg:h-full"
      }`}
    >
      {/* URL Bar (hidden in fullscreen) */}
      {!isFullscreen && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#121317] px-3 py-2 sm:px-4">
        {isHost ? (
          <form onSubmit={handleLoadUrl} className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-1 gap-2">
              <div className="relative flex min-w-0 flex-1 items-center">
                <Link2 className="pointer-events-none absolute left-3 h-4 w-4 text-zinc-500" />
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (playerError) setPlayerError(null);
                  }}
                  placeholder="Paste YouTube URL or direct .mp4 / .webm / .m3u8 URL..."
                  className={`w-full rounded-xl border bg-[#1A1B21] py-2 pl-9 pr-3 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition focus:ring-1 ${
                    urlInput.trim().length === 0
                      ? "border-white/[0.08] focus:border-amber-500/60 focus:ring-amber-500/30"
                      : validateRemoteMediaUrl(urlInput.trim())
                      ? "border-emerald-500/40 focus:border-emerald-500/70 focus:ring-emerald-500/20"
                      : "border-rose-500/50 focus:border-rose-500/70 focus:ring-rose-500/20"
                  }`}
                />
              </div>
            <button
              type="submit"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-[#09090B] transition hover:bg-amber-400 active:scale-[0.99]"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Load
            </button>
            </div>
            {urlInput.trim().length > 0 && (() => {
              const trimmed = urlInput.trim();
              const safe = validateRemoteMediaUrl(trimmed);
              if (!safe) {
                return (
                  <p className="huss-fade-in px-1 text-[10px] text-rose-300">
                    Use an http:// or https:// URL (javascript:, data:, and blob: links are blocked).
                  </p>
                );
              }
              const isYt = Boolean(extractYouTubeId(safe));
              const isDirect = /\.(mp4|webm|m3u8|mov|ogg)(\?|$)/i.test(safe);
              return (
                <p className="huss-fade-in flex items-center gap-1.5 px-1 text-[10px] text-emerald-300/90">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span>
                    {isYt
                      ? "Valid YouTube link"
                      : isDirect
                      ? "Valid direct video stream URL"
                      : "Valid http(s) URL"}
                  </span>
                </p>
              );
            })()}
          </form>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-zinc-300">
            <Film className="h-4 w-4 shrink-0 text-amber-500" />
            <span className="truncate">
              {mediaUrl
                ? "Watching host's synced video"
                : "Waiting for host to load a video"}
            </span>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {lastSyncNote && (
            <span className="hidden text-[11px] text-zinc-400 sm:inline">
              {lastSyncNote}
            </span>
          )}
          <button
            type="button"
            onClick={handleManualResync}
            disabled={syncStatus !== "connected"}
            title="Re-sync playback with room"
            aria-label="Re-sync playback with room"
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#1A1B21] p-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40 sm:px-2.5 sm:py-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
            <span className="hidden sm:inline">
              {isHost ? "Sync" : "Re-sync"}
            </span>
          </button>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium ${
              syncStatus === "connected"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : syncStatus === "connecting"
                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                : syncStatus === "error"
                ? "border-red-500/30 bg-red-500/10 text-red-300"
                : "border-zinc-700 bg-zinc-800/80 text-zinc-400"
            }`}
          >
            {syncStatus === "connected" ? (
              <Wifi className="h-3 w-3" />
            ) : (
              <WifiOff className="h-3 w-3" />
            )}
            <span className="hidden sm:inline">
              {syncStatus === "connected"
                ? "Synced"
                : syncStatus === "connecting"
                ? "Connecting"
                : syncStatus === "error"
                ? "Sync Error"
                : "Offline"}
            </span>
          </span>
        </div>
      </div>
      )}

      {/* Video Stage */}
      <div
        className={`relative flex w-full items-center justify-center overflow-hidden bg-black ${
          isFullscreen ? "h-full flex-1" : "aspect-video lg:aspect-auto lg:flex-1"
        }`}
      >
        {(syncError || playerError) && (
          <div className="absolute left-4 right-4 top-4 z-20 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-950/90 px-3 py-2 text-xs text-red-200 backdrop-blur">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{playerError ?? syncError}</span>
          </div>
        )}

        {!isSupabaseConfigured() && (
          <div className="absolute left-4 top-4 z-20 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 backdrop-blur">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            Supabase env vars missing — local playback only.
          </div>
        )}

        {mediaUrl ? (
          youtubeId ? (
            <div ref={ytContainerRef} className="h-full w-full" />
          ) : (
            <video
              ref={videoRef}
              src={mediaUrl}
              playsInline
              onLoadedMetadata={() => {
                const videoEl = videoRef.current;
                if (videoEl) {
                  onTimeUpdate?.(
                    videoEl.currentTime || 0,
                    Number.isFinite(videoEl.duration) ? videoEl.duration : 0
                  );
                }
                if (playingRef.current) {
                  safePlay(videoEl);
                }
              }}
              onTimeUpdate={() => {
                const videoEl = videoRef.current;
                if (videoEl) {
                  onTimeUpdate?.(
                    videoEl.currentTime || 0,
                    Number.isFinite(videoEl.duration) ? videoEl.duration : 0
                  );
                }
              }}
              onPlay={handleNativePlay}
              onPause={handleNativePause}
              onSeeked={handleNativeSeeked}
              onError={() =>
                setPlayerError(
                  "Could not play this video URL. Check that it is a direct .mp4/.webm/.m3u8 stream."
                )
              }
              className="h-full w-full cursor-pointer touch-manipulation bg-black object-contain"
            />
          )
        ) : isHost ? (
          <div className="flex max-w-md flex-col items-center px-6 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121317] text-amber-500 shadow-lg">
              <Film className="h-7 w-7" />
            </div>
            <h2 className="font-heading text-lg font-semibold text-zinc-100">
              Ready for Link Sync
            </h2>
            <p className="mt-1.5 text-sm text-zinc-400">
              Paste a YouTube link or direct{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-zinc-300">
                .mp4
              </code>{" "}
              /{" "}
              <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-xs text-zinc-300">
                .m3u8
              </code>{" "}
              URL above to watch together in real time.
            </p>
          </div>
        ) : (
          <div className="flex max-w-md flex-col items-center px-6 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121317] text-amber-500 shadow-lg">
              <Film className="h-7 w-7" />
            </div>
            <h2 className="font-heading text-lg font-semibold text-zinc-100">
              Waiting for host to load a video...
            </h2>
            <p className="mt-1.5 text-sm text-zinc-400">
              Once the host loads a YouTube or video link, it will play here in
              sync.
            </p>
          </div>
        )}

        {/* True-centered Play/Pause Flash & Fullscreen Center Overlay (direct video only) */}
        {mediaUrl && !youtubeId && centerFlash && !showCenterControls && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/15 bg-[#14151A]/85 text-white shadow-2xl backdrop-blur-md">
              {centerFlash === "play" ? (
                <Play className="h-6 w-6 translate-x-[1.5px] fill-current" />
              ) : (
                <Pause className="h-6 w-6 fill-current" />
              )}
            </div>
          </div>
        )}

        {mediaUrl && !youtubeId && showCenterControls && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCenterTogglePlay?.();
              }}
              aria-label={playing ? "Pause" : "Play"}
              className="pointer-events-auto flex h-14 w-14 items-center justify-center rounded-full border border-white/20 bg-[#14151A]/80 text-white shadow-2xl backdrop-blur-md transition hover:scale-105 hover:bg-[#1A1B21] active:scale-95"
            >
              {playing ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="h-6 w-6 translate-x-[1.5px] fill-current" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default SyncedPlayer;
