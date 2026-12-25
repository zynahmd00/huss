"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  AudioPresets,
  ConnectionState,
  LocalTrackPublication,
  RemoteAudioTrack,
  RemoteTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import {
  ArrowLeft,
  Check,
  Copy,
  Disc3,
  Heart,
  Headphones,
  Home,
  Library,
  Link2,
  ListMusic,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Quote,
  Repeat,
  Repeat1,
  Shield,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { getSupabaseClient } from "@/lib/supabase";
import {
  cleanAudioFileTitle,
  extractYouTubeId,
  getYouTubeThumbnailUrl,
  loadYouTubeIframeAPI,
  validateRemoteMediaUrl,
  type YTPlayerInstance,
} from "@/lib/mediaUrl";
import {
  clearCachedLyrics,
  cleanTrackTitleForLyrics,
  fetchLyricsForTrack,
  saveManualLyrics,
  type CachedLyrics,
} from "@/lib/lyrics";
import { safePlay } from "@/lib/media";
import { type ScreenAudioBitrate } from "@/lib/screenShareConfig";
import HoldToConfirmButton from "@/components/HoldToConfirmButton";
import { ScallopedPlayButton } from "@/components/ScallopedArtworkPlayer";
import {
  AddView,
  AudioQualityControls,
  HomeView,
  LibraryView,
  SquareArtwork,
  TrackRow,
  getTrackStableKey,
  type AddSubTab,
  type HomeFilter,
  type LibraryTab,
} from "@/components/ListenTogetherViews";
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";

export const MUSIC_AUDIO_TRACK_NAME = "huss-music-audio";
const MUSIC_AUDIO_STREAM_NAME = "huss-music-stream";
const DRIFT_THRESHOLD_SEC = 1.1;

function deduplicateQueue(items: MusicQueueItem[]): MusicQueueItem[] {
  const seen = new Set<string>();
  const out: MusicQueueItem[] = [];
  for (const item of items) {
    const k = getTrackStableKey(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

const LIKED_STORAGE_KEY = "huss_music_liked";
const RECENT_STORAGE_KEY = "huss_music_recent";
const MAX_LIKED_ITEMS = 80;
const MAX_RECENT_ITEMS = 40;

type TrackKind = "youtube" | "direct" | "local";
type RepeatMode = "off" | "one" | "all";
type StageView = "now-playing" | "fullscreen-art" | "lyrics";
type BrowseView = "home" | "add" | "library";
type MobileView = StageView | BrowseView;
type DesktopRightTab = "queue" | "library" | "home" | "add";

export interface MusicQueueItem {
  id: string;
  kind: TrackKind;
  title: string;
  url: string;
  youtubeId?: string;
  thumbnailUrl?: string;
  addedBy: string;
  addedByIdentity: string;
}

interface MusicStatePayload {
  currentTrack: MusicQueueItem | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
  allowGuestsControl: boolean;
  sentAt: number;
  senderIdentity: string;
}

interface MusicControlPayload {
  action:
    | "play"
    | "pause"
    | "seek"
    | "next"
    | "prev"
    | "repeat"
    | "shuffle"
    | "guest-lock";
  currentTime?: number;
  repeatMode?: RepeatMode;
  shuffle?: boolean;
  allowGuestsControl?: boolean;
  sentAt: number;
  senderIdentity: string;
}

interface MusicQueuePayload {
  queue: MusicQueueItem[];
  currentTrack?: MusicQueueItem | null;
  playing?: boolean;
  currentTime?: number;
  sentAt: number;
  senderIdentity: string;
}

interface ListenTogetherPlayerProps {
  roomId: string;
  username: string;
  room: Room | null;
  isHost: boolean;
  hostIdentity: string | null;
  isActiveMode: boolean;
  onCopyCode: () => void;
  onCopyLink: () => void;
  copiedCode: boolean;
  copiedLink: boolean;
  onOpenMobileChat?: () => void;
  mobileChatUnreadCount?: number;
  participantCount?: number;
}

type CapturableAudioElement = HTMLAudioElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const rounded = Math.floor(sec);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function readStoredTracks(key: string): MusicQueueItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MusicQueueItem =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as MusicQueueItem).id === "string" &&
        typeof (item as MusicQueueItem).title === "string" &&
        typeof (item as MusicQueueItem).url === "string"
    );
  } catch {
    return [];
  }
}

function writeStoredTracks(key: string, items: MusicQueueItem[], cap: number) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, cap)));
  } catch {
    // Ignore storage quota errors
  }
}

function EqBars() {
  return (
    <span aria-hidden="true" className="inline-flex h-2.5 shrink-0 items-end gap-0.5">
      <span className="huss-eq-bar h-2.5 w-0.5 rounded-full bg-rose-400 [animation-delay:0ms]" />
      <span className="huss-eq-bar h-2.5 w-0.5 rounded-full bg-rose-400 [animation-delay:200ms]" />
      <span className="huss-eq-bar h-2.5 w-0.5 rounded-full bg-rose-400 [animation-delay:400ms]" />
    </span>
  );
}

function HorizontalScrubber({
  currentTime,
  duration,
  canSeek,
  onSeek,
  compact = false,
}: {
  currentTime: number;
  duration: number;
  canSeek: boolean;
  onSeek: (sec: number) => void;
  compact?: boolean;
}) {
  const pct =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  return (
    <div className="w-full">
      <div className="relative flex h-5 w-full items-center">
        <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/15">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-rose-400 to-zinc-100 transition-all duration-150"
            style={{ width: `${pct}%` }}
          />
        </div>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_10px_rgba(251,113,133,0.55)] transition-all duration-150"
          style={{ left: `${pct}%` }}
        />
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.5}
          disabled={!canSeek || !duration}
          value={Math.min(currentTime, duration || 0)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Seek track"
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
        />
      </div>
      <div
        className={`flex items-center justify-between font-mono tabular-nums text-zinc-400 ${
          compact ? "text-[10px]" : "text-[11px]"
        }`}
      >
        <span className="text-zinc-200">{formatTime(currentTime)}</span>
        <span>{formatTime(duration)}</span>
      </div>
    </div>
  );
}

let fallbackIdSeq = 0;
function generateTrackId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  fallbackIdSeq += 1;
  return `track-${fallbackIdSeq}`;
}

export default function ListenTogetherPlayer({
  roomId,
  username,
  room,
  isHost,
  hostIdentity,
  isActiveMode,
  onCopyCode,
  onCopyLink,
  copiedCode,
  copiedLink,
  onOpenMobileChat,
  mobileChatUnreadCount = 0,
  participantCount,
}: ListenTogetherPlayerProps) {
  const localIdentity = room?.localParticipant?.identity ?? username;
  // Never trust participant.metadata.isHost — strictly compare server-issued hostIdentity
  const isVerifiedHost = Boolean(
    isHost || (hostIdentity && room?.localParticipant?.identity === hostIdentity)
  );

  // Core playback & sync state
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [currentTrack, setCurrentTrack] = useState<MusicQueueItem | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [shuffle, setShuffle] = useState(false);
  const [allowGuestsControl, setAllowGuestsControl] = useState(true);

  // Navigation state across the 6 views
  const [mobileView, setMobileView] = useState<MobileView>("home");
  const [desktopStageView, setDesktopStageView] =
    useState<StageView>("now-playing");
  const [desktopRightTab, setDesktopRightTab] =
    useState<DesktopRightTab>("queue");
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("queue");
  const [homeFilter, setHomeFilter] = useState<HomeFilter>("all");
  const [addSubTab, setAddSubTab] = useState<AddSubTab>("all");
  const prevBrowseViewRef = useRef<BrowseView>("home");

  // Menus & overlays
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showVolumePopover, setShowVolumePopover] = useState(false);
  const [showAudioQualityModal, setShowAudioQualityModal] = useState(false);
  const [showVideoSheet, setShowVideoSheet] = useState(false);
  const [showLyricsModal, setShowLyricsModal] = useState(false);
  const [lyricsDraft, setLyricsDraft] = useState("");
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Real persisted localStorage state
  const [likedTracks, setLikedTracks] = useState<MusicQueueItem[]>([]);
  const [recentTracks, setRecentTracks] = useState<MusicQueueItem[]>([]);

  // Lyrics state
  const [lyricsData, setLyricsData] = useState<CachedLyrics | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);

  // Independent local music volume (never alters friends' voice volume)
  const [musicVolume, setMusicVolume] = useState(0.85);
  const [musicMuted, setMusicMuted] = useState(false);

  // Audio publish quality for Local Audio streaming
  const [audioBitrate, setAudioBitrate] = useState<ScreenAudioBitrate>(128_000);
  const [redEnabled, setRedEnabled] = useState(true);

  // Input & feedback state
  const [urlInput, setUrlInput] = useState("");
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [isReceivingLocalAudio, setIsReceivingLocalAudio] = useState(false);
  const [isPublishingLocalAudio, setIsPublishingLocalAudio] = useState(false);
  const [localAudioUrl, setLocalAudioUrl] = useState<string | null>(null);

  const canControl = isVerifiedHost || allowGuestsControl;
  const activeYoutubeId =
    currentTrack?.kind === "youtube" ? currentTrack.youtubeId ?? null : null;

  const upcomingQueue = useMemo(() => {
    const curKey = currentTrack ? getTrackStableKey(currentTrack) : null;
    return deduplicateQueue(
      queue.filter(
        (item) =>
          !currentTrack ||
          (item.id !== currentTrack.id && getTrackStableKey(item) !== curKey)
      )
    );
  }, [queue, currentTrack]);
  const upcomingCount = upcomingQueue.length;

  const currentTrackKey = currentTrack ? getTrackStableKey(currentTrack) : "";
  const isCurrentLiked = useMemo(
    () =>
      Boolean(
        currentTrack &&
          likedTracks.some((item) => getTrackStableKey(item) === currentTrackKey)
      ),
    [currentTrack, likedTracks, currentTrackKey]
  );

  // Live LiveKit participants for Home "Rooms & Friends" card
  const [liveMembers, setLiveMembers] = useState<
    Array<{ identity: string; name: string; isLocal: boolean }>
  >([]);

  useEffect(() => {
    const syncMembers = () => {
      if (!room) {
        setLiveMembers([{ identity: username, name: username, isLocal: true }]);
        return;
      }
      const list: Array<{ identity: string; name: string; isLocal: boolean }> =
        [];
      const lp = room.localParticipant;
      if (lp) {
        list.push({
          identity: lp.identity,
          name: lp.name || username,
          isLocal: true,
        });
      }
      for (const rp of room.remoteParticipants.values()) {
        list.push({
          identity: rp.identity,
          name: rp.name || rp.identity,
          isLocal: false,
        });
      }
      setLiveMembers(list);
    };
    queueMicrotask(syncMembers);
    if (!room) return;
    room.on(RoomEvent.ParticipantConnected, syncMembers);
    room.on(RoomEvent.ParticipantDisconnected, syncMembers);
    room.on(RoomEvent.ParticipantNameChanged, syncMembers);
    return () => {
      room.off(RoomEvent.ParticipantConnected, syncMembers);
      room.off(RoomEvent.ParticipantDisconnected, syncMembers);
      room.off(RoomEvent.ParticipantNameChanged, syncMembers);
    };
  }, [room, username]);

  // Hydrate liked & recent from localStorage cleanly after mount
  useEffect(() => {
    queueMicrotask(() => {
      setLikedTracks(readStoredTracks(LIKED_STORAGE_KEY));
      setRecentTracks(readStoredTracks(RECENT_STORAGE_KEY));
    });
  }, []);

  const recordRecentTrack = useCallback((item: MusicQueueItem) => {
    const key = getTrackStableKey(item);
    setRecentTracks((prev) => {
      const next = [
        item,
        ...prev.filter((entry) => getTrackStableKey(entry) !== key),
      ].slice(0, MAX_RECENT_ITEMS);
      writeStoredTracks(RECENT_STORAGE_KEY, next, MAX_RECENT_ITEMS);
      return next;
    });
  }, []);

  const toggleLikeTrack = useCallback((item: MusicQueueItem) => {
    const key = getTrackStableKey(item);
    setLikedTracks((prev) => {
      const exists = prev.some((entry) => getTrackStableKey(entry) === key);
      const next = exists
        ? prev.filter((entry) => getTrackStableKey(entry) !== key)
        : [item, ...prev].slice(0, MAX_LIKED_ITEMS);
      writeStoredTracks(LIKED_STORAGE_KEY, next, MAX_LIKED_ITEMS);
      return next;
    });
  }, []);

  // Refs for sync & media control
  const channelRef = useRef<RealtimeChannel | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const directAudioRef = useRef<CapturableAudioElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteTrackObjRef = useRef<RemoteAudioTrack | null>(null);
  const publishedMusicPubRef = useRef<LocalTrackPublication | null>(null);
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const localFilesMapRef = useRef<
    Map<string, { file: File; objectUrl: string }>
  >(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaElemSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const mediaElemDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const lastAppliedRemoteAtRef = useRef<number>(0);
  const wantPlayRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  const isRemoteActionRef = useRef(false);
  const queueRef = useRef(queue);
  const currentTrackRef = useRef(currentTrack);
  const playingRef = useRef(playing);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(duration);
  const repeatModeRef = useRef(repeatMode);
  const shuffleRef = useRef(shuffle);
  const allowGuestsRef = useRef(allowGuestsControl);
  const musicVolumeRef = useRef(musicVolume);
  const musicMutedRef = useRef(musicMuted);
  const localIdentityRef = useRef(localIdentity);
  const hostIdentityRef = useRef(hostIdentity);
  const handleTrackEndedRef = useRef<() => void>(() => {});

  // Elastic overscroll refs
  const { scrollRef: lyricsScrollRef, contentRef: lyricsContentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const { scrollRef: desktopLyricsScrollRef, contentRef: desktopLyricsContentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const { scrollRef: desktopRightScrollRef, contentRef: desktopRightContentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);
  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);
  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);
  useEffect(() => {
    repeatModeRef.current = repeatMode;
  }, [repeatMode]);
  useEffect(() => {
    shuffleRef.current = shuffle;
  }, [shuffle]);
  useEffect(() => {
    allowGuestsRef.current = allowGuestsControl;
  }, [allowGuestsControl]);
  useEffect(() => {
    musicVolumeRef.current = musicVolume;
  }, [musicVolume]);
  useEffect(() => {
    musicMutedRef.current = musicMuted;
  }, [musicMuted]);
  useEffect(() => {
    localIdentityRef.current = localIdentity;
  }, [localIdentity]);
  useEffect(() => {
    hostIdentityRef.current = hostIdentity;
  }, [hostIdentity]);

  // Best-effort lyrics lookup via lrclib.net (cached in huss_music_lyrics_cache)
  useEffect(() => {
    if (!currentTrack) {
      queueMicrotask(() => {
        setLyricsData(null);
        setLyricsLoading(false);
      });
      return;
    }
    const key = getTrackStableKey(currentTrack);
    const controller = new AbortController();
    queueMicrotask(() => {
      setLyricsLoading(true);
      setLyricsData(null);
    });
    void fetchLyricsForTrack(key, currentTrack.title, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setLyricsData(res);
          setLyricsLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLyricsLoading(false);
        }
      });
    return () => controller.abort();
  }, [currentTrack]);

  // Active synced lyric index
  const activeLyricIndex = useMemo(() => {
    if (!lyricsData?.synced || lyricsData.lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lyricsData.lines.length; i++) {
      const t = lyricsData.lines[i].time;
      if (t !== null && t <= currentTime + 0.15) idx = i;
      else break;
    }
    return idx;
  }, [lyricsData, currentTime]);

  useEffect(() => {
    if (
      activeLyricIndex >= 0 &&
      (mobileView === "lyrics" || desktopStageView === "lyrics")
    ) {
      activeLyricRef.current?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }
  }, [activeLyricIndex, mobileView, desktopStageView]);

  // Navigation helpers
  const openStageView = useCallback((view: StageView) => {
    setMobileView((prev) => {
      if (prev === "home" || prev === "add" || prev === "library") {
        prevBrowseViewRef.current = prev;
      }
      return view;
    });
    setDesktopStageView(view);
    setShowMoreMenu(false);
    setShowVolumePopover(false);
  }, []);

  const openBrowseView = useCallback((view: BrowseView) => {
    prevBrowseViewRef.current = view;
    setMobileView(view);
    setShowMoreMenu(false);
    setShowVolumePopover(false);
  }, []);

  const handleBackFromImmersive = useCallback(() => {
    if (mobileView === "fullscreen-art" || mobileView === "lyrics") {
      setMobileView("now-playing");
      setDesktopStageView("now-playing");
    } else {
      setMobileView(prevBrowseViewRef.current);
    }
  }, [mobileView]);

  // Cleanly stop & unpublish ONLY "huss-music-audio" (never revokes cached ObjectURLs while in Queue/Recent)
  const stopLocalAudioBroadcast = useCallback(async () => {
    const localParticipant = room?.localParticipant;
    if (publishedMusicPubRef.current) {
      try {
        if (localParticipant && publishedMusicPubRef.current.track) {
          await localParticipant.unpublishTrack(
            publishedMusicPubRef.current.track,
            false
          );
        }
      } catch {
        // Ignore cleanup errors
      }
      publishedMusicPubRef.current = null;
    }
    if (localParticipant) {
      for (const pub of localParticipant.trackPublications.values()) {
        if (pub.trackName === MUSIC_AUDIO_TRACK_NAME && pub.track) {
          try {
            await localParticipant.unpublishTrack(pub.track, false);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    }
    if (localAudioTrackRef.current) {
      // Do not stop a MediaStreamDestination track reused by AudioContext fallback
      const isCtxTrack =
        mediaElemDestRef.current?.stream
          .getAudioTracks()
          .includes(localAudioTrackRef.current) ?? false;
      if (!isCtxTrack) {
        try {
          localAudioTrackRef.current.stop();
        } catch {
          // Ignore
        }
      }
      localAudioTrackRef.current = null;
    }
    setIsPublishingLocalAudio(false);
  }, [room]);

  // Revoke all session-cached local ObjectURLs & close AudioContext only on unmount
  useEffect(() => {
    const filesMap = localFilesMapRef.current;
    return () => {
      for (const entry of filesMap.values()) {
        try {
          URL.revokeObjectURL(entry.objectUrl);
        } catch {
          // Ignore
        }
      }
      filesMap.clear();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        mediaElemSourceRef.current = null;
        mediaElemDestRef.current = null;
      }
    };
  }, []);

  const captureAndPublishLocalAudio = useCallback(
    async (audioEl: CapturableAudioElement) => {
      if (!room || room.state !== ConnectionState.Connected) return;

      // Wait briefly for metadata/canplay if not yet loaded
      if (audioEl.readyState < 1) {
        await new Promise<void>((resolve) => {
          const done = () => {
            audioEl.removeEventListener("loadedmetadata", done);
            audioEl.removeEventListener("canplay", done);
            audioEl.removeEventListener("error", done);
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(done, 4000);
          audioEl.addEventListener("loadedmetadata", done, { once: true });
          audioEl.addEventListener("canplay", done, { once: true });
          audioEl.addEventListener("error", done, { once: true });
        });
      }

      let rawTrack: MediaStreamTrack | null = null;

      // 1) Try native captureStream() / mozCaptureStream()
      const captureFn =
        audioEl.captureStream?.bind(audioEl) ??
        audioEl.mozCaptureStream?.bind(audioEl);
      if (captureFn) {
        try {
          const stream = captureFn();
          rawTrack = stream.getAudioTracks()[0] ?? null;
          if (!rawTrack) {
            rawTrack = await new Promise<MediaStreamTrack | null>((resolve) => {
              const onAdd = (ev: MediaStreamTrackEvent) => {
                if (ev.track.kind === "audio") {
                  stream.removeEventListener("addtrack", onAdd);
                  window.clearTimeout(timer);
                  resolve(ev.track);
                }
              };
              const timer = window.setTimeout(() => {
                stream.removeEventListener("addtrack", onAdd);
                resolve(stream.getAudioTracks()[0] ?? null);
              }, 1200);
              stream.addEventListener("addtrack", onAdd);
            });
          }
        } catch {
          rawTrack = null;
        }
      }

      // 2) Fallback: AudioContext (createMediaElementSource once per element)
      if (!rawTrack) {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as Window & { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext;
          if (AudioCtx) {
            if (!audioCtxRef.current) {
              audioCtxRef.current = new AudioCtx();
            }
            const ctx = audioCtxRef.current;
            if (ctx.state === "suspended") {
              await ctx.resume().catch(() => {});
            }
            if (!mediaElemSourceRef.current) {
              mediaElemSourceRef.current =
                ctx.createMediaElementSource(audioEl);
            }
            if (!mediaElemDestRef.current) {
              mediaElemDestRef.current = ctx.createMediaStreamDestination();
              mediaElemSourceRef.current.connect(ctx.destination);
              mediaElemSourceRef.current.connect(mediaElemDestRef.current);
            }
            rawTrack = mediaElemDestRef.current.stream.getAudioTracks()[0] ?? null;
          }
        } catch {
          rawTrack = null;
        }
      }

      if (!rawTrack) {
        setLocalNotice(
          "Playing locally — room streaming unavailable on this browser"
        );
        return;
      }

      try {
        await rawTrack.applyConstraints({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          voiceIsolation: false,
          channelCount: 2,
          sampleRate: 48000,
        } as MediaTrackConstraints);
      } catch {
        try {
          await rawTrack.applyConstraints({
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          });
        } catch {
          // Proceed with browser defaults
        }
      }

      try {
        localAudioTrackRef.current = rawTrack;
        const pub = await room.localParticipant.publishTrack(rawTrack, {
          name: MUSIC_AUDIO_TRACK_NAME,
          source: Track.Source.Unknown,
          stream: MUSIC_AUDIO_STREAM_NAME,
          audioPreset: {
            ...AudioPresets.musicHighQualityStereo,
            maxBitrate: audioBitrate,
          },
          forceStereo: true,
          dtx: false,
          red: redEnabled,
        });
        publishedMusicPubRef.current = pub;
        setIsPublishingLocalAudio(true);
      } catch {
        setLocalNotice(
          "Playing locally — room streaming unavailable on this browser"
        );
      }
    },
    [room, audioBitrate, redEnabled]
  );

  useEffect(() => {
    if (!isActiveMode) {
      const id = window.setTimeout(() => {
        void stopLocalAudioBroadcast();
      }, 0);
      return () => window.clearTimeout(id);
    }
  }, [isActiveMode, stopLocalAudioBroadcast]);

  useEffect(() => {
    return () => {
      void stopLocalAudioBroadcast();
    };
  }, [stopLocalAudioBroadcast]);

  // Attach remote "huss-music-audio" strictly to our single dedicated <audio> element
  useEffect(() => {
    if (!room) return;

    const attachRemoteMusic = (track: RemoteTrack) => {
      if (!(track instanceof RemoteAudioTrack)) return;
      try {
        track.detach();
      } catch {
        // Ignore
      }
      remoteTrackObjRef.current = track;
      const el = remoteAudioRef.current;
      if (el) {
        track.attach(el);
        el.volume = musicMutedRef.current ? 0 : musicVolumeRef.current;
        el.muted = musicMutedRef.current;
        safePlay(el);
      }
      track.setVolume(musicMutedRef.current ? 0 : musicVolumeRef.current);
      setIsReceivingLocalAudio(true);
    };

    const detachRemoteMusic = (track?: RemoteTrack) => {
      if (track && remoteTrackObjRef.current === track) {
        try {
          if (remoteAudioRef.current) {
            track.detach(remoteAudioRef.current);
          } else {
            track.detach();
          }
        } catch {
          // Ignore
        }
        remoteTrackObjRef.current = null;
      }
      setIsReceivingLocalAudio(false);
    };

    const scanExisting = () => {
      let found = false;
      for (const p of room.remoteParticipants.values()) {
        for (const pub of p.audioTrackPublications.values()) {
          if (
            pub.trackName === MUSIC_AUDIO_TRACK_NAME &&
            pub.track instanceof RemoteAudioTrack
          ) {
            found = true;
            if (remoteTrackObjRef.current !== pub.track) {
              attachRemoteMusic(pub.track);
            }
          }
        }
      }
      if (!found && remoteTrackObjRef.current) {
        detachRemoteMusic(remoteTrackObjRef.current);
      }
    };

    scanExisting();

    const onSub = (track: RemoteTrack, pub: { trackName?: string }) => {
      if (pub.trackName === MUSIC_AUDIO_TRACK_NAME) attachRemoteMusic(track);
    };
    const onUnsub = (track: RemoteTrack, pub: { trackName?: string }) => {
      if (pub.trackName === MUSIC_AUDIO_TRACK_NAME) detachRemoteMusic(track);
    };

    room.on(RoomEvent.TrackSubscribed, onSub);
    room.on(RoomEvent.TrackUnsubscribed, onUnsub);
    room.on(RoomEvent.ParticipantDisconnected, scanExisting);

    return () => {
      room.off(RoomEvent.TrackSubscribed, onSub);
      room.off(RoomEvent.TrackUnsubscribed, onUnsub);
      room.off(RoomEvent.ParticipantDisconnected, scanExisting);
      if (remoteTrackObjRef.current) {
        detachRemoteMusic(remoteTrackObjRef.current);
      }
    };
  }, [room]);

  // Apply independent Music Volume to YT, direct <audio>, and remote LiveKit audio
  useEffect(() => {
    const effVol = musicMuted ? 0 : musicVolume;
    if (ytPlayerRef.current) {
      try {
        ytPlayerRef.current.setVolume(Math.round(effVol * 100));
        if (musicMuted) ytPlayerRef.current.mute();
        else ytPlayerRef.current.unMute();
      } catch {
        // Ignore transient YT errors
      }
    }
    if (directAudioRef.current) {
      directAudioRef.current.volume = effVol;
      directAudioRef.current.muted = musicMuted;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.volume = effVol;
      remoteAudioRef.current.muted = musicMuted;
    }
    if (remoteTrackObjRef.current) {
      remoteTrackObjRef.current.setVolume(effVol);
    }
  }, [musicVolume, musicMuted]);

  const sendMusicState = useCallback(
    (overrides?: Partial<MusicStatePayload>) => {
      const ch = channelRef.current;
      if (!ch) return;
      const payload: MusicStatePayload = {
        currentTrack: currentTrackRef.current,
        playing: playingRef.current,
        currentTime: currentTimeRef.current,
        duration: durationRef.current,
        repeatMode: repeatModeRef.current,
        shuffle: shuffleRef.current,
        allowGuestsControl: allowGuestsRef.current,
        sentAt: Date.now(),
        senderIdentity: localIdentityRef.current,
        ...overrides,
      };
      void ch
        .send({ type: "broadcast", event: "music-state", payload })
        .catch(() => {});
    },
    []
  );

  const sendMusicControl = useCallback(
    (payload: Omit<MusicControlPayload, "sentAt" | "senderIdentity">) => {
      const ch = channelRef.current;
      if (!ch) return;
      void ch
        .send({
          type: "broadcast",
          event: "music-control",
          payload: {
            ...payload,
            sentAt: Date.now(),
            senderIdentity: localIdentityRef.current,
          } satisfies MusicControlPayload,
        })
        .catch(() => {});
    },
    []
  );

  const sendQueueSnapshot = useCallback(
    (
      nextQueue: MusicQueueItem[],
      trackOverride?: MusicQueueItem | null,
      playOverride?: boolean,
      timeOverride?: number
    ) => {
      const ch = channelRef.current;
      if (!ch) return;
      const payload: MusicQueuePayload = {
        queue: nextQueue,
        currentTrack:
          trackOverride !== undefined ? trackOverride : currentTrackRef.current,
        playing: playOverride !== undefined ? playOverride : playingRef.current,
        currentTime:
          timeOverride !== undefined ? timeOverride : currentTimeRef.current,
        sentAt: Date.now(),
        senderIdentity: localIdentityRef.current,
      };
      void ch
        .send({ type: "broadcast", event: "music-queue", payload })
        .catch(() => {});
    },
    []
  );

  const applySeekInternal = useCallback((targetTime: number, force = false) => {
    const safeTime = Math.max(0, targetTime);
    const curLocal = currentTimeRef.current;
    if (!force && Math.abs(curLocal - safeTime) <= DRIFT_THRESHOLD_SEC) {
      return;
    }
    setCurrentTime(safeTime);
    currentTimeRef.current = safeTime;
    const track = currentTrackRef.current;
    if (!track) return;
    if (track.kind === "youtube" && ytPlayerRef.current) {
      try {
        const cur = ytPlayerRef.current.getCurrentTime() || 0;
        if (force || Math.abs(cur - safeTime) > DRIFT_THRESHOLD_SEC) {
          ytPlayerRef.current.seekTo(safeTime, true);
        }
      } catch {
        // Ignore transient YT error
      }
    } else if (directAudioRef.current) {
      const cur = directAudioRef.current.currentTime || 0;
      if (force || Math.abs(cur - safeTime) > DRIFT_THRESHOLD_SEC) {
        try {
          directAudioRef.current.currentTime = safeTime;
        } catch {
          // Ignore seek error before ready
        }
      }
    }
  }, []);

  const pickNextTrack = useCallback(
    (direction: "next" | "prev", autoEnded = false): MusicQueueItem | null => {
      const list = queueRef.current;
      const cur = currentTrackRef.current;
      if (list.length === 0) return autoEnded ? null : cur;
      if (autoEnded && repeatModeRef.current === "one" && cur) return cur;

      if (shuffleRef.current && list.length > 1) {
        const candidates = list.filter((i) => i.id !== cur?.id);
        return (
          candidates[Math.floor(Math.random() * candidates.length)] ?? list[0]
        );
      }

      const idx = cur ? list.findIndex((i) => i.id === cur.id) : -1;
      if (direction === "prev") {
        if (idx > 0) return list[idx - 1];
        return repeatModeRef.current === "all" ? list[list.length - 1] : list[0];
      }
      if (idx >= 0 && idx < list.length - 1) return list[idx + 1];
      if (repeatModeRef.current === "all" || !autoEnded) return list[0];
      return null;
    },
    []
  );

  const playTrackItem = useCallback(
    (
      item: MusicQueueItem | null,
      startAt = 0,
      broadcast = true,
      switchToNowPlaying = false
    ) => {
      setLocalNotice(null);
      setLocalError(null);
      setAutoplayBlocked(false);

      // Guard local tracks from localStorage that no longer have a live ObjectURL
      if (item && item.kind === "local") {
        const cached = localFilesMapRef.current.get(getTrackStableKey(item));
        if (!cached) {
          setCurrentTrack(item);
          currentTrackRef.current = item;
          setCurrentTime(0);
          currentTimeRef.current = 0;
          setDuration(0);
          durationRef.current = 0;
          setPlaying(false);
          playingRef.current = false;
          wantPlayRef.current = false;
          setLocalAudioUrl(null);
          setLocalNotice("Re-select this local file to play it again");
          if (switchToNowPlaying) {
            setMobileView("now-playing");
            setDesktopStageView("now-playing");
          }
          return;
        }
        setLocalAudioUrl(cached.objectUrl);
      }

      // Single source of truth: silence/clear <audio> immediately when switching to YouTube
      if (item?.kind === "youtube") {
        const audioEl = directAudioRef.current;
        if (audioEl) {
          try {
            audioEl.pause();
            audioEl.removeAttribute("src");
            audioEl.load();
          } catch {
            // Ignore
          }
        }
        void stopLocalAudioBroadcast();
      } else if (!item) {
        const audioEl = directAudioRef.current;
        if (audioEl) {
          try {
            audioEl.pause();
            audioEl.removeAttribute("src");
            audioEl.load();
          } catch {
            // Ignore
          }
        }
        void stopLocalAudioBroadcast();
      }

      setCurrentTrack(item);
      currentTrackRef.current = item;
      setCurrentTime(startAt);
      currentTimeRef.current = startAt;
      setDuration(0);
      durationRef.current = 0;

      // Drive playing strictly from actual playback readiness (wantPlayRef remembers autoplay intent for YT)
      wantPlayRef.current = Boolean(item);
      if (!item) {
        setPlaying(false);
        playingRef.current = false;
      } else if (item.kind === "youtube") {
        // YT onStateChange(PLAYING) confirms real playback; start false until playing begins
        setPlaying(false);
        playingRef.current = false;
      } else {
        setPlaying(false);
        playingRef.current = false;
      }

      if (item) {
        recordRecentTrack(item);
        if (switchToNowPlaying) {
          setMobileView("now-playing");
          setDesktopStageView("now-playing");
        }
      }
      if (broadcast) {
        sendMusicState({
          currentTrack: item,
          playing: Boolean(item),
          currentTime: startAt,
          duration: 0,
        });
      }
    },
    [recordRecentTrack, sendMusicState, stopLocalAudioBroadcast]
  );

  const handleTrackEnded = useCallback(() => {
    if (!canControl) return;
    const next = pickNextTrack("next", true);
    if (next) {
      playTrackItem(next, 0, true);
    } else {
      setPlaying(false);
      playingRef.current = false;
      sendMusicState({ playing: false, currentTime: 0 });
    }
  }, [canControl, pickNextTrack, playTrackItem, sendMusicState]);

  useEffect(() => {
    handleTrackEndedRef.current = handleTrackEnded;
  }, [handleTrackEnded]);

  const handlePlayPause = useCallback(() => {
    const cur = currentTrackRef.current;
    if (!canControl || !cur) return;
    if (cur.kind === "local") {
      const cached = localFilesMapRef.current.get(getTrackStableKey(cur));
      if (!cached) {
        setPlaying(false);
        playingRef.current = false;
        setLocalNotice("Re-select this local file to play it again");
        return;
      }
    }
    const nextPlaying = !playingRef.current;
    wantPlayRef.current = nextPlaying;
    setAutoplayBlocked(false);
    if (cur.kind === "youtube" && ytPlayerRef.current) {
      try {
        if (nextPlaying) ytPlayerRef.current.playVideo();
        else ytPlayerRef.current.pauseVideo();
      } catch {
        // Ignore
      }
      setPlaying(nextPlaying);
      playingRef.current = nextPlaying;
    } else if (directAudioRef.current) {
      if (nextPlaying) safePlay(directAudioRef.current);
      else directAudioRef.current.pause();
    }
    sendMusicControl({
      action: nextPlaying ? "play" : "pause",
      currentTime: currentTimeRef.current,
    });
  }, [canControl, sendMusicControl]);

  const handleSeek = useCallback(
    (seconds: number) => {
      if (!canControl || !currentTrackRef.current) return;
      const clamped = Math.max(0, seconds);
      setCurrentTime(clamped);
      currentTimeRef.current = clamped;
      if (currentTrackRef.current.kind === "youtube" && ytPlayerRef.current) {
        try {
          ytPlayerRef.current.seekTo(clamped, true);
        } catch {
          // Ignore
        }
      } else if (directAudioRef.current) {
        try {
          directAudioRef.current.currentTime = clamped;
        } catch {
          // Ignore
        }
      }
      sendMusicControl({ action: "seek", currentTime: clamped });
    },
    [canControl, sendMusicControl]
  );

  const handleSkip = useCallback(
    (dir: "prev" | "next") => {
      if (!canControl) return;
      const next = pickNextTrack(dir, false);
      if (next) playTrackItem(next, 0, true);
    },
    [canControl, pickNextTrack, playTrackItem]
  );

  const handleCycleRepeat = useCallback(() => {
    if (!canControl) return;
    const next: RepeatMode =
      repeatModeRef.current === "off"
        ? "all"
        : repeatModeRef.current === "all"
        ? "one"
        : "off";
    setRepeatMode(next);
    repeatModeRef.current = next;
    sendMusicControl({ action: "repeat", repeatMode: next });
  }, [canControl, sendMusicControl]);

  const handleToggleShuffle = useCallback(() => {
    if (!canControl) return;
    const next = !shuffleRef.current;
    setShuffle(next);
    shuffleRef.current = next;
    sendMusicControl({ action: "shuffle", shuffle: next });
  }, [canControl, sendMusicControl]);

  const handleToggleGuestControl = useCallback(() => {
    if (!isVerifiedHost) return;
    const next = !allowGuestsRef.current;
    setAllowGuestsControl(next);
    allowGuestsRef.current = next;
    sendMusicControl({ action: "guest-lock", allowGuestsControl: next });
  }, [isVerifiedHost, sendMusicControl]);

  // Dedicated Supabase Realtime Broadcast namespace for Listen Together
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const channel = supabase.channel(`music-${roomId}`, {
      config: { broadcast: { self: false } },
    });

    const isAuthorizedSender = (senderIdentity?: string) => {
      if (allowGuestsRef.current) return true;
      return Boolean(
        hostIdentityRef.current && senderIdentity === hostIdentityRef.current
      );
    };

    channel
      .on("broadcast", { event: "music-request-state" }, () => {
        if (!isVerifiedHost) return;
        sendMusicState();
        sendQueueSnapshot(queueRef.current);
      })
      .on("broadcast", { event: "music-state" }, ({ payload }) => {
        const data = payload as Partial<MusicStatePayload> | undefined;
        if (!data || data.senderIdentity === localIdentityRef.current) return;
        if (
          typeof data.sentAt === "number" &&
          data.sentAt <= lastAppliedRemoteAtRef.current
        ) {
          return;
        }
        if (typeof data.sentAt === "number") {
          lastAppliedRemoteAtRef.current = data.sentAt;
        }
        if (typeof data.allowGuestsControl === "boolean") {
          setAllowGuestsControl(data.allowGuestsControl);
          allowGuestsRef.current = data.allowGuestsControl;
        }
        if (!isAuthorizedSender(data.senderIdentity)) return;

        isRemoteActionRef.current = true;
        if (data.repeatMode) {
          setRepeatMode(data.repeatMode);
          repeatModeRef.current = data.repeatMode;
        }
        if (typeof data.shuffle === "boolean") {
          setShuffle(data.shuffle);
          shuffleRef.current = data.shuffle;
        }
        const trackChanged =
          data.currentTrack !== undefined &&
          (data.currentTrack
            ? getTrackStableKey(data.currentTrack)
            : null) !==
            (currentTrackRef.current
              ? getTrackStableKey(currentTrackRef.current)
              : null);
        if (data.currentTrack !== undefined) {
          if (data.currentTrack?.kind === "youtube") {
            const audioEl = directAudioRef.current;
            if (audioEl) {
              try {
                audioEl.pause();
                audioEl.removeAttribute("src");
                audioEl.load();
              } catch {}
            }
          }
          setCurrentTrack(data.currentTrack);
          currentTrackRef.current = data.currentTrack;
          if (trackChanged) {
            setDuration(0);
            durationRef.current = 0;
            setCurrentTime(0);
            currentTimeRef.current = 0;
          }
          if (data.currentTrack) recordRecentTrack(data.currentTrack);
        }
        // Never overwrite valid local YT/audio duration with stale broadcast duration
        if (
          typeof data.duration === "number" &&
          data.duration > 0 &&
          durationRef.current === 0 &&
          data.currentTrack?.kind !== "youtube"
        ) {
          setDuration(data.duration);
          durationRef.current = data.duration;
        }
        if (typeof data.playing === "boolean") {
          wantPlayRef.current = data.playing;
          if (data.currentTrack?.kind === "local" && !data.playing) {
            setPlaying(false);
            playingRef.current = false;
          } else if (data.currentTrack?.kind !== "local") {
            setPlaying(data.playing);
            playingRef.current = data.playing;
          }
        }
        if (typeof data.currentTime === "number") {
          const latency =
            data.playing && data.sentAt
              ? Math.max(0, (Date.now() - data.sentAt) / 1000)
              : 0;
          applySeekInternal(data.currentTime + latency, trackChanged);
        }
        window.setTimeout(() => {
          isRemoteActionRef.current = false;
        }, 350);
      })
      .on("broadcast", { event: "music-control" }, ({ payload }) => {
        const data = payload as Partial<MusicControlPayload> | undefined;
        if (!data?.action || data.senderIdentity === localIdentityRef.current)
          return;
        if (
          data.action === "guest-lock" &&
          typeof data.allowGuestsControl === "boolean"
        ) {
          if (
            hostIdentityRef.current &&
            data.senderIdentity === hostIdentityRef.current
          ) {
            setAllowGuestsControl(data.allowGuestsControl);
            allowGuestsRef.current = data.allowGuestsControl;
          }
          return;
        }
        if (!isAuthorizedSender(data.senderIdentity)) return;

        isRemoteActionRef.current = true;
        const latency = data.sentAt
          ? Math.max(0, (Date.now() - data.sentAt) / 1000)
          : 0;
        switch (data.action) {
          case "play":
            setPlaying(true);
            playingRef.current = true;
            if (typeof data.currentTime === "number") {
              applySeekInternal(data.currentTime + latency);
            }
            if (currentTrackRef.current?.kind === "youtube") {
              try {
                ytPlayerRef.current?.playVideo();
              } catch {}
            } else if (directAudioRef.current) {
              safePlay(directAudioRef.current);
            }
            break;
          case "pause":
            setPlaying(false);
            playingRef.current = false;
            if (typeof data.currentTime === "number") {
              applySeekInternal(data.currentTime);
            }
            if (currentTrackRef.current?.kind === "youtube") {
              try {
                ytPlayerRef.current?.pauseVideo();
              } catch {}
            } else if (directAudioRef.current) {
              directAudioRef.current.pause();
            }
            break;
          case "seek":
            if (typeof data.currentTime === "number") {
              applySeekInternal(data.currentTime);
            }
            break;
          case "repeat":
            if (data.repeatMode) {
              setRepeatMode(data.repeatMode);
              repeatModeRef.current = data.repeatMode;
            }
            break;
          case "shuffle":
            if (typeof data.shuffle === "boolean") {
              setShuffle(data.shuffle);
              shuffleRef.current = data.shuffle;
            }
            break;
        }
        window.setTimeout(() => {
          isRemoteActionRef.current = false;
        }, 350);
      })
      .on("broadcast", { event: "music-queue" }, ({ payload }) => {
        const data = payload as Partial<MusicQueuePayload> | undefined;
        if (!data || data.senderIdentity === localIdentityRef.current) return;
        if (!isAuthorizedSender(data.senderIdentity)) return;
        if (Array.isArray(data.queue)) {
          const deduped = deduplicateQueue(data.queue);
          setQueue(deduped);
          queueRef.current = deduped;
        }
        if (data.currentTrack !== undefined) {
          setCurrentTrack(data.currentTrack);
          currentTrackRef.current = data.currentTrack;
          if (data.currentTrack) recordRecentTrack(data.currentTrack);
        }
        if (typeof data.playing === "boolean") {
          wantPlayRef.current = data.playing;
        }
        if (typeof data.currentTime === "number") {
          applySeekInternal(data.currentTime);
        }
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && !isVerifiedHost) {
          void channel
            .send({
              type: "broadcast",
              event: "music-request-state",
              payload: { senderIdentity: localIdentityRef.current },
            })
            .catch(() => {});
        }
      });

    channelRef.current = channel;
    return () => {
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [
    roomId,
    isVerifiedHost,
    recordRecentTrack,
    sendMusicState,
    sendQueueSnapshot,
    applySeekInternal,
  ]);

  // Persistent YouTube IFrame API: instantiate ONLY when activeYoutubeId changes (NEVER on view switches!)
  useEffect(() => {
    if (!activeYoutubeId || !ytContainerRef.current) {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    void loadYouTubeIframeAPI()
      .then((YT) => {
        if (cancelled || !ytContainerRef.current) return;
        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {
            // Ignore
          }
          ytPlayerRef.current = null;
        }
        const mount = document.createElement("div");
        mount.className = "h-full w-full";
        ytContainerRef.current.innerHTML = "";
        ytContainerRef.current.appendChild(mount);

        ytPlayerRef.current = new YT.Player(mount, {
          videoId: activeYoutubeId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: wantPlayRef.current ? 1 : 0,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
          },
          events: {
            onReady: (ev) => {
              const eff = musicMutedRef.current ? 0 : musicVolumeRef.current;
              ev.target.setVolume(Math.round(eff * 100));
              if (musicMutedRef.current) ev.target.mute();
              else ev.target.unMute();
              const d = ev.target.getDuration?.() ?? 0;
              if (Number.isFinite(d) && d > 0) {
                setDuration(d);
                durationRef.current = d;
              }
              if (currentTimeRef.current > 0) {
                ev.target.seekTo(currentTimeRef.current, true);
              }
              if (wantPlayRef.current) {
                ev.target.playVideo();
                window.setTimeout(() => {
                  try {
                    const st = ev.target.getPlayerState?.();
                    if (
                      wantPlayRef.current &&
                      st !== YT.PlayerState.PLAYING &&
                      st !== YT.PlayerState.BUFFERING
                    ) {
                      setAutoplayBlocked(true);
                    }
                  } catch {
                    // Ignore
                  }
                }, 1400);
              }
            },
            onStateChange: (ev) => {
              if (ev.data === YT.PlayerState.ENDED) {
                handleTrackEndedRef.current();
                return;
              }
              if (ev.data === YT.PlayerState.PLAYING) {
                setAutoplayBlocked(false);
                setPlaying(true);
                playingRef.current = true;
                const d = ev.target.getDuration?.() ?? 0;
                if (Number.isFinite(d) && d > 0) {
                  setDuration(d);
                  durationRef.current = d;
                }
              } else if (ev.data === YT.PlayerState.PAUSED) {
                setPlaying(false);
                playingRef.current = false;
              } else if (ev.data === YT.PlayerState.BUFFERING) {
                setPlaying(false);
                playingRef.current = false;
              }
            },
            onError: () => {
              setLocalError(
                "This YouTube track cannot be embedded or failed to load."
              );
            },
          },
        });
      })
      .catch(() => {
        if (!cancelled) setLocalError("Could not load YouTube player.");
      });

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
    };
  }, [activeYoutubeId]);

  // Progress poll for YouTube scrubber (single source of truth when activeYoutubeId is set)
  useEffect(() => {
    if (!activeYoutubeId) return;
    const id = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p || currentTrackRef.current?.kind !== "youtube") return;
      try {
        const t = p.getCurrentTime?.() ?? 0;
        const d = p.getDuration?.() ?? 0;
        if (Number.isFinite(t) && t >= 0) {
          setCurrentTime(t);
          currentTimeRef.current = t;
        }
        if (Number.isFinite(d) && d > 0) {
          setDuration(d);
          durationRef.current = d;
        }
      } catch {
        // Ignore
      }
    }, 450);
    return () => window.clearInterval(id);
  }, [activeYoutubeId]);

  // Sync Media Session API for direct audio URLs & Local Audio
  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator) ||
      !currentTrack ||
      currentTrack.kind === "youtube"
    ) {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: `Added by ${currentTrack.addedBy}`,
        album: "Huss Listen Together",
      });
      navigator.mediaSession.setActionHandler("play", handlePlayPause);
      navigator.mediaSession.setActionHandler("pause", handlePlayPause);
      navigator.mediaSession.setActionHandler("previoustrack", () =>
        handleSkip("prev")
      );
      navigator.mediaSession.setActionHandler("nexttrack", () =>
        handleSkip("next")
      );
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") handleSeek(details.seekTime);
      });
    } catch {
      // Ignore unsupported Media Session handlers
    }
  }, [currentTrack, handlePlayPause, handleSkip, handleSeek]);

  const handlePasteClipboard = async () => {
    setPasteHint(null);
    setLocalError(null);
    try {
      if (!navigator.clipboard?.readText) {
        urlInputRef.current?.focus();
        setPasteHint("Long-press to paste");
        return;
      }
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        urlInputRef.current?.focus();
        setPasteHint("Clipboard is empty");
        return;
      }
      setUrlInput(text);
    } catch {
      urlInputRef.current?.focus();
      setPasteHint("Long-press to paste");
    }
  };

  const handleAddLink = async (mode: "play" | "queue" = "play") => {
    if (!canControl) return;
    setLocalError(null);
    setPasteHint(null);

    const safeUrl = validateRemoteMediaUrl(urlInput.trim());
    if (!safeUrl) {
      setLocalError("Enter a valid http:// or https:// audio or YouTube link.");
      return;
    }

    const ytId = extractYouTubeId(safeUrl);
    let title = ytId
      ? `YouTube (${ytId})`
      : safeUrl.split("/").pop()?.split("?")[0] || "Audio Stream";
    let thumbnailUrl: string | undefined;

    if (ytId) {
      thumbnailUrl = getYouTubeThumbnailUrl(ytId);
      setIsLoadingMeta(true);
      try {
        const res = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(safeUrl)}&format=json`
        );
        if (res.ok) {
          const data = (await res.json()) as { title?: string };
          if (data?.title) title = data.title;
        }
      } catch {
        // Fallback gracefully when oEmbed is blocked
      } finally {
        setIsLoadingMeta(false);
      }
    }

    const item: MusicQueueItem = {
      id:
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`,
      kind: ytId ? "youtube" : "direct",
      title,
      url: safeUrl,
      ...(ytId ? { youtubeId: ytId } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      addedBy: username || "Guest",
      addedByIdentity: localIdentity,
    };

    const nextQueue = deduplicateQueue([...queueRef.current, item]);
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    setUrlInput("");

    if (mode === "play" || !currentTrackRef.current) {
      playTrackItem(item, 0, true, true);
      sendQueueSnapshot(nextQueue, item, true, 0);
    } else {
      sendQueueSnapshot(nextQueue);
    }
  };

  const handlePlaySavedTrack = useCallback(
    (item: MusicQueueItem, playNow = true) => {
      if (!canControl) return;
      if (item.kind === "local") {
        const cached = localFilesMapRef.current.get(getTrackStableKey(item));
        if (!cached) {
          setLocalNotice("Re-select this local file to play it again");
          setCurrentTrack(item);
          currentTrackRef.current = item;
          setCurrentTime(0);
          currentTimeRef.current = 0;
          setDuration(0);
          durationRef.current = 0;
          setPlaying(false);
          playingRef.current = false;
          wantPlayRef.current = false;
          setLocalAudioUrl(null);
          if (playNow) {
            setMobileView("now-playing");
            setDesktopStageView("now-playing");
          }
          return;
        }
        if (playNow || !currentTrack) {
          playTrackItem(item, 0, true, true);
          const audioEl = directAudioRef.current;
          if (audioEl) {
            audioEl.src = cached.objectUrl;
            audioEl.volume = musicMutedRef.current ? 0 : musicVolumeRef.current;
            audioEl.muted = musicMutedRef.current;
            void audioEl
              .play()
              .then(() => {
                void captureAndPublishLocalAudio(audioEl);
              })
              .catch(() => {
                setPlaying(false);
                playingRef.current = false;
              });
          }
        }
        return;
      }

      const key = getTrackStableKey(item);
      const existing = queue.find((q) => getTrackStableKey(q) === key);
      const targetItem: MusicQueueItem = existing ?? {
        ...item,
        id: generateTrackId(),
        addedBy: username || "Guest",
        addedByIdentity: localIdentity,
      };
      const nextQueue = deduplicateQueue(
        existing ? queue : [...queue, targetItem]
      );
      setQueue(nextQueue);
      queueRef.current = nextQueue;

      if (playNow || !currentTrack) {
        playTrackItem(targetItem, 0, true, true);
        sendQueueSnapshot(nextQueue, targetItem, true, 0);
      } else {
        sendQueueSnapshot(nextQueue);
      }
    },
    [
      canControl,
      username,
      localIdentity,
      queue,
      currentTrack,
      playTrackItem,
      sendQueueSnapshot,
      captureAndPublishLocalAudio,
    ]
  );

  const handleLocalAudioFile = async (file: File) => {
    if (!canControl) return;
    setLocalError(null);
    setLocalNotice(null);
    await stopLocalAudioBroadcast();

    const item: MusicQueueItem = {
      id: generateTrackId(),
      kind: "local",
      title: cleanAudioFileTitle(file.name) || file.name,
      url: "local-audio",
      addedBy: username || "Guest",
      addedByIdentity: localIdentity,
    };

    const key = getTrackStableKey(item);
    const prevCached = localFilesMapRef.current.get(key);
    if (prevCached) {
      try {
        URL.revokeObjectURL(prevCached.objectUrl);
      } catch {
        // Ignore
      }
    }
    const url = URL.createObjectURL(file);
    localFilesMapRef.current.set(key, { file, objectUrl: url });
    setLocalAudioUrl(url);

    const nextQueue = deduplicateQueue([...queueRef.current, item]);
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    playTrackItem(item, 0, true, true);
    sendQueueSnapshot(nextQueue, item, true, 0);

    // Always play local audio element immediately inside user gesture before attempting WebRTC capture
    const audioEl = directAudioRef.current;
    if (!audioEl) return;
    audioEl.src = url;
    audioEl.volume = musicMutedRef.current ? 0 : musicVolumeRef.current;
    audioEl.muted = musicMutedRef.current;
    try {
      audioEl.load();
      await audioEl.play();
    } catch {
      setPlaying(false);
      playingRef.current = false;
    }
    void captureAndPublishLocalAudio(audioEl);
  };

  const handleRemoveQueueItem = useCallback(
    (id: string) => {
      if (!canControl) return;
      const target = queue.find((item) => item.id === id);
      const nextQueue = queue.filter((item) => item.id !== id);
      setQueue(nextQueue);
      queueRef.current = nextQueue;
      if (target && target.kind === "local") {
        const key = getTrackStableKey(target);
        const stillCurrent =
          currentTrack !== null && getTrackStableKey(currentTrack) === key;
        if (!stillCurrent) {
          const cached = localFilesMapRef.current.get(key);
          if (cached) {
            try {
              URL.revokeObjectURL(cached.objectUrl);
            } catch {
              // Ignore
            }
            localFilesMapRef.current.delete(key);
          }
        }
      }
      sendQueueSnapshot(nextQueue);
    },
    [canControl, queue, currentTrack, sendQueueSnapshot]
  );

  const handleClearQueue = useCallback(() => {
    if (!canControl) return;
    // Clear empties Up Next only — leaves currentTrack & playback untouched
    const kept = currentTrack
      ? queue.filter((item) => item.id === currentTrack.id)
      : [];
    setQueue(kept);
    sendQueueSnapshot(kept);
  }, [canControl, queue, currentTrack, sendQueueSnapshot]);

  const safeDirectSrc =
    currentTrack?.kind === "direct"
      ? validateRemoteMediaUrl(currentTrack.url) ?? undefined
      : currentTrack?.kind === "local"
      ? localAudioUrl ?? undefined
      : undefined;

  // Derived real data lists
  const quickPicks = useMemo(() => {
    const seen = new Set<string>();
    const combined: MusicQueueItem[] = [];
    for (const item of [...recentTracks, ...upcomingQueue]) {
      const k = getTrackStableKey(item);
      if (seen.has(k)) continue;
      if (homeFilter !== "all" && item.kind !== homeFilter) continue;
      seen.add(k);
      combined.push(item);
      if (combined.length >= 16) break;
    }
    return combined;
  }, [recentTracks, upcomingQueue, homeFilter]);

  const historyMatches = useMemo(() => {
    const seen = new Set<string>();
    const pool: MusicQueueItem[] = [];
    for (const item of [...queue, ...likedTracks, ...recentTracks]) {
      const k = getTrackStableKey(item);
      if (seen.has(k)) continue;
      seen.add(k);
      pool.push(item);
    }
    const q = urlInput.trim().toLowerCase();
    const isUrlQuery = /^https?:\/\//i.test(q);
    return pool.filter((item) => {
      if (addSubTab === "direct" && item.kind !== "direct") return false;
      if (addSubTab === "local" && item.kind !== "local") return false;
      if (!q || isUrlQuery) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.addedBy.toLowerCase().includes(q)
      );
    });
  }, [queue, likedTracks, recentTracks, urlInput, addSubTab]);

  const localSavedTracks = useMemo(
    () =>
      [...queue, ...recentTracks, ...likedTracks].filter(
        (item, idx, arr) =>
          item.kind === "local" &&
          arr.findIndex((x) => getTrackStableKey(x) === getTrackStableKey(item)) ===
            idx
      ),
    [queue, recentTracks, likedTracks]
  );

  const trackMetaSubtitle = useMemo(() => {
    if (!currentTrack) return "";
    const parsed = cleanTrackTitleForLyrics(currentTrack.title);
    if (parsed.artist) return `${parsed.artist} · Added by ${currentTrack.addedBy}`;
    return `Added by ${currentTrack.addedBy}`;
  }, [currentTrack]);

  // Shared UI building blocks
  const hairlineIconBtn =
    "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] text-zinc-200 transition hover:bg-white/[0.1] active:scale-95 disabled:opacity-35";

  const renderTransportRow = (large = true) => (
    <div className="flex w-full items-center justify-center gap-4 sm:gap-6">
      <button
        type="button"
        disabled={!canControl}
        onClick={handleCycleRepeat}
        aria-label="Cycle repeat mode"
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-35 ${
          repeatMode !== "off"
            ? "bg-rose-500/15 text-rose-300"
            : "text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100"
        }`}
      >
        {repeatMode === "one" ? (
          <Repeat1 className="h-4 w-4" />
        ) : (
          <Repeat className="h-4 w-4" />
        )}
      </button>

      <button
        type="button"
        disabled={!canControl}
        onClick={() => handleSkip("prev")}
        aria-label="Previous track"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/[0.08] active:scale-95 disabled:opacity-35"
      >
        <SkipBack className="h-5 w-5 fill-current" />
      </button>

      <ScallopedPlayButton
        playing={playing}
        disabled={!canControl || !currentTrack}
        onClick={handlePlayPause}
        className={large ? "h-16 w-16 sm:h-[70px] sm:w-[70px]" : "h-14 w-14"}
      />

      <button
        type="button"
        disabled={!canControl}
        onClick={() => handleSkip("next")}
        aria-label="Next track"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/[0.08] active:scale-95 disabled:opacity-35"
      >
        <SkipForward className="h-5 w-5 fill-current" />
      </button>

      <button
        type="button"
        disabled={!canControl}
        onClick={handleToggleShuffle}
        aria-label="Toggle shuffle"
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-35 ${
          shuffle
            ? "bg-rose-500/15 text-rose-300"
            : "text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100"
        }`}
      >
        <Shuffle className="h-4 w-4" />
      </button>
    </div>
  );

  const renderVolumePopoverButton = (align: "left" | "right" = "left") => (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setShowMoreMenu(false);
          setShowVolumePopover((v) => !v);
        }}
        aria-label="Music volume"
        className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
      >
        {musicMuted || musicVolume === 0 ? (
          <VolumeX className="h-4 w-4" />
        ) : (
          <Volume2 className="h-4 w-4" />
        )}
      </button>
      {showVolumePopover && (
        <div
          className={`absolute bottom-11 z-40 flex items-center gap-2 rounded-full border border-white/15 bg-[#14141d]/95 px-3 py-2 shadow-2xl backdrop-blur-xl ${
            align === "left" ? "left-0" : "right-0"
          }`}
        >
          <button
            type="button"
            onClick={() => setMusicMuted((m) => !m)}
            aria-label={musicMuted ? "Unmute music" : "Mute music"}
            className="text-zinc-300 hover:text-white"
          >
            {musicMuted || musicVolume === 0 ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={musicMuted ? 0 : musicVolume}
            onChange={(e) => {
              setMusicMuted(false);
              setMusicVolume(Number(e.target.value));
            }}
            aria-label="Music volume slider"
            className="h-1 w-24 cursor-pointer accent-rose-400"
          />
        </div>
      )}
    </div>
  );

  const renderMoreMenuButton = () => (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setShowVolumePopover(false);
          setShowMoreMenu((v) => !v);
        }}
        aria-label="More options"
        className={hairlineIconBtn}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {showMoreMenu && (
        <div className="absolute right-0 top-11 z-50 w-52 overflow-hidden rounded-2xl border border-white/12 bg-[#14141c]/95 p-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-2xl">
          {isVerifiedHost && (
            <button
              type="button"
              onClick={() => {
                handleToggleGuestControl();
                setShowMoreMenu(false);
              }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
            >
              <span className="flex items-center gap-2">
                {allowGuestsControl ? (
                  <Users className="h-3.5 w-3.5 text-zinc-400" />
                ) : (
                  <Shield className="h-3.5 w-3.5 text-rose-400" />
                )}
                <span>Guests control</span>
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                  allowGuestsControl
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-rose-500/20 text-rose-300"
                }`}
              >
                {allowGuestsControl ? "ON" : "OFF"}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onCopyCode();
              setShowMoreMenu(false);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
          >
            {copiedCode ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-zinc-400" />
            )}
            <span>{copiedCode ? "Code Copied" : "Copy Room Code"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onCopyLink();
              setShowMoreMenu(false);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
          >
            {copiedLink ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Link2 className="h-3.5 w-3.5 text-zinc-400" />
            )}
            <span>{copiedLink ? "Link Copied" : "Copy Invite Link"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowMoreMenu(false);
              setShowAudioQualityModal(true);
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
          >
            <Sliders className="h-3.5 w-3.5 text-zinc-400" />
            <span>Audio Quality</span>
          </button>
          {currentTrack && (
            <button
              type="button"
              onClick={() => openStageView("lyrics")}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
            >
              <Quote className="h-3.5 w-3.5 text-zinc-400" />
              <span>Lyrics</span>
            </button>
          )}
          {activeYoutubeId && (
            <button
              type="button"
              onClick={() => {
                setShowMoreMenu(false);
                setShowVideoSheet(true);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.08]"
            >
              <Video className="h-3.5 w-3.5 text-rose-400" />
              <span>YouTube Source</span>
            </button>
          )}
          {onOpenMobileChat && (
            <button
              type="button"
              onClick={() => {
                setShowMoreMenu(false);
                onOpenMobileChat();
              }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-white/[0.08] lg:hidden"
            >
              <span className="flex items-center gap-2">
                <MessageSquare className="h-3.5 w-3.5 text-rose-400" />
                <span>Open Chat</span>
              </span>
              {mobileChatUnreadCount > 0 && (
                <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[9px] font-bold text-white">
                  {mobileChatUnreadCount > 99 ? "99+" : mobileChatUnreadCount}
                </span>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );

  // Subtle inline notice when browser blocks YouTube autoplay or local file notice
  const renderAutoplayNotice = () =>
    autoplayBlocked && activeYoutubeId ? (
      <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-100">
        <span>Tap to allow audio playback</span>
        <button
          type="button"
          onClick={() => {
            setAutoplayBlocked(false);
            try {
              ytPlayerRef.current?.playVideo();
            } catch {}
            setShowVideoSheet(true);
          }}
          className="rounded-full bg-rose-500 px-2.5 py-0.5 text-[10px] font-semibold text-white"
        >
          Open Source
        </button>
      </div>
    ) : localNotice ? (
      <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[11px] text-zinc-200">
        <span className="truncate">{localNotice}</span>
        {currentTrack?.kind === "local" &&
          localNotice.toLowerCase().includes("re-select") && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="shrink-0 rounded-full bg-rose-500 px-2.5 py-0.5 text-[10px] font-semibold text-white"
            >
              Pick File
            </button>
          )}
      </div>
    ) : null;

  // VIEW 1: Now Playing
  const renderNowPlayingView = () => {
    if (!currentTrack) {
      return (
        <div className="huss-empty-enter flex h-full w-full flex-col items-center justify-center px-6 text-center">
          <div className="mb-4 flex h-24 w-24 items-center justify-center rounded-3xl border border-white/[0.08] bg-white/[0.03] shadow-2xl">
            <Headphones className="h-10 w-10 text-rose-300/80" />
          </div>
          <h3 className="font-heading text-lg font-semibold tracking-tight text-zinc-100">
            Nothing playing yet
          </h3>
          <p className="mt-1 max-w-xs text-xs text-zinc-400">
            Paste a YouTube link, direct audio URL, or stream a local stereo file together.
          </p>
          <button
            type="button"
            onClick={() => {
              openBrowseView("add");
              setDesktopRightTab("add");
            }}
            className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-rose-500 px-5 py-2.5 text-xs font-semibold text-white shadow-lg transition hover:bg-rose-400 active:scale-95"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add a Track</span>
          </button>
        </div>
      );
    }

    return (
      <div className="flex h-full min-h-0 w-full flex-col justify-between px-5 pb-3 pt-3 lg:px-8 lg:pb-4 lg:pt-4">
        {/* Top bar */}
        <div className="flex shrink-0 items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleBackFromImmersive}
            aria-label="Back"
            className={`${hairlineIconBtn} lg:invisible`}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-300/85">
            Now Playing
          </span>
          {renderMoreMenuButton()}
        </div>

        {renderAutoplayNotice()}

        {/* Hero Rounded-Square Album Art (tap -> Fullscreen Art) */}
        <div className="flex min-h-0 flex-1 items-center justify-center py-2">
          <button
            type="button"
            onClick={() => openStageView("fullscreen-art")}
            aria-label="Open fullscreen artwork"
            className="group relative aspect-square h-full max-h-[290px] w-auto max-w-[290px] rounded-2xl shadow-[0_24px_60px_rgba(0,0,0,0.65)] ring-1 ring-white/10 transition-transform duration-200 hover:scale-[1.015] active:scale-[0.985] sm:max-h-[330px] sm:max-w-[330px] lg:max-h-[340px] lg:max-w-[340px]"
          >
            <SquareArtwork
              src={currentTrack.thumbnailUrl}
              alt={currentTrack.title}
              roundedClass="rounded-2xl"
              className="h-full w-full"
              iconClassName="h-14 w-14"
            />
          </button>
        </div>

        {/* Title + Meta + Actions */}
        <div className="mx-auto w-full max-w-md shrink-0 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 font-heading text-lg font-bold leading-snug tracking-tight text-white lg:text-xl">
                {currentTrack.title}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400">
                {playing && <EqBars />}
                <span className="truncate">{trackMetaSubtitle}</span>
              </div>
            </div>
            <div className="flex shrink-0 flex-nowrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => toggleLikeTrack(currentTrack)}
                aria-label={isCurrentLiked ? "Unlike track" : "Like track"}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition active:scale-95 ${
                  isCurrentLiked
                    ? "border-rose-400/50 bg-rose-500/20 text-rose-400"
                    : "border-white/12 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.1]"
                }`}
              >
                <Heart
                  className={`h-4 w-4 ${isCurrentLiked ? "fill-current" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLibraryTab("queue");
                  openBrowseView("library");
                  setDesktopRightTab("queue");
                }}
                aria-label="Queue"
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] text-zinc-200 transition hover:bg-white/[0.1]"
              >
                <ListMusic className="h-4 w-4" />
                {upcomingCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">
                    {upcomingCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <HorizontalScrubber
            currentTime={currentTime}
            duration={duration}
            canSeek={canControl}
            onSeek={handleSeek}
          />

          <div className="pt-0.5">{renderTransportRow(true)}</div>

          {/* Slim Bottom Utility Row */}
          <div className="flex items-center justify-between pt-0.5">
            {renderVolumePopoverButton("left")}

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => openStageView("lyrics")}
                aria-label="Open live lyrics"
                className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <Quote className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => openStageView("fullscreen-art")}
                aria-label="Fullscreen artwork"
                className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLibraryTab("queue");
                  openBrowseView("library");
                  setDesktopRightTab("queue");
                }}
                aria-label="Open queue"
                className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <ListMusic className="h-4 w-4" />
              </button>
              {onOpenMobileChat && (
                <button
                  type="button"
                  onClick={onOpenMobileChat}
                  aria-label="Open chat"
                  className="relative flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/[0.08] hover:text-white lg:hidden"
                >
                  <MessageSquare className="h-4 w-4 text-rose-400" />
                  {mobileChatUnreadCount > 0 && (
                    <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-[#0b0b10]" />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  // VIEW 2: Fullscreen Art (Apple Music Style)
  const renderFullscreenArtView = () => {
    if (!currentTrack) return renderNowPlayingView();
    return (
      <div className="relative flex h-full min-h-0 w-full flex-col justify-between overflow-hidden bg-[#0b0b10]">
        {/* Edge-to-edge Artwork */}
        <div className="pointer-events-none absolute inset-0">
          {currentTrack.thumbnailUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={currentTrack.thumbnailUrl}
              alt=""
              className="h-full w-full object-cover object-center"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-b from-[#1a1826] to-[#0b0b10]">
              <Headphones className="h-24 w-24 text-rose-300/35" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-transparent via-40% to-[#0b0b10]/95" />
          <div className="absolute inset-x-0 bottom-0 h-[58%] bg-gradient-to-t from-[#0b0b10] via-[#0b0b10]/85 to-transparent" />
        </div>

        {/* Top bar */}
        <div className="relative z-10 flex items-center justify-between px-4 pt-3">
          <button
            type="button"
            onClick={() => openStageView("now-playing")}
            aria-label="Exit fullscreen art"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-black/40 text-white backdrop-blur-xl transition hover:bg-black/60"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          {renderMoreMenuButton()}
        </div>

        {/* Bottom-pinned overlay */}
        <div className="relative z-10 mx-auto w-full max-w-md space-y-3 px-5 pb-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 font-heading text-xl font-bold leading-tight text-white drop-shadow">
                {currentTrack.title}
              </h2>
              <div className="mt-1 flex items-center gap-2 text-xs text-zinc-200/80">
                {playing && <EqBars />}
                <span className="truncate">{trackMetaSubtitle}</span>
              </div>
            </div>
            <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => toggleLikeTrack(currentTrack)}
                aria-label={isCurrentLiked ? "Unlike" : "Like"}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border backdrop-blur-md transition ${
                  isCurrentLiked
                    ? "border-rose-400/50 bg-rose-500/25 text-rose-300"
                    : "border-white/20 bg-black/35 text-white"
                }`}
              >
                <Heart
                  className={`h-4 w-4 ${isCurrentLiked ? "fill-current" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setLibraryTab("queue");
                  openBrowseView("library");
                  setDesktopRightTab("queue");
                }}
                aria-label="Queue"
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white backdrop-blur-md"
              >
                <ListMusic className="h-4 w-4" />
                {upcomingCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">
                    {upcomingCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <HorizontalScrubber
            currentTime={currentTime}
            duration={duration}
            canSeek={canControl}
            onSeek={handleSeek}
          />

          {renderTransportRow(true)}

          <div className="mx-auto flex w-fit items-center gap-1 rounded-full border border-white/15 bg-black/45 px-2 py-1 backdrop-blur-xl">
            {renderVolumePopoverButton("left")}
            <button
              type="button"
              onClick={() => openStageView("lyrics")}
              aria-label="Open lyrics"
              className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/10"
            >
              <Quote className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => openStageView("now-playing")}
              aria-label="Exit fullscreen art"
              className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/10"
            >
              <Minimize2 className="h-4 w-4" />
            </button>
            {onOpenMobileChat && (
              <button
                type="button"
                onClick={onOpenMobileChat}
                aria-label="Open chat"
                className="relative flex h-8 w-8 items-center justify-center rounded-full text-rose-300 hover:bg-white/10 lg:hidden"
              >
                <MessageSquare className="h-4 w-4" />
                {mobileChatUnreadCount > 0 && (
                  <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-rose-500" />
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  // VIEW 3: Live Synced Lyrics
  const renderLyricsView = (isDesktopPane = false) => {
    if (!currentTrack) return renderNowPlayingView();
    const sRef = isDesktopPane ? desktopLyricsScrollRef : lyricsScrollRef;
    const cRef = isDesktopPane ? desktopLyricsContentRef : lyricsContentRef;

    return (
      <div className="flex h-full min-h-0 w-full flex-col px-4 pb-3 pt-3 lg:px-7">
        {/* Top bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 pb-2">
          <button
            type="button"
            onClick={() => openStageView("now-playing")}
            aria-label="Back to Now Playing"
            className={hairlineIconBtn}
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="flex min-w-0 flex-col items-center">
            <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-300">
              Lyrics
            </span>
            {lyricsData && (
              <span className="text-[9px] text-zinc-500">
                {lyricsData.synced ? "Synced" : "Plain text"} ·{" "}
                {lyricsData.source === "manual" ? "Manual" : "LRCLIB"}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setLyricsDraft(lyricsData?.raw ?? "");
              setShowLyricsModal(true);
            }}
            className="rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-[10px] font-medium text-zinc-200 hover:bg-white/10"
          >
            {lyricsData ? "Edit" : "Paste"}
          </button>
        </div>

        {/* Elastic Scrolling Lyrics Container */}
        <div
          ref={sRef}
          className="min-h-0 flex-1 overflow-y-auto px-2 py-8"
          style={{ overscrollBehaviorY: "contain" }}
        >
          <div ref={cRef} className="mx-auto max-w-lg space-y-4 text-center">
            {lyricsLoading ? (
              <div className="space-y-4 py-12">
                <div className="huss-skeleton mx-auto h-6 w-3/4 rounded-lg" />
                <div className="huss-skeleton mx-auto h-6 w-2/3 rounded-lg" />
                <div className="huss-skeleton mx-auto h-6 w-1/2 rounded-lg" />
              </div>
            ) : !lyricsData || lyricsData.lines.length === 0 ? (
              <div className="huss-empty-enter flex flex-col items-center justify-center py-12 text-center">
                <Quote className="mb-3 h-9 w-9 text-zinc-600" />
                <p className="text-sm font-medium text-zinc-200">
                  No synced lyrics found
                </p>
                <p className="mt-1 max-w-xs text-xs text-zinc-500">
                  Paste plain lyrics or timestamped .lrc lines to sing along in sync.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLyricsDraft("");
                    setShowLyricsModal(true);
                  }}
                  className="mt-4 rounded-full bg-rose-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-400"
                >
                  Paste Lyrics / .lrc
                </button>
              </div>
            ) : (
              lyricsData.lines.map((line, idx) => {
                const isActive = lyricsData.synced && idx === activeLyricIndex;
                return (
                  <button
                    key={`${idx}-${line.time ?? "p"}`}
                    ref={isActive ? activeLyricRef : undefined}
                    type="button"
                    disabled={!canControl || line.time === null}
                    onClick={() => {
                      if (line.time !== null && canControl) handleSeek(line.time);
                    }}
                    className={`block w-full rounded-xl px-2 py-1 text-left transition-all duration-200 disabled:cursor-default ${
                      isActive
                        ? "scale-[1.01] font-heading text-xl font-bold leading-snug text-white opacity-100 lg:text-2xl"
                        : lyricsData.synced
                        ? "font-heading text-base font-medium leading-snug text-zinc-200 opacity-35 hover:opacity-65 lg:text-lg"
                        : "font-heading text-base font-medium leading-relaxed text-zinc-200 opacity-85"
                    }`}
                  >
                    {line.text}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Pinned compact mini-strip + scrubber + transport */}
        <div className="mx-auto w-full max-w-md shrink-0 space-y-2.5 border-t border-white/[0.08] pt-2.5">
          <div className="flex items-center gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-2 backdrop-blur-xl">
            <SquareArtwork
              src={currentTrack.thumbnailUrl}
              alt={currentTrack.title}
              roundedClass="rounded-lg"
              className="h-10 w-10 shrink-0"
              iconClassName="h-4 w-4"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-white">
                {currentTrack.title}
              </p>
              <p className="truncate text-[10px] text-zinc-400">
                {trackMetaSubtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openStageView("fullscreen-art")}
              aria-label="Fullscreen artwork"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openStageView("now-playing")}
              aria-label="Close lyrics"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <HorizontalScrubber
            currentTime={currentTime}
            duration={duration}
            canSeek={canControl}
            onSeek={handleSeek}
            compact
          />
          {renderTransportRow(false)}
        </div>
      </div>
    );
  };


  // Sticky Mini-Player Bar (mobile browse views only when a track is loaded)
  const isMobileBrowse =
    mobileView === "home" || mobileView === "add" || mobileView === "library";

  const renderMobileMiniPlayer = () =>
    currentTrack && isMobileBrowse ? (
      <div
        onClick={() => openStageView("now-playing")}
        className="mx-3 flex cursor-pointer items-center gap-2.5 rounded-2xl border border-white/12 bg-[#14141d]/88 p-2 shadow-[0_12px_32px_rgba(0,0,0,0.55)] backdrop-blur-2xl"
      >
        <SquareArtwork
          src={currentTrack.thumbnailUrl}
          alt={currentTrack.title}
          roundedClass="rounded-lg"
          className="h-10 w-10 shrink-0"
          iconClassName="h-4 w-4"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-white">
            {currentTrack.title}
          </p>
          <p className="truncate text-[10px] text-zinc-400">
            {trackMetaSubtitle}
          </p>
        </div>
        <div
          className="flex shrink-0 items-center gap-0.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={!canControl}
            onClick={() => handleSkip("prev")}
            aria-label="Previous"
            className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/10 disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5 fill-current" />
          </button>
          <button
            type="button"
            disabled={!canControl}
            onClick={handlePlayPause}
            aria-label={playing ? "Pause" : "Play"}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#0b0b10] active:scale-95 disabled:opacity-35"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="h-3.5 w-3.5 translate-x-[1px] fill-current" />
            )}
          </button>
          <button
            type="button"
            disabled={!canControl}
            onClick={() => handleSkip("next")}
            aria-label="Next"
            className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-200 hover:bg-white/10 disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5 fill-current" />
          </button>
        </div>
      </div>
    ) : null;

  // Floating glass bottom navigation pill (mobile browse views only)
  const renderMobileBottomNavPill = () =>
    isMobileBrowse ? (
      <nav
        aria-label="Listen Together navigation"
        className="mx-auto flex w-fit items-center gap-1 rounded-full border border-white/15 bg-[#12121a]/88 p-1 shadow-[0_14px_38px_rgba(0,0,0,0.65)] backdrop-blur-2xl"
      >
        {(
          [
            { id: "home" as BrowseView, label: "Home", Icon: Home },
            { id: "add" as BrowseView, label: "Add", Icon: Plus },
            { id: "library" as BrowseView, label: "Library", Icon: Library },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = mobileView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => openBrowseView(id)}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[11px] font-medium transition ${
                active
                  ? "bg-white text-[#0b0b10]"
                  : "text-zinc-300 hover:bg-white/[0.08]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
        {onOpenMobileChat && (
          <button
            type="button"
            onClick={onOpenMobileChat}
            className="relative flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[11px] font-medium text-zinc-300 transition hover:bg-white/[0.08]"
          >
            <MessageSquare className="h-3.5 w-3.5 text-rose-400" />
            <span>Chat</span>
            {mobileChatUnreadCount > 0 && (
              <span className="absolute right-1.5 top-1 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-[#12121a]" />
            )}
          </button>
        )}
      </nav>
    ) : null;

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#0b0b10] text-zinc-100">
      {/* Dedicated single remote audio element for "huss-music-audio" */}
      <audio ref={remoteAudioRef} playsInline autoPlay className="hidden" />

      {/* Direct / Local audio element — strictly ignored when a YouTube track is active */}
      <audio
        ref={directAudioRef}
        src={safeDirectSrc}
        playsInline
        onTimeUpdate={(e) => {
          if (currentTrackRef.current?.kind === "youtube") return;
          const el = e.currentTarget;
          if (Number.isFinite(el.currentTime)) {
            setCurrentTime(el.currentTime);
            currentTimeRef.current = el.currentTime;
          }
        }}
        onDurationChange={(e) => {
          if (currentTrackRef.current?.kind === "youtube") return;
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
            durationRef.current = el.duration;
          }
        }}
        onEnded={() => {
          if (currentTrackRef.current?.kind === "youtube") return;
          handleTrackEnded();
        }}
        onPlaying={() => {
          if (currentTrackRef.current?.kind === "youtube") return;
          setPlaying(true);
          playingRef.current = true;
        }}
        onPause={() => {
          if (currentTrackRef.current?.kind === "youtube") return;
          setPlaying(false);
          playingRef.current = false;
        }}
        onWaiting={() => {
          if (currentTrackRef.current?.kind === "youtube") return;
          setPlaying(false);
          playingRef.current = false;
        }}
        className="hidden"
      />

      {/* Hidden local audio picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".mp3,.m4a,.flac,.wav,.ogg,audio/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void handleLocalAudioFile(file);
        }}
        className="hidden"
      />

      {/*
        SINGLE PERSISTENT YOUTUBE IFRAME CONTAINER
        - Zero "AUDIO SOURCE · YOUTUBE" card chrome on any main view.
        - Instantiated ONLY when activeYoutubeId changes (never resets across view switches).
        - Non-display:none & non-0x0 even when tucked behind the opaque stage so audio plays smoothly.
        - Becomes a bare un-chromed aspect-video rounded-xl overlay when user opens "··· -> YouTube Source".
      */}
      {activeYoutubeId && (
        <div
          className={
            showVideoSheet
              ? "fixed inset-0 z-[85] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
              : "pointer-events-none absolute bottom-2 right-2 z-0 h-[180px] w-[320px] opacity-[0.001]"
          }
          onClick={showVideoSheet ? () => setShowVideoSheet(false) : undefined}
        >
          <div
            onClick={showVideoSheet ? (e) => e.stopPropagation() : undefined}
            className={
              showVideoSheet
                ? "relative aspect-video w-full max-w-lg overflow-hidden rounded-xl bg-black shadow-2xl"
                : "h-full w-full"
            }
          >
            {showVideoSheet && (
              <button
                type="button"
                onClick={() => setShowVideoSheet(false)}
                aria-label="Close YouTube source"
                className="absolute right-2 top-2 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-md transition hover:bg-black/85"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <div ref={ytContainerRef} className="h-full w-full" />
          </div>
        </div>
      )}

      {/* Opaque obsidian stage + ambient cross-faded artwork glow sitting ABOVE hidden YT container */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0b10]">
        {/* Ambient static blurred cover art glow */}
        {currentTrack?.thumbnailUrl && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden"
            style={{ transform: "translateZ(0)" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={currentTrack.thumbnailUrl}
              src={currentTrack.thumbnailUrl}
              alt=""
              className="huss-fade-in h-full w-full scale-125 object-cover opacity-30 blur-3xl"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#0b0b10]/55 via-[#0b0b10]/75 to-[#0b0b10]" />
          </div>
        )}

        {/* MOBILE (< lg): Single cohesive 6-view layout + sticky mini-player + floating glass bottom nav pill */}
        <div className="relative z-10 flex min-h-0 flex-1 flex-col lg:hidden">
          {mobileView === "now-playing" && renderNowPlayingView()}
          {mobileView === "fullscreen-art" && renderFullscreenArtView()}
          {mobileView === "lyrics" && renderLyricsView(false)}
          {mobileView === "library" && (
            <LibraryView
              isVerifiedHost={isVerifiedHost}
              allowGuestsControl={allowGuestsControl}
              canControl={canControl}
              libraryTab={libraryTab}
              upcomingQueue={upcomingQueue}
              likedTracks={likedTracks}
              recentTracks={recentTracks}
              localSavedTracks={localSavedTracks}
              currentTrackKey={currentTrackKey}
              audioBitrate={audioBitrate}
              redEnabled={redEnabled}
              localError={localError}
              onChangeTab={setLibraryTab}
              onToggleGuestControl={handleToggleGuestControl}
              onOpenAudioQuality={() => setShowAudioQualityModal(true)}
              onOpenAdd={() => openBrowseView("add")}
              onPickLocalFile={() => fileInputRef.current?.click()}
              onChangeBitrate={setAudioBitrate}
              onChangeRed={setRedEnabled}
              onPlayQueueItem={(item) => {
                if (canControl) playTrackItem(item, 0, true, true);
              }}
              onPlaySavedTrack={handlePlaySavedTrack}
              onRemoveQueueItem={handleRemoveQueueItem}
              onClearQueue={handleClearQueue}
              onToggleLike={toggleLikeTrack}
            />
          )}
          {mobileView === "home" && (
            <HomeView
              roomId={roomId}
              isVerifiedHost={isVerifiedHost}
              allowGuestsControl={allowGuestsControl}
              isPublishingLocalAudio={isPublishingLocalAudio}
              isReceivingLocalAudio={isReceivingLocalAudio}
              homeFilter={homeFilter}
              quickPicks={quickPicks}
              likedTracks={likedTracks}
              liveMembers={liveMembers}
              participantCount={participantCount}
              copiedCode={copiedCode}
              copiedLink={copiedLink}
              onChangeFilter={setHomeFilter}
              onToggleGuestControl={handleToggleGuestControl}
              onCopyCode={onCopyCode}
              onCopyLink={onCopyLink}
              onOpenAdd={() => {
                openBrowseView("add");
                setDesktopRightTab("add");
              }}
              onOpenLiked={() => {
                setLibraryTab("liked");
                openBrowseView("library");
                setDesktopRightTab("library");
              }}
              onPlaySavedTrack={handlePlaySavedTrack}
            />
          )}
          {mobileView === "add" && (
            <AddView
              canControl={canControl}
              urlInput={urlInput}
              urlInputRef={urlInputRef}
              isLoadingMeta={isLoadingMeta}
              pasteHint={pasteHint}
              localError={localError}
              addSubTab={addSubTab}
              historyMatches={historyMatches}
              likedTracks={likedTracks}
              currentTrackKey={currentTrackKey}
              audioBitrate={audioBitrate}
              redEnabled={redEnabled}
              onChangeUrl={(v) => {
                setUrlInput(v);
                if (localError) setLocalError(null);
                if (pasteHint) setPasteHint(null);
              }}
              onPaste={() => void handlePasteClipboard()}
              onAddLink={(mode) => void handleAddLink(mode)}
              onChangeSubTab={setAddSubTab}
              onPickLocalFile={() => fileInputRef.current?.click()}
              onChangeBitrate={setAudioBitrate}
              onChangeRed={setRedEnabled}
              onPlaySavedTrack={handlePlaySavedTrack}
              onToggleLike={toggleLikeTrack}
            />
          )}

          {isMobileBrowse && (
            <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-30 flex flex-col gap-2">
              <div className="pointer-events-auto">{renderMobileMiniPlayer()}</div>
              <div className="pointer-events-auto">
                {renderMobileBottomNavPill()}
              </div>
            </div>
          )}
        </div>

        {/* DESKTOP (lg+): Left Main Stage (Now Playing / Fullscreen Art / Live Lyrics) + Right Segmented Panel */}
        <div className="relative z-10 hidden min-h-0 flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-4 lg:p-4">
          {/* Left Stage */}
          <div className="relative flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0e0e15]/60 backdrop-blur-sm">
            {desktopStageView === "now-playing" && renderNowPlayingView()}
            {desktopStageView === "fullscreen-art" && renderFullscreenArtView()}
            {desktopStageView === "lyrics" && renderLyricsView(true)}
          </div>

          {/* Right Panel: Queue | Library | Home | Add */}
          <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[#101018]/88 backdrop-blur-xl">
            <div className="shrink-0 border-b border-white/[0.06] p-2.5">
              <div className="grid grid-cols-4 gap-1 rounded-xl border border-white/[0.06] bg-white/[0.03] p-1">
                {(
                  [
                    { id: "queue", label: "Queue" },
                    { id: "library", label: "Library" },
                    { id: "home", label: "Home" },
                    { id: "add", label: "Add" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setDesktopRightTab(tab.id);
                      if (tab.id === "queue") setLibraryTab("queue");
                    }}
                    className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                      desktopRightTab === tab.id
                        ? "bg-white text-[#0b0b10]"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              {desktopRightTab === "queue" && (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex shrink-0 items-center justify-between px-3.5 pb-1 pt-2.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      <Disc3 className="h-3.5 w-3.5 text-rose-400" />
                      Up Next ({upcomingCount})
                    </span>
                    {canControl && upcomingCount > 0 && (
                      <HoldToConfirmButton
                        holdDuration={1200}
                        holdingLabel="Hold..."
                        onConfirm={handleClearQueue}
                        title="Hold 1.2s to clear queue"
                        ariaLabel="Hold to clear queue"
                        fillClassName="bg-rose-500/40"
                        className="rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                      >
                        Clear Queue
                      </HoldToConfirmButton>
                    )}
                  </div>
                  <div
                    ref={desktopRightScrollRef}
                    className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2"
                    style={{ overscrollBehaviorY: "contain" }}
                  >
                    <div ref={desktopRightContentRef} className="space-y-1.5">
                      {upcomingQueue.length === 0 ? (
                        <div className="huss-empty-enter rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center">
                          <ListMusic className="mx-auto mb-2 h-6 w-6 text-zinc-600" />
                          <p className="text-xs font-medium text-zinc-300">
                            Queue is empty
                          </p>
                          <p className="mt-1 text-[10px] text-zinc-500">
                            Switch to Add to paste a YouTube or audio link.
                          </p>
                        </div>
                      ) : (
                        upcomingQueue.map((item) => (
                          <TrackRow
                            key={item.id}
                            item={item}
                            canControl={canControl}
                            showLike
                            liked={likedTracks.some(
                              (x) =>
                                getTrackStableKey(x) === getTrackStableKey(item)
                            )}
                            onToggleLike={() => toggleLikeTrack(item)}
                            onPlay={() => {
                              if (canControl) playTrackItem(item, 0, true, true);
                            }}
                            onRemove={() => handleRemoveQueueItem(item.id)}
                          />
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
              {desktopRightTab === "library" && (
                <LibraryView
                  isDesktopCompact
                  isVerifiedHost={isVerifiedHost}
                  allowGuestsControl={allowGuestsControl}
                  canControl={canControl}
                  libraryTab={libraryTab}
                  upcomingQueue={upcomingQueue}
                  likedTracks={likedTracks}
                  recentTracks={recentTracks}
                  localSavedTracks={localSavedTracks}
                  currentTrackKey={currentTrackKey}
                  audioBitrate={audioBitrate}
                  redEnabled={redEnabled}
                  localError={localError}
                  onChangeTab={setLibraryTab}
                  onToggleGuestControl={handleToggleGuestControl}
                  onOpenAudioQuality={() => setShowAudioQualityModal(true)}
                  onOpenAdd={() => setDesktopRightTab("add")}
                  onPickLocalFile={() => fileInputRef.current?.click()}
                  onChangeBitrate={setAudioBitrate}
                  onChangeRed={setRedEnabled}
                  onPlayQueueItem={(item) => {
                    if (canControl) playTrackItem(item, 0, true, true);
                  }}
                  onPlaySavedTrack={handlePlaySavedTrack}
                  onRemoveQueueItem={handleRemoveQueueItem}
                  onClearQueue={handleClearQueue}
                  onToggleLike={toggleLikeTrack}
                />
              )}
              {desktopRightTab === "home" && (
                <HomeView
                  isDesktopCompact
                  roomId={roomId}
                  isVerifiedHost={isVerifiedHost}
                  allowGuestsControl={allowGuestsControl}
                  isPublishingLocalAudio={isPublishingLocalAudio}
                  isReceivingLocalAudio={isReceivingLocalAudio}
                  homeFilter={homeFilter}
                  quickPicks={quickPicks}
                  likedTracks={likedTracks}
                  liveMembers={liveMembers}
                  participantCount={participantCount}
                  copiedCode={copiedCode}
                  copiedLink={copiedLink}
                  onChangeFilter={setHomeFilter}
                  onToggleGuestControl={handleToggleGuestControl}
                  onCopyCode={onCopyCode}
                  onCopyLink={onCopyLink}
                  onOpenAdd={() => {
                    openBrowseView("add");
                    setDesktopRightTab("add");
                  }}
                  onOpenLiked={() => {
                    setLibraryTab("liked");
                    openBrowseView("library");
                    setDesktopRightTab("library");
                  }}
                  onPlaySavedTrack={handlePlaySavedTrack}
                />
              )}
              {desktopRightTab === "add" && (
                <AddView
                  isDesktopCompact
                  canControl={canControl}
                  urlInput={urlInput}
                  urlInputRef={urlInputRef}
                  isLoadingMeta={isLoadingMeta}
                  pasteHint={pasteHint}
                  localError={localError}
                  addSubTab={addSubTab}
                  historyMatches={historyMatches}
                  likedTracks={likedTracks}
                  currentTrackKey={currentTrackKey}
                  audioBitrate={audioBitrate}
                  redEnabled={redEnabled}
                  onChangeUrl={(v) => {
                    setUrlInput(v);
                    if (localError) setLocalError(null);
                    if (pasteHint) setPasteHint(null);
                  }}
                  onPaste={() => void handlePasteClipboard()}
                  onAddLink={(mode) => void handleAddLink(mode)}
                  onChangeSubTab={setAddSubTab}
                  onPickLocalFile={() => fileInputRef.current?.click()}
                  onChangeBitrate={setAudioBitrate}
                  onChangeRed={setRedEnabled}
                  onPlaySavedTrack={handlePlaySavedTrack}
                  onToggleLike={toggleLikeTrack}
                />
              )}
            </div>
          </aside>
        </div>
      </div>

      {/* Audio Quality Modal (tucked Stereo Bitrate + RED settings) */}
      {showAudioQualityModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            onClick={() => setShowAudioQualityModal(false)}
            className="fixed inset-0 z-[80] flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl border border-white/12 bg-[#111118] p-5 text-zinc-100 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-heading text-sm font-semibold text-white">
                  Local Audio Quality
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAudioQualityModal(false)}
                  aria-label="Close"
                  className="rounded-full p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mb-3 text-[11px] text-zinc-400">
                Applies when publishing a local audio file via LiveKit stereo.
              </p>
              <AudioQualityControls
                audioBitrate={audioBitrate}
                redEnabled={redEnabled}
                onChangeBitrate={setAudioBitrate}
                onChangeRed={setRedEnabled}
              />
            </div>
          </div>,
          document.body
        )}

      {/* Paste Manual Lyrics / .lrc Modal */}
      {showLyricsModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            onClick={() => setShowLyricsModal(false)}
            className="fixed inset-0 z-[80] flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-3xl border border-white/12 bg-[#111118] p-5 text-zinc-100 shadow-2xl"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-heading text-sm font-semibold text-white">
                  Paste Lyrics / .lrc
                </h2>
                <button
                  type="button"
                  onClick={() => setShowLyricsModal(false)}
                  aria-label="Close"
                  className="rounded-full p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <textarea
                rows={7}
                value={lyricsDraft}
                onChange={(e) => setLyricsDraft(e.target.value)}
                placeholder={"[00:12.00] Paste synced .lrc or plain lyrics here..."}
                className="w-full resize-none rounded-2xl border border-white/10 bg-[#181822] p-3 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-rose-400/50"
              />
              <div className="mt-3 flex items-center justify-between gap-2">
                {lyricsData && currentTrackKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      clearCachedLyrics(currentTrackKey);
                      setLyricsData(null);
                      setLyricsDraft("");
                      setShowLyricsModal(false);
                    }}
                    className="rounded-full border border-white/12 px-3.5 py-2 text-xs text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                  >
                    Clear
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  disabled={!currentTrackKey || !lyricsDraft.trim()}
                  onClick={() => {
                    if (!currentTrackKey) return;
                    const saved = saveManualLyrics(currentTrackKey, lyricsDraft);
                    setLyricsData(saved);
                    setShowLyricsModal(false);
                  }}
                  className="rounded-full bg-rose-500 px-5 py-2 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
                >
                  Save Lyrics
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
