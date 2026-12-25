"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabase";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  isTrackReference,
  useIsSpeaking,
  useLocalParticipant,
  useMaybeRoomContext,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/components-react";
import {
  AudioPresets,
  ConnectionState,
  LocalAudioTrack,
  LocalVideoTrack,
  MediaDeviceFailure,
  Participant,
  RemoteAudioTrack,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
} from "livekit-client";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileVideo,
  Film,
  FlipHorizontal2,
  Headphones,
  Lock,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  MonitorPlay,
  MonitorUp,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pencil,
  PhoneOff,
  Play,
  RotateCcw,
  RotateCw,
  Unlock,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from "lucide-react";
import SyncedPlayer, {
  type CinemaPlayerHandle,
} from "@/components/SyncedPlayer";
import RoomChat from "@/components/RoomChat";
import FullscreenChatOverlay from "@/components/FullscreenChatOverlay";
import LocalFilePlayer, {
  type LocalFileBroadcastState,
  type LocalFilePlayerHandle,
} from "@/components/LocalFilePlayer";
import ListenTogetherPlayer from "@/components/ListenTogetherPlayer";
import ProfileModal from "@/components/ProfileModal";
import HoldToConfirmButton from "@/components/HoldToConfirmButton";
import ScreenShareQualityPopover from "@/components/ScreenShareQualityPopover";
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";
import { useRoomChat, type IncomingChatToast } from "@/hooks/useRoomChat";
import {
  UserAvatar,
  loadStoredProfile,
  saveStoredProfile,
  type UserProfile,
} from "@/lib/avatars";
import {
  PREFERENCES_UPDATED_EVENT,
  isRoomPinned,
} from "@/lib/preferences";
import {
  DEFAULT_SCREEN_SHARE_SETTINGS,
  buildScreenShareAudioPublishOptions,
  buildScreenShareCaptureOptions,
  buildScreenShareVideoPublishOptions,
  formatQualityBadgeLabel,
  getContentHint,
  getDegradationPreference,
  getPresetEncoding,
  getResolutionPreset,
  loadLocalFileStreamSettings,
  loadScreenShareSettings,
  saveLocalFileStreamSettings,
  saveScreenShareSettings,
  type ScreenAudioBitrate,
  type ScreenCodec,
  type ScreenShareSettings,
  type ScreenZoomMode,
} from "@/lib/screenShareConfig";

type StageMode = "link" | "screen" | "file" | "listen";
type MobileTab = "chat" | "participants";

function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  const paddedSec = seconds.toString().padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${paddedSec}`;
  }
  return `${minutes}:${paddedSec}`;
}

function isTypingInInput(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

interface TheaterContentProps {
  roomId: string;
  profile: UserProfile;
  onUpdateProfile: (next: UserProfile) => void;
  isHost: boolean;
  hostIdentity?: string | null;
  isLocked?: boolean;
  roomPin?: string | null;
  onPinUpdated: (isLocked: boolean, pin: string | null) => void;
  hasLiveKit: boolean;
  liveKitError: string | null;
  onDismissLiveKitError: () => void;
  onReportMediaError?: (msg: string | null) => void;
  onlineCount: number;
  onOnlineCountChange: (count: number) => void;
  onIdleDisconnect: () => void;
  onLeave: () => void;
}

function ScreenShareStage({
  onStartHint,
  isFullscreen = false,
  supportsScreenShare = true,
  onSwitchMode,
  isHost = false,
  zoomMode = "fit",
  cinemaScale = 1.33,
  onCycleZoom,
  fallbackBadgeLabel,
}: {
  onStartHint?: boolean;
  isFullscreen?: boolean;
  supportsScreenShare?: boolean;
  onSwitchMode?: (mode: StageMode) => void;
  isHost?: boolean;
  zoomMode?: ScreenZoomMode;
  cinemaScale?: number;
  onCycleZoom?: () => void;
  fallbackBadgeLabel?: string;
}) {
  const screenTracks = useTracks(
    [{ source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false }
  );
  const lastTapRef = useRef(0);
  const [viewerResLabel, setViewerResLabel] = useState<string | null>(null);

  const activeTrack = screenTracks[0];

  useEffect(() => {
    if (!activeTrack || !isTrackReference(activeTrack)) {
      return;
    }
    const readDim = () => {
      const dims = activeTrack.publication.dimensions;
      if (dims && dims.width > 0 && dims.height > 0) {
        setViewerResLabel(`${dims.height}p`);
      } else {
        setViewerResLabel(null);
      }
    };
    readDim();
    const id = window.setInterval(readDim, 2000);
    return () => window.clearInterval(id);
  }, [activeTrack]);

  if (activeTrack && isTrackReference(activeTrack)) {
    const videoStyle = {
      objectFit: zoomMode === "fill" ? ("cover" as const) : ("contain" as const),
      transform:
        zoomMode === "cinema" ? `scale(${cinemaScale})` : undefined,
      transformOrigin: "center center",
    };

    return (
      <div
        data-video-surface="true"
        onClick={() => {
          if (!isFullscreen || !onCycleZoom) return;
          const now = Date.now();
          if (now - lastTapRef.current < 320) {
            onCycleZoom();
            lastTapRef.current = 0;
          } else {
            lastTapRef.current = now;
          }
        }}
        className={`huss-screen-surface relative flex w-full items-center justify-center overflow-hidden bg-black p-0 ${
          isFullscreen
            ? "huss-fs-fill-wrap h-full"
            : "aspect-video lg:aspect-auto lg:h-full"
        }`}
      >
        <VideoTrack
          trackRef={activeTrack}
          style={videoStyle}
          className={`h-full w-full transition-transform duration-150 ${
            isFullscreen ? "huss-fs-video" : ""
          }`}
        />
        {!isHost && (viewerResLabel || fallbackBadgeLabel) && (
          <div
            style={
              isFullscreen
                ? {
                    top: "max(0.75rem, env(safe-area-inset-top))",
                    right: "max(0.75rem, env(safe-area-inset-right))",
                  }
                : undefined
            }
            className={`pointer-events-none absolute z-20 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 font-mono text-[10px] font-medium text-zinc-200 backdrop-blur-md ${
              isFullscreen ? "" : "right-2.5 top-2.5"
            }`}
          >
            {viewerResLabel || fallbackBadgeLabel}
          </div>
        )}
      </div>
    );
  }

  if (!supportsScreenShare) {
    return (
      <div
        className={`flex w-full flex-col items-center justify-center bg-[#050507] px-6 text-center ${
          isFullscreen ? "h-full" : "aspect-video lg:aspect-auto lg:h-full"
        }`}
      >
        <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121317] text-amber-500 shadow-lg">
          <MonitorOff className="h-6 w-6" />
        </div>
        <h2 className="font-heading text-base font-semibold text-zinc-100 sm:text-lg">
          Screen Share isn&apos;t supported on this browser
        </h2>
        <p className="mt-1.5 max-w-md text-xs text-zinc-400 sm:text-sm">
          Mobile browsers like Chrome and Firefox on Android can&apos;t
          broadcast your screen yet. Start Screen Share from a desktop/laptop
          browser, or stream directly here using Local File or Link Sync.
        </p>
        {onSwitchMode && (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onSwitchMode("file")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
            >
              <FileVideo className="h-3.5 w-3.5" />
              <span>Local File</span>
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode("link")}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#121317] px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
            >
              <Film className="h-3.5 w-3.5 text-amber-400" />
              <span>Link Sync</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`flex w-full flex-col items-center justify-center bg-[#050507] px-6 text-center ${
        isFullscreen ? "h-full" : "aspect-video lg:aspect-auto lg:h-full"
      }`}
    >
      <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121317] text-amber-500 shadow-lg">
        <MonitorPlay className="h-6 w-6" />
      </div>
      <h2 className="font-heading text-base font-semibold text-zinc-100 sm:text-lg">
        No Screen Share Active
      </h2>
      <p className="mt-1 max-w-md text-xs text-zinc-400 sm:text-sm">
        Click <strong className="text-zinc-200">Share Screen</strong> below to
        stream in 1080p.
      </p>
      <div className="mt-3 inline-flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200 sm:text-xs">
        <Volume2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>
          Check <strong>&ldquo;Also share tab/system audio&rdquo;</strong> so
          everyone hears the stream.
        </span>
      </div>
      {onStartHint && (
        <p className="mt-2.5 text-[11px] text-zinc-500">
          Connect LiveKit credentials in{" "}
          <code className="rounded bg-[#121317] px-1 py-0.5 font-mono text-zinc-400">
            .env.local
          </code>{" "}
          to enable screen sharing.
        </p>
      )}
    </div>
  );
}

function parseParticipantMetadata(metadata?: string): {
  avatar?: string;
  displayName?: string;
} {
  if (!metadata) return {};
  try {
    const parsed = JSON.parse(metadata) as {
      avatar?: unknown;
      displayName?: unknown;
    };
    return {
      avatar: typeof parsed.avatar === "string" ? parsed.avatar : undefined,
      displayName:
        typeof parsed.displayName === "string" ? parsed.displayName : undefined,
    };
  } catch {
    return {};
  }
}

function ParticipantAvatarTile({
  participant,
  cameraTrack,
  onEditOwnProfile,
  isLocallyMuted = false,
  onToggleLocalMute,
  hostIdentity = null,
}: {
  participant: Participant;
  cameraTrack?: ReturnType<typeof useTracks>[number];
  onEditOwnProfile?: () => void;
  isLocallyMuted?: boolean;
  onToggleLocalMute?: (identity: string) => void;
  hostIdentity?: string | null;
}) {
  const isSpeaking = useIsSpeaking(participant);
  const { localParticipant } = useLocalParticipant();
  const isSelf = Boolean(
    participant.isLocal ||
      (localParticipant?.identity &&
        participant.identity === localParticipant.identity)
  );
  const [mirrorOverride, setMirrorOverride] = useState<boolean | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [skeletonMounted, setSkeletonMounted] = useState(false);
  const isMirrored = mirrorOverride !== null ? mirrorOverride : true;
  const mirrorSign = isMirrored ? -1 : 1;
  const meta = parseParticipantMetadata(participant.metadata);
  const displayName =
    meta.displayName || participant.name || participant.identity || "Guest";
  const hasLiveVideo =
    cameraTrack &&
    isTrackReference(cameraTrack) &&
    !cameraTrack.publication.isMuted;
  const isMicEnabled = participant.isMicrophoneEnabled;
  const tileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const tileEl = tileRef.current;
    if (!tileEl || !hasLiveVideo) return;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const sampleFractions = [0.15, 0.3, 0.5, 0.7, 0.85];
    let currentZoom = 1;
    let observedVideo: HTMLVideoElement | null = null;

    const applyVideoStyles = (video: HTMLVideoElement, zoom: number) => {
      video.style.setProperty("position", "absolute", "important");
      video.style.setProperty("inset", "0", "important");
      video.style.setProperty("width", "100%", "important");
      video.style.setProperty("height", "100%", "important");
      video.style.setProperty("max-width", "none", "important");
      video.style.setProperty("max-height", "none", "important");
      video.style.setProperty("object-fit", "cover", "important");
      video.style.setProperty("object-position", "center 48%", "important");
      video.style.setProperty("transform-origin", "center 48%", "important");
      video.style.setProperty(
        "transform",
        `scaleX(${mirrorSign}) scale(${zoom})`,
        "important"
      );
    };

    const detectAndApplyZoom = () => {
      const currentTile = tileRef.current;
      if (!currentTile) return;
      const video = currentTile.querySelector("video");
      if (!video) return;

      applyVideoStyles(video, currentZoom);

      if (
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }

      const cw = 96;
      const ch = Math.max(
        16,
        Math.round((cw * video.videoHeight) / video.videoWidth)
      );
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }

      let data: Uint8ClampedArray;
      try {
        ctx.drawImage(video, 0, 0, cw, ch);
        data = ctx.getImageData(0, 0, cw, ch).data;
      } catch {
        return;
      }

      const isStudioBlack = (x: number, y: number) => {
        const idx = (y * cw + x) * 4;
        return data[idx] <= 28 && data[idx + 1] <= 28 && data[idx + 2] <= 28;
      };

      const sampleRows = sampleFractions.map((f) =>
        Math.min(ch - 1, Math.floor(ch * f))
      );
      const isBlackColumn = (x: number) =>
        sampleRows.every((y) => isStudioBlack(x, y));

      let leftBars = 0;
      while (leftBars < cw && isBlackColumn(leftBars)) {
        leftBars += 1;
      }
      let rightBars = 0;
      while (
        rightBars < cw - leftBars &&
        isBlackColumn(cw - 1 - rightBars)
      ) {
        rightBars += 1;
      }

      const sampleCols = sampleFractions.map((f) =>
        Math.min(cw - 1, Math.floor(cw * f))
      );
      const isBlackRow = (y: number) =>
        sampleCols.every((x) => isStudioBlack(x, y));

      let topBars = 0;
      while (topBars < ch && isBlackRow(topBars)) {
        topBars += 1;
      }
      let bottomBars = 0;
      while (bottomBars < ch - topBars && isBlackRow(ch - 1 - bottomBars)) {
        bottomBars += 1;
      }

      const boxAspect =
        currentTile.clientWidth / Math.max(1, currentTile.clientHeight);
      const videoAspect = video.videoWidth / video.videoHeight;

      const contentWidthRatio = (cw - leftBars - rightBars) / cw;
      let zoomX = 1;
      if (
        (leftBars > 0 || rightBars > 0) &&
        Math.abs(leftBars - rightBars) <= 8 &&
        contentWidthRatio >= 0.25
      ) {
        const renderedWidthRatio = Math.max(1, videoAspect / boxAspect);
        const visibleContentWidthFraction =
          contentWidthRatio * renderedWidthRatio;
        if (visibleContentWidthFraction < 0.97) {
          zoomX = Math.min(2.6, (1 / visibleContentWidthFraction) * 1.03);
        }
      }

      const contentHeightRatio = (ch - topBars - bottomBars) / ch;
      let zoomY = 1;
      if (
        (topBars > 0 || bottomBars > 0) &&
        Math.abs(topBars - bottomBars) <= 8 &&
        contentHeightRatio >= 0.25
      ) {
        const renderedHeightRatio = Math.max(1, boxAspect / videoAspect);
        const visibleContentHeightFraction =
          contentHeightRatio * renderedHeightRatio;
        if (visibleContentHeightFraction < 0.97) {
          zoomY = Math.min(2.6, (1 / visibleContentHeightFraction) * 1.03);
        }
      }

      const zoom = Math.max(1, zoomX, zoomY);
      currentZoom = zoom;
      applyVideoStyles(video, zoom);
    };

    const bindVideoElement = () => {
      const video = tileEl.querySelector("video");
      if (video === observedVideo) return;
      if (observedVideo) {
        observedVideo.removeEventListener("loadedmetadata", detectAndApplyZoom);
        observedVideo.removeEventListener("playing", detectAndApplyZoom);
        observedVideo.removeEventListener("resize", detectAndApplyZoom);
      }
      observedVideo = video;
      if (observedVideo) {
        applyVideoStyles(observedVideo, currentZoom);
        observedVideo.addEventListener("loadedmetadata", detectAndApplyZoom);
        observedVideo.addEventListener("playing", detectAndApplyZoom);
        observedVideo.addEventListener("resize", detectAndApplyZoom);
        detectAndApplyZoom();
      }
    };

    bindVideoElement();
    detectAndApplyZoom();

    const observer = new MutationObserver(() => {
      bindVideoElement();
      detectAndApplyZoom();
    });
    observer.observe(tileEl, { childList: true, subtree: true });

    window.addEventListener("resize", detectAndApplyZoom);
    const interval = window.setInterval(detectAndApplyZoom, 1000);

    return () => {
      observer.disconnect();
      if (observedVideo) {
        observedVideo.removeEventListener("loadedmetadata", detectAndApplyZoom);
        observedVideo.removeEventListener("playing", detectAndApplyZoom);
        observedVideo.removeEventListener("resize", detectAndApplyZoom);
      }
      window.removeEventListener("resize", detectAndApplyZoom);
      window.clearInterval(interval);
    };
  }, [hasLiveVideo, cameraTrack, mirrorSign]);

  useEffect(() => {
    const tileEl = tileRef.current;
    if (!hasLiveVideo || !tileEl) {
      const id = window.setTimeout(() => {
        setVideoReady(false);
        setSkeletonMounted(false);
      }, 0);
      return () => window.clearTimeout(id);
    }

    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const initTimer = window.setTimeout(() => {
      setSkeletonMounted(true);
    }, 0);

    const markReady = () => {
      setVideoReady(true);
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        setSkeletonMounted(false);
      }, 240);
    };

    const checkVideo = () => {
      const v = tileEl.querySelector("video");
      if (!v) return false;
      if (v.readyState >= 2) {
        markReady();
        return true;
      }
      v.addEventListener("loadeddata", markReady, { once: true });
      v.addEventListener("playing", markReady, { once: true });
      return true;
    };

    checkVideo();
    const obs = new MutationObserver(() => {
      checkVideo();
    });
    obs.observe(tileEl, { childList: true, subtree: true });

    return () => {
      window.clearTimeout(initTimer);
      if (hideTimer) clearTimeout(hideTimer);
      obs.disconnect();
      const v = tileEl.querySelector("video");
      if (v) {
        v.removeEventListener("loadeddata", markReady);
        v.removeEventListener("playing", markReady);
      }
    };
  }, [hasLiveVideo, cameraTrack]);

  return (
    <div
      ref={tileRef}
      className={`huss-cam-tile group relative aspect-[4/4.2] w-full overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/90 transition-all ${
        isSpeaking ? "ring-2 ring-[var(--huss-accent)]" : ""
      }`}
    >
      {hasLiveVideo ? (
        <>
          <VideoTrack
            trackRef={cameraTrack}
            className="h-full w-full object-cover"
          />
          {skeletonMounted && (
            <div
              aria-hidden="true"
              className={`huss-skeleton pointer-events-none absolute inset-0 z-[5] transition-opacity duration-200 ease-out ${
                videoReady ? "opacity-0" : "opacity-100"
              }`}
            />
          )}
        </>
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-b from-zinc-800/35 via-zinc-900/80 to-zinc-950/90 pb-5">
          <UserAvatar
            name={displayName}
            avatar={meta.avatar}
            size="md"
            className={`!h-14 !w-14 ring-2 transition ${
              isSpeaking ? "ring-[var(--huss-accent)]" : "ring-white/15"
            }`}
          />
        </div>
      )}

      {hasLiveVideo && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMirrorOverride((prev) => !(prev !== null ? prev : true));
          }}
          title={isMirrored ? "Un-mirror camera" : "Mirror camera"}
          aria-label={isMirrored ? "Un-mirror camera" : "Mirror camera"}
          className="absolute left-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/50 text-zinc-200 backdrop-blur-md transition hover:bg-black/75"
        >
          <FlipHorizontal2 className="h-3.5 w-3.5" />
        </button>
      )}

      {participant.isLocal && onEditOwnProfile && (
        <button
          type="button"
          onClick={onEditOwnProfile}
          title="Edit profile"
          aria-label="Edit your profile"
          className={`absolute top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-black/50 text-zinc-200 opacity-80 backdrop-blur-md transition hover:border-[var(--huss-accent)]/50 hover:text-[var(--huss-accent-light)] sm:opacity-0 sm:group-hover:opacity-100 ${
            hasLiveVideo ? "left-11" : "left-2.5"
          }`}
        >
          <Pencil className="h-3 w-3" />
        </button>
      )}

      {isSelf ? (
        <span
          title={isMicEnabled ? (isSpeaking ? "Speaking" : "Mic on") : "Muted"}
          className="absolute right-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-black/50 backdrop-blur-md"
        >
          {isMicEnabled ? (
            <Mic
              className={`h-3.5 w-3.5 ${
                isSpeaking ? "text-[var(--huss-accent-light)]" : "text-zinc-200"
              }`}
            />
          ) : (
            <MicOff className="h-3.5 w-3.5 text-zinc-400" />
          )}
        </span>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLocalMute?.(participant.identity);
          }}
          title={isLocallyMuted ? "Unmute voice for me" : "Mute voice for me"}
          aria-label={
            isLocallyMuted ? "Unmute voice for me" : "Mute voice for me"
          }
          className={`absolute right-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border backdrop-blur-md transition ${
            isLocallyMuted
              ? "border-rose-500/50 bg-rose-500/25 text-rose-300 hover:bg-rose-500/35"
              : "border-white/15 bg-black/55 text-zinc-200 hover:bg-black/75"
          }`}
        >
          {isLocallyMuted ? (
            <VolumeX className="h-3.5 w-3.5" />
          ) : isMicEnabled ? (
            <Volume2 className="h-3.5 w-3.5" />
          ) : (
            <MicOff className="h-3.5 w-3.5 text-zinc-400" />
          )}
        </button>
      )}

      <div className="absolute inset-x-2.5 bottom-2.5 z-10 flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-zinc-950/60 px-2.5 py-1.5 backdrop-blur-md">
        <span className="truncate text-xs font-medium text-white">
          {displayName}
        </span>
        {Boolean(hostIdentity && participant.identity === hostIdentity) && (
          <span className="shrink-0 rounded border border-[var(--huss-accent)]/40 bg-[var(--huss-accent)]/20 px-1 py-0.5 text-[8px] font-semibold uppercase leading-none text-[var(--huss-accent-light)]">
            Host
          </span>
        )}
      </div>
    </div>
  );
}

function WebcamGrid({
  onEditOwnProfile,
  locallyMutedIds,
  onToggleLocalMute,
  hostIdentity = null,
}: {
  onEditOwnProfile: () => void;
  locallyMutedIds: Record<string, boolean>;
  onToggleLocalMute: (identity: string) => void;
  hostIdentity?: string | null;
}) {
  const participants = useParticipants();
  const cameraTracks = useTracks(
    [{ source: Track.Source.Camera, withPlaceholder: false }],
    { onlySubscribed: false }
  );
  const { scrollRef, contentRef } = useElasticOverscroll<
    HTMLDivElement,
    HTMLDivElement
  >();

  return (
    <div ref={scrollRef} className="max-h-full w-full overflow-y-auto p-3">
      <div
        ref={contentRef}
        className="grid w-full grid-cols-2 content-start gap-2.5"
      >
        {participants.map((p) => {
          const camTrack = cameraTracks.find(
            (t) => t.participant.identity === p.identity
          );
          return (
            <ParticipantAvatarTile
              key={p.identity}
              participant={p}
              cameraTrack={camTrack}
              onEditOwnProfile={p.isLocal ? onEditOwnProfile : undefined}
              isLocallyMuted={Boolean(locallyMutedIds[p.identity])}
              onToggleLocalMute={onToggleLocalMute}
              hostIdentity={hostIdentity}
            />
          );
        })}
        {participants.length <= 1 && (
          <div className="huss-empty-enter flex aspect-[4/4.2] w-full flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-zinc-900/40 px-3 text-center">
            <Users className="mb-1.5 h-4 w-4 text-zinc-500" />
            <span className="text-[11px] font-medium text-zinc-400">
              Waiting for friends
            </span>
            <span className="mt-0.5 text-[10px] text-zinc-600">
              Share the invite link
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function LocalVoiceMuteController({
  locallyMutedIds,
}: {
  locallyMutedIds: Record<string, boolean>;
}) {
  const room = useRoomContext();
  const micTracks = useTracks(
    [{ source: Track.Source.Microphone, withPlaceholder: false }],
    { onlySubscribed: true }
  );

  useEffect(() => {
    for (const participant of room.remoteParticipants.values()) {
      const isLocallyMuted = Boolean(locallyMutedIds[participant.identity]);
      for (const pub of participant.audioTrackPublications.values()) {
        // Only mute voice chat microphone tracks; keep movie/screen-share audio intact
        if (pub.source !== Track.Source.Microphone) continue;
        const track = pub.track;
        if (track instanceof RemoteAudioTrack) {
          track.setVolume(isLocallyMuted ? 0 : 1);
          for (const el of track.attachedElements) {
            el.muted = isLocallyMuted;
          }
        }
      }
    }
  }, [room, micTracks, locallyMutedIds]);

  useEffect(() => {
    const enforceLocalMicAec = () => {
      for (const pub of room.localParticipant.audioTrackPublications.values()) {
        if (pub.source !== Track.Source.Microphone) continue;
        const track = pub.track;
        if (!track) continue;
        track.mediaStreamTrack
          ?.applyConstraints({
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          })
          .catch(() => {});
        for (const el of track.attachedElements) {
          el.muted = true;
        }
      }
    };

    enforceLocalMicAec();
    room.on(RoomEvent.LocalTrackPublished, enforceLocalMicAec);
    room.on(RoomEvent.TrackUnmuted, enforceLocalMicAec);
    return () => {
      room.off(RoomEvent.LocalTrackPublished, enforceLocalMicAec);
      room.off(RoomEvent.TrackUnmuted, enforceLocalMicAec);
    };
  }, [room]);

  return null;
}

function ScreenShareAudioController({
  volume,
  muted,
}: {
  volume: number;
  muted: boolean;
}) {
  const audioTracks = useTracks(
    [{ source: Track.Source.ScreenShareAudio, withPlaceholder: false }],
    { onlySubscribed: true }
  );

  useEffect(() => {
    const effectiveVol = muted ? 0 : volume;
    for (const ref of audioTracks) {
      if (isTrackReference(ref) && ref.publication.track) {
        const track = ref.publication.track;
        if (track instanceof RemoteAudioTrack) {
          track.setVolume(effectiveVol);
        }
      }
    }
  }, [audioTracks, volume, muted]);

  return null;
}

function LiveKitRoomBridge({
  onRoomChange,
}: {
  onRoomChange: (room: Room | null) => void;
}) {
  const room = useMaybeRoomContext();

  useEffect(() => {
    onRoomChange(room ?? null);
    return () => {
      onRoomChange(null);
    };
  }, [room, onRoomChange]);

  return null;
}

function ScreenShareWatcher({
  onScreenStateChange,
}: {
  onScreenStateChange: (active: boolean, isRemote: boolean) => void;
}) {
  const room = useRoomContext();
  const screenTracks = useTracks(
    [{ source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false }
  );

  useEffect(() => {
    const active = screenTracks.length > 0;
    const isRemote = screenTracks.some(
      (t) => t.participant.identity !== room.localParticipant.identity
    );
    onScreenStateChange(active, isRemote);
  }, [screenTracks, room.localParticipant.identity, onScreenStateChange]);

  return null;
}

function formatMediaError(err: unknown, deviceLabel: string): string {
  const message = err instanceof Error ? err.message : String(err ?? "");
  const name = err instanceof Error ? err.name : "";

  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    message.toLowerCase().includes("permission") ||
    message.toLowerCase().includes("denied")
  ) {
    if (deviceLabel === "Microphone" || deviceLabel === "Camera") {
      return "Mic/Camera blocked — close any floating bubbles/overlays or allow permissions in Chrome's address bar.";
    }
    return `${deviceLabel} permission was denied. Allow access in your browser site settings and try again.`;
  }
  if (
    name === "NotFoundError" ||
    message.toLowerCase().includes("not found") ||
    message.toLowerCase().includes("requested device not found")
  ) {
    return `No ${deviceLabel.toLowerCase()} hardware was detected on this device.`;
  }
  if (name === "NotReadableError") {
    return `${deviceLabel} is currently in use by another application.`;
  }
  return message || `Unable to toggle ${deviceLabel.toLowerCase()}.`;
}

function MediaControlBar({
  isHost,
  stageMode = "link",
  onLeave,
  isTheaterMode,
  onToggleTheaterMode,
  supportsScreenShare = true,
  onReportError,
  onScreenQualityLabelChange,
  localFileSettings = DEFAULT_SCREEN_SHARE_SETTINGS,
  localFileBroadcastState,
  onChangeLocalFileSettings,
  onRestartLocalFileStream,
}: {
  isHost: boolean;
  stageMode?: StageMode;
  onLeave: () => void;
  isTheaterMode: boolean;
  onToggleTheaterMode: () => void;
  supportsScreenShare?: boolean;
  onReportError?: (msg: string | null) => void;
  onScreenQualityLabelChange?: (label: string) => void;
  localFileSettings?: ScreenShareSettings;
  localFileBroadcastState?: LocalFileBroadcastState;
  onChangeLocalFileSettings?: (next: ScreenShareSettings) => void;
  onRestartLocalFileStream?: () => void;
}) {
  const room = useRoomContext();
  const {
    localParticipant,
    isMicrophoneEnabled,
    isCameraEnabled,
    isScreenShareEnabled,
  } = useLocalParticipant();

  const micEnabled = isMicrophoneEnabled && localParticipant.isMicrophoneEnabled;
  const camEnabled = isCameraEnabled && localParticipant.isCameraEnabled;

  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [screenSettings, setScreenSettings] = useState<ScreenShareSettings>(
    DEFAULT_SCREEN_SHARE_SETTINGS
  );
  const [activeScreenVideoTrack, setActiveScreenVideoTrack] =
    useState<LocalVideoTrack | null>(null);
  const [activeScreenAudioTrack, setActiveScreenAudioTrack] =
    useState<LocalAudioTrack | null>(null);
  const [activeCodecWhileSharing, setActiveCodecWhileSharing] =
    useState<ScreenCodec | null>(null);
  const [activeAudioBitrateWhileSharing, setActiveAudioBitrateWhileSharing] =
    useState<ScreenAudioBitrate | null>(null);
  const [activeRedWhileSharing, setActiveRedWhileSharing] = useState<
    boolean | null
  >(null);
  const [activeSuppressLocalWhileSharing, setActiveSuppressLocalWhileSharing] =
    useState<boolean | null>(null);
  const [requiresRestartNotice, setRequiresRestartNotice] = useState(false);

  const screenVideoTrackRef = useRef<LocalVideoTrack | null>(null);
  const screenAudioTrackRef = useRef<LocalAudioTrack | null>(null);
  const endedListenerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const loaded = loadScreenShareSettings();
    const id = window.setTimeout(() => {
      setScreenSettings(loaded);
      onScreenQualityLabelChange?.(
        formatQualityBadgeLabel(loaded.resolution, loaded.fps)
      );
    }, 0);
    return () => window.clearTimeout(id);
  }, [onScreenQualityLabelChange]);

  const reportError = useCallback(
    (msg: string | null) => {
      if (onReportError) {
        onReportError(msg);
      } else {
        setMediaError(msg);
      }
    },
    [onReportError]
  );

  useEffect(() => {
    if (!mediaError) return;
    const timer = window.setTimeout(() => {
      setMediaError(null);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [mediaError]);

  const isConnected = room.state === ConnectionState.Connected;

  const stopScreenShareTracks = useCallback(async () => {
    const vTrack = screenVideoTrackRef.current;
    const aTrack = screenAudioTrackRef.current;
    if (vTrack && endedListenerRef.current) {
      vTrack.mediaStreamTrack.removeEventListener(
        "ended",
        endedListenerRef.current
      );
      endedListenerRef.current = null;
    }

    const unpublishTasks: Promise<unknown>[] = [];
    const seen = new Set<MediaStreamTrack>();

    if (vTrack) {
      seen.add(vTrack.mediaStreamTrack);
      unpublishTasks.push(
        localParticipant.unpublishTrack(vTrack, true).catch(() => {})
      );
      try {
        vTrack.stop();
      } catch {
        // Ignore stop errors
      }
    }
    if (aTrack) {
      seen.add(aTrack.mediaStreamTrack);
      unpublishTasks.push(
        localParticipant.unpublishTrack(aTrack, true).catch(() => {})
      );
      try {
        aTrack.stop();
      } catch {
        // Ignore stop errors
      }
    }

    for (const source of [
      Track.Source.ScreenShare,
      Track.Source.ScreenShareAudio,
    ]) {
      const pub = localParticipant.getTrackPublication(source);
      const track = pub?.track;
      if (track && !seen.has(track.mediaStreamTrack)) {
        unpublishTasks.push(
          localParticipant.unpublishTrack(track, true).catch(() => {})
        );
        try {
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
    }

    await Promise.all(unpublishTasks);

    screenVideoTrackRef.current = null;
    screenAudioTrackRef.current = null;
    setActiveScreenVideoTrack(null);
    setActiveScreenAudioTrack(null);
    setActiveCodecWhileSharing(null);
    setActiveAudioBitrateWhileSharing(null);
    setActiveRedWhileSharing(null);
    setActiveSuppressLocalWhileSharing(null);
    setRequiresRestartNotice(false);
  }, [localParticipant]);

  const startScreenShare = useCallback(
    async (settings: ScreenShareSettings) => {
      let tracks;
      try {
        tracks = await localParticipant.createScreenTracks(
          buildScreenShareCaptureOptions(settings, false)
        );
      } catch (err) {
        if (
          err instanceof Error &&
          (err.name === "OverconstrainedError" || err.name === "TypeError")
        ) {
          tracks = await localParticipant.createScreenTracks(
            buildScreenShareCaptureOptions(settings, true)
          );
        } else {
          throw err;
        }
      }

      const vTrack = tracks.find(
        (t): t is LocalVideoTrack => t.kind === Track.Kind.Video
      );
      const aTrack = tracks.find(
        (t): t is LocalAudioTrack => t.kind === Track.Kind.Audio
      );

      if (!vTrack) {
        for (const t of tracks) {
          try {
            t.stop();
          } catch {
            // Ignore
          }
        }
        throw new Error("No screen video track was returned by the browser.");
      }

      try {
        vTrack.mediaStreamTrack.contentHint = getContentHint(settings);
      } catch {
        // Ignore unsupported contentHint assignment
      }

      const publishTasks: Promise<unknown>[] = [
        localParticipant.publishTrack(
          vTrack,
          buildScreenShareVideoPublishOptions(settings)
        ),
      ];
      if (aTrack) {
        publishTasks.push(
          localParticipant.publishTrack(
            aTrack,
            buildScreenShareAudioPublishOptions(settings)
          )
        );
      }

      try {
        await Promise.all(publishTasks);
      } catch (err) {
        for (const t of tracks) {
          try {
            t.stop();
          } catch {
            // Ignore
          }
        }
        throw err;
      }

      const handleEnded = () => {
        void stopScreenShareTracks();
      };
      endedListenerRef.current = handleEnded;
      vTrack.mediaStreamTrack.addEventListener("ended", handleEnded, {
        once: true,
      });

      screenVideoTrackRef.current = vTrack;
      screenAudioTrackRef.current = aTrack ?? null;
      setActiveScreenVideoTrack(vTrack);
      setActiveScreenAudioTrack(aTrack ?? null);
      setActiveCodecWhileSharing(settings.codec);
      setActiveAudioBitrateWhileSharing(settings.audioBitrate);
      setActiveRedWhileSharing(settings.red);
      setActiveSuppressLocalWhileSharing(settings.suppressLocalAudioPlayback);
      setRequiresRestartNotice(false);
    },
    [localParticipant, stopScreenShareTracks]
  );

  useEffect(() => {
    return () => {
      if (screenVideoTrackRef.current && endedListenerRef.current) {
        screenVideoTrackRef.current.mediaStreamTrack.removeEventListener(
          "ended",
          endedListenerRef.current
        );
      }
    };
  }, []);

  const handleChangeScreenSettings = useCallback(
    async (next: ScreenShareSettings) => {
      setScreenSettings(next);
      saveScreenShareSettings(next);
      onScreenQualityLabelChange?.(
        formatQualityBadgeLabel(next.resolution, next.fps)
      );

      const vTrack = screenVideoTrackRef.current;
      if (!vTrack) return;

      const preset = getResolutionPreset(next.resolution);
      const encoding = getPresetEncoding(next);
      const degradationPreference = getDegradationPreference(next);

      try {
        vTrack.mediaStreamTrack.contentHint = getContentHint(next);
      } catch {
        // Ignore
      }

      try {
        await vTrack.mediaStreamTrack.applyConstraints({
          width: { ideal: preset.width },
          height: { ideal: preset.height },
          frameRate: { ideal: next.fps },
        });
      } catch {
        setRequiresRestartNotice(true);
      }

      const sender = vTrack.sender;
      if (sender && typeof sender.getParameters === "function") {
        try {
          const params = sender.getParameters();
          if (params.encodings && params.encodings.length > 0) {
            params.encodings[0].maxBitrate = encoding.maxBitrate;
            params.encodings[0].maxFramerate = encoding.maxFramerate;
          } else {
            params.encodings = [
              {
                maxBitrate: encoding.maxBitrate,
                maxFramerate: encoding.maxFramerate,
              },
            ];
          }
          params.degradationPreference = degradationPreference;
          await sender.setParameters(params);
        } catch {
          setRequiresRestartNotice(true);
        }
      }
    },
    [onScreenQualityLabelChange]
  );

  const handleRestartScreenShare = useCallback(async () => {
    if (!isConnected) return;
    reportError(null);
    setPendingAction("screen");
    try {
      await stopScreenShareTracks();
      await startScreenShare(screenSettings);
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "AbortError" || err.name === "NotAllowedError")
      ) {
        return;
      }
      reportError(formatMediaError(err, "Screen Share"));
    } finally {
      setPendingAction(null);
    }
  }, [
    isConnected,
    reportError,
    screenSettings,
    startScreenShare,
    stopScreenShareTracks,
  ]);

  const toggleMic = async () => {
    if (!isConnected) {
      reportError("Still connecting to LiveKit room. Please wait a moment.");
      return;
    }
    reportError(null);
    setPendingAction("mic");
    try {
      const nextEnabled = !localParticipant.isMicrophoneEnabled;
      await localParticipant.setMicrophoneEnabled(
        nextEnabled,
        nextEnabled
          ? {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            }
          : undefined
      );
    } catch (err) {
      reportError(formatMediaError(err, "Microphone"));
    } finally {
      setPendingAction(null);
    }
  };

  const toggleCamera = async () => {
    if (!isConnected) {
      reportError("Still connecting to LiveKit room. Please wait a moment.");
      return;
    }
    reportError(null);
    setPendingAction("camera");
    try {
      const nextEnabled = !localParticipant.isCameraEnabled;
      await localParticipant.setCameraEnabled(nextEnabled);
    } catch (err) {
      reportError(formatMediaError(err, "Camera"));
    } finally {
      setPendingAction(null);
    }
  };

  const toggleScreenShare = async () => {
    if (!isConnected) {
      reportError("Still connecting to LiveKit room. Please wait a moment.");
      return;
    }
    if (!supportsScreenShare && !isScreenShareEnabled) {
      reportError(
        "Screen Share isn't supported on this browser. Use Local File or Link Sync instead."
      );
      return;
    }
    reportError(null);
    setPendingAction("screen");
    try {
      if (isScreenShareEnabled || screenVideoTrackRef.current) {
        await stopScreenShareTracks();
      } else {
        await startScreenShare(screenSettings);
      }
    } catch (err) {
      if (
        err instanceof Error &&
        (err.name === "AbortError" || err.name === "NotAllowedError")
      ) {
        return;
      }
      if (
        err instanceof Error &&
        (err.name === "NotSupportedError" || err.name === "TypeError")
      ) {
        reportError(
          "Screen Share isn't supported on this browser. Use Local File or Link Sync instead."
        );
        return;
      }
      reportError(formatMediaError(err, "Screen Share"));
    } finally {
      setPendingAction(null);
    }
  };

  const handleLeaveRoom = async () => {
    try {
      await room.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    onLeave();
  };

  return (
    <div className="flex flex-col gap-1.5">
      {mediaError &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto fixed left-1/2 top-4 z-[120] flex w-[min(92vw,34rem)] -translate-x-1/2 items-center justify-between gap-2.5 rounded-xl border border-rose-500/40 bg-zinc-950/90 px-3.5 py-2.5 text-xs text-rose-200 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{mediaError}</span>
            </div>
            <button
              type="button"
              onClick={() => setMediaError(null)}
              aria-label="Dismiss error"
              className="shrink-0 rounded-md p-1 text-rose-300 transition hover:bg-rose-500/20"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>,
          document.body
        )}

      <div
        className={`grid gap-2 px-3 py-1.5 lg:flex lg:flex-wrap lg:items-center lg:justify-center lg:gap-2 lg:p-0 ${
          isHost ? "grid-cols-4" : "grid-cols-3"
        }`}
      >
        <button
          type="button"
          onClick={() => void toggleMic()}
          disabled={pendingAction === "mic"}
          aria-label={micEnabled ? "Mute microphone" : "Unmute microphone"}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition active:scale-[0.98] disabled:opacity-50 lg:h-auto lg:px-3.5 lg:py-2 ${
            micEnabled
              ? "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
              : "border-white/[0.08] bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          {micEnabled ? (
            <Mic className="h-4 w-4 text-amber-400" />
          ) : (
            <MicOff className="h-4 w-4 text-zinc-400" />
          )}
          <span className="hidden lg:inline">
            {micEnabled ? "Mic On" : "Mic Off"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void toggleCamera()}
          disabled={pendingAction === "camera"}
          aria-label={camEnabled ? "Turn camera off" : "Turn camera on"}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition active:scale-[0.98] disabled:opacity-50 lg:h-auto lg:px-3.5 lg:py-2 ${
            camEnabled
              ? "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
              : "border-white/[0.08] bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
          }`}
        >
          {camEnabled ? (
            <Video className="h-4 w-4 text-amber-400" />
          ) : (
            <VideoOff className="h-4 w-4 text-zinc-400" />
          )}
          <span className="hidden lg:inline">
            {camEnabled ? "Cam On" : "Cam Off"}
          </span>
        </button>

        {isHost && (
          <>
            <button
              type="button"
              onClick={() => void toggleScreenShare()}
              disabled={pendingAction === "screen"}
              aria-label={
                isScreenShareEnabled ? "Stop screen share" : "Share screen"
              }
              className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition active:scale-[0.98] disabled:opacity-50 lg:h-auto lg:px-3.5 lg:py-2 ${
                isScreenShareEnabled
                  ? "border-amber-500/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                  : "border-white/[0.08] bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              {isScreenShareEnabled ? (
                <MonitorOff className="h-4 w-4 text-amber-400" />
              ) : (
                <MonitorUp className="h-4 w-4 text-zinc-400" />
              )}
              <span className="hidden lg:inline">
                {isScreenShareEnabled ? "Stop Share" : "Share Screen"}
              </span>
            </button>
            {localFileBroadcastState?.isBroadcasting ||
            (stageMode === "file" &&
              !isScreenShareEnabled &&
              !activeScreenVideoTrack) ? (
              <ScreenShareQualityPopover
                popoverTitle="Local File Quality"
                warningText="Needs strong upload speed & source file"
                showSuppressLocalAudio={false}
                restartButtonLabel="Apply (restarts stream)"
                settings={localFileSettings}
                activeCodecWhileSharing={
                  localFileBroadcastState?.activeCodec ?? null
                }
                activeAudioBitrateWhileSharing={
                  localFileBroadcastState?.activeAudioBitrate ?? null
                }
                activeRedWhileSharing={localFileBroadcastState?.activeRed ?? null}
                activeSuppressLocalWhileSharing={null}
                isSharing={Boolean(localFileBroadcastState?.isBroadcasting)}
                requiresRestartNotice={Boolean(
                  localFileBroadcastState?.requiresRestart
                )}
                videoTrack={localFileBroadcastState?.videoTrack ?? null}
                audioTrack={localFileBroadcastState?.audioTrack ?? null}
                onChangeSettings={(next) => onChangeLocalFileSettings?.(next)}
                onRestartShare={() => onRestartLocalFileStream?.()}
              />
            ) : (
              <ScreenShareQualityPopover
                popoverTitle="Screen Share Quality"
                settings={screenSettings}
                activeCodecWhileSharing={activeCodecWhileSharing}
                activeAudioBitrateWhileSharing={activeAudioBitrateWhileSharing}
                activeRedWhileSharing={activeRedWhileSharing}
                activeSuppressLocalWhileSharing={activeSuppressLocalWhileSharing}
                isSharing={Boolean(
                  isScreenShareEnabled || activeScreenVideoTrack
                )}
                requiresRestartNotice={requiresRestartNotice}
                videoTrack={activeScreenVideoTrack}
                audioTrack={activeScreenAudioTrack}
                onChangeSettings={(next) =>
                  void handleChangeScreenSettings(next)
                }
                onRestartShare={() => void handleRestartScreenShare()}
              />
            )}
          </>
        )}

        {isTheaterMode && (
          <button
            type="button"
            onClick={onToggleTheaterMode}
            className="hidden items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#18191F] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 lg:inline-flex"
          >
            <PanelRightOpen className="h-4 w-4 text-amber-400" />
            <span>Show Chat &amp; Cams</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleLeaveRoom()}
          aria-label="Leave room"
          className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#18191F] text-xs font-medium text-red-300 transition hover:border-red-500/30 hover:bg-red-500/15 active:scale-[0.98] lg:h-auto lg:border-red-500/30 lg:bg-red-500/15 lg:px-3.5 lg:py-2"
        >
          <PhoneOff className="h-4 w-4 text-red-400" />
          <span className="hidden lg:inline">Leave</span>
        </button>
      </div>
    </div>
  );
}

function FullscreenMessageToast({
  toast,
  onDismiss,
}: {
  toast: IncomingChatToast | null;
  onDismiss: () => void;
}) {
  if (!toast) return null;

  const previewText = !toast.text
    ? toast.hasImage
      ? "Sent an image"
      : ""
    : toast.hasImage
    ? `📷 ${toast.text}`
    : toast.text;

  return (
    <div
      role="status"
      onClick={(e) => {
        e.stopPropagation();
        onDismiss();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      className="absolute right-4 top-16 z-50 flex max-w-[320px] cursor-pointer items-center gap-3 rounded-full border border-white/25 bg-gradient-to-br from-zinc-900/75 via-black/70 to-zinc-950/65 px-3.5 py-2.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.4),inset_0_-1px_1px_rgba(255,255,255,0.12),0_12px_36px_rgba(0,0,0,0.6)] backdrop-blur-2xl backdrop-saturate-150 transition-all duration-300 animate-in fade-in slide-in-from-right-4 sm:max-w-[360px]"
    >
      <UserAvatar
        name={toast.sender}
        avatar={toast.senderAvatar}
        size="md"
        className="!h-9 !w-9 ring-1 ring-white/25"
      />
      <div className="min-w-0 flex-1 pr-1">
        <p className="text-[9.5px] font-semibold uppercase leading-none tracking-[0.14em] text-white/65">
          NEW MESSAGE
        </p>
        <p className="mt-0.5 truncate text-sm font-bold leading-tight text-white">
          {toast.sender}
        </p>
        <p className="truncate text-xs leading-snug text-white/80">
          {previewText}
        </p>
      </div>
    </div>
  );
}

function TheaterContent({
  roomId,
  profile,
  onUpdateProfile,
  isHost,
  hostIdentity = null,
  isLocked = false,
  roomPin = null,
  onPinUpdated,
  hasLiveKit,
  liveKitError,
  onDismissLiveKitError,
  onReportMediaError,
  onlineCount,
  onOnlineCountChange,
  onIdleDisconnect,
  onLeave,
}: TheaterContentProps) {
  const maybeRoom = useMaybeRoomContext();
  const username = profile.displayName;
  const [livekitRoom, setLivekitRoom] = useState<Room | null>(null);
  const supportsScreenShare = useSyncExternalStore(
    () => () => {},
    () =>
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getDisplayMedia === "function",
    () => true
  );
  const [locallyMutedIds, setLocallyMutedIds] = useState<
    Record<string, boolean>
  >({});

  const handleToggleLocalMute = useCallback((identity: string) => {
    setLocallyMutedIds((prev) => ({
      ...prev,
      [identity]: !prev[identity],
    }));
  }, []);

  const [stageMode, setStageMode] = useState<StageMode>("link");
  const [hasActiveScreenShare, setHasActiveScreenShare] = useState(false);
  const [screenZoomMode, setScreenZoomMode] = useState<ScreenZoomMode>("fit");
  const [cinemaScale, setCinemaScale] = useState(1.33);
  const [screenQualityBadge, setScreenQualityBadge] = useState("1080p • 30fps");
  const [localFileSettings, setLocalFileSettings] =
    useState<ScreenShareSettings>(DEFAULT_SCREEN_SHARE_SETTINGS);
  const [localFileBroadcastState, setLocalFileBroadcastState] =
    useState<LocalFileBroadcastState>({
      isBroadcasting: false,
      videoTrack: null,
      audioTrack: null,
      activeCodec: null,
      activeAudioBitrate: null,
      activeRed: null,
      requiresRestart: false,
    });

  useEffect(() => {
    const loaded = loadLocalFileStreamSettings();
    const id = window.setTimeout(() => {
      setLocalFileSettings(loaded);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const handleCycleScreenZoom = useCallback(() => {
    setScreenZoomMode((prev) =>
      prev === "fit" ? "fill" : prev === "fill" ? "cinema" : "fit"
    );
  }, []);
  const [isTheaterMode, setIsTheaterMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>("chat");
  const [isChatExpanded, setIsChatExpanded] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinModalInput, setPinModalInput] = useState("");
  const [pinModalError, setPinModalError] = useState<string | null>(null);
  const [pinModalSaving, setPinModalSaving] = useState(false);
  const [pinToast, setPinToast] = useState<string | null>(null);
  const [isCurrentRoomPinned, setIsCurrentRoomPinned] = useState(false);
  const [isPointerOverUi, setIsPointerOverUi] = useState(false);

  useEffect(() => {
    const syncPinned = () => setIsCurrentRoomPinned(isRoomPinned(roomId));
    queueMicrotask(syncPinned);
    window.addEventListener(PREFERENCES_UPDATED_EVENT, syncPinned);
    return () => {
      window.removeEventListener(PREFERENCES_UPDATED_EVENT, syncPinned);
    };
  }, [roomId]);
  const [fullscreenToast, setFullscreenToast] =
    useState<IncomingChatToast | null>(null);
  const [isFullscreenChatOpen, setIsFullscreenChatOpen] = useState(false);
  const [fullscreenUnreadCount, setFullscreenUnreadCount] = useState(0);
  const [isListenMobileSheetOpen, setIsListenMobileSheetOpen] = useState(false);
  const [listenUnreadCount, setListenUnreadCount] = useState(0);
  const isListenMobileSheetOpenRef = useRef(false);
  const isDesktopRef = useRef(isDesktop);
  const mobileTabRef = useRef<MobileTab>(mobileTab);

  useEffect(() => {
    isListenMobileSheetOpenRef.current = isListenMobileSheetOpen;
  }, [isListenMobileSheetOpen]);
  useEffect(() => {
    isDesktopRef.current = isDesktop;
  }, [isDesktop]);
  useEffect(() => {
    mobileTabRef.current = mobileTab;
  }, [mobileTab]);

  // Cinema control bar state
  const [linkPlaying, setLinkPlaying] = useState(false);
  const [filePlaying, setFilePlaying] = useState(false);
  const [isLinkYouTube, setIsLinkYouTube] = useState(false);
  const [linkTime, setLinkTime] = useState({ current: 0, duration: 0 });
  const [fileTime, setFileTime] = useState({ current: 0, duration: 0 });
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [skipFeedback, setSkipFeedback] = useState<"left" | "right" | null>(
    null
  );
  const [centerFlash, setCenterFlash] = useState<"play" | "pause" | null>(null);

  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const linkPlayerRef = useRef<CinemaPlayerHandle | null>(null);
  const filePlayerRef = useRef<LocalFilePlayerHandle | null>(null);

  const handleChangeLocalFileSettings = useCallback(
    (next: ScreenShareSettings) => {
      setLocalFileSettings(next);
      saveLocalFileStreamSettings(next);
      filePlayerRef.current?.applyStreamSettings(next);
    },
    []
  );

  const handleRestartLocalFileStream = useCallback(() => {
    filePlayerRef.current?.restartStream();
  }, []);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapZoneRef = useRef<"left" | "center" | "right">("center");
  const skipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFullscreenChatOpenRef = useRef(false);
  const isPointerOverUiRef = useRef(false);
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchTimeRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(
    null
  );
  const lastTouchHandledAtRef = useRef<number>(0);
  const stageModeRef = useRef<StageMode>(stageMode);
  const stageChannelRef = useRef<RealtimeChannel | null>(null);
  const isHostRef = useRef(isHost);
  const prevScreenActiveRef = useRef(false);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);
  useEffect(() => {
    stageModeRef.current = stageMode;
  }, [stageMode]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const channel = supabase.channel(`stage-${roomId}`, {
      config: { broadcast: { self: false } },
    });

    channel
      .on("broadcast", { event: "stage-mode" }, ({ payload }) => {
        const mode = (payload as { mode?: StageMode })?.mode;
        if (
          mode === "link" ||
          mode === "screen" ||
          mode === "file" ||
          mode === "listen"
        ) {
          setStageMode(mode);
        }
      })
      .on("broadcast", { event: "stage-mode-request" }, () => {
        if (!isHostRef.current) return;
        void channel.send({
          type: "broadcast",
          event: "stage-mode",
          payload: { mode: stageModeRef.current },
        });
      })
      .subscribe((subStatus) => {
        if (subStatus === "SUBSCRIBED" && !isHostRef.current) {
          void channel.send({
            type: "broadcast",
            event: "stage-mode-request",
            payload: {},
          });
        }
      });

    stageChannelRef.current = channel;
    return () => {
      stageChannelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [roomId]);

  const handleSelectStageMode = useCallback(
    (mode: StageMode) => {
      if (!isHostRef.current) return;
      setStageMode(mode);
      if (stageChannelRef.current) {
        void stageChannelRef.current.send({
          type: "broadcast",
          event: "stage-mode",
          payload: { mode },
        });
      }
    },
    []
  );
  const lastHandledLocalFileSidRef = useRef<string | null>(null);
  const linkTimeRef = useRef(linkTime);
  const fileTimeRef = useRef(fileTime);

  useEffect(() => {
    linkTimeRef.current = linkTime;
  }, [linkTime]);

  useEffect(() => {
    fileTimeRef.current = fileTime;
  }, [fileTime]);

  const isActivePlaying =
    stageMode === "link"
      ? linkPlaying
      : stageMode === "file"
      ? filePlaying
      : hasActiveScreenShare;

  useEffect(() => {
    stageModeRef.current = stageMode;
  }, [stageMode]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    queueMicrotask(update);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;

    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setIsKeyboardOpen(false);
        return;
      }
      const heightDiff = window.innerHeight - vv.height;
      if (heightDiff > 140) {
        setIsKeyboardOpen(true);
      } else if (heightDiff < 100) {
        setIsKeyboardOpen(false);
      }
    };

    vv.addEventListener("resize", handleResize);
    return () => {
      vv.removeEventListener("resize", handleResize);
    };
  }, []);

  useEffect(() => {
    const handleFsChange = () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
      };
      const fs = Boolean(
        document.fullscreenElement || doc.webkitFullscreenElement
      );
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }
      setIsFullscreen(fs);
      setControlsVisible(!fs);
      if (!fs) {
        setFullscreenToast(null);
        setIsFullscreenChatOpen(false);
        setFullscreenUnreadCount(0);
        try {
          screen.orientation?.unlock?.();
        } catch {
          // Ignore orientation unlock errors on unsupported browsers
        }
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    document.addEventListener("webkitfullscreenchange", handleFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFsChange);
      document.removeEventListener("webkitfullscreenchange", handleFsChange);
    };
  }, []);

  const resetControlsTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setControlsVisible(true);
    if (
      isFullscreen &&
      isActivePlaying &&
      !isFullscreenChatOpenRef.current &&
      !isPointerOverUiRef.current
    ) {
      hideTimerRef.current = setTimeout(() => {
        if (isFullscreenChatOpenRef.current || isPointerOverUiRef.current) {
          return;
        }
        setControlsVisible(false);
      }, 3500);
    }
  }, [isFullscreen, isActivePlaying]);

  const scheduleHideControls = useCallback(
    (currentlyPlaying: boolean, delayMs = 3500) => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (isFullscreenChatOpenRef.current || isPointerOverUiRef.current) {
        return;
      }
      if (currentlyPlaying || isFullscreen) {
        hideTimerRef.current = setTimeout(() => {
          if (isFullscreenChatOpenRef.current || isPointerOverUiRef.current) {
            return;
          }
          setControlsVisible(false);
        }, delayMs);
      }
    },
    [isFullscreen]
  );

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      if (skipTimerRef.current) clearTimeout(skipTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (pinToastTimerRef.current) clearTimeout(pinToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const prevOpen = isFullscreenChatOpenRef.current;
    isFullscreenChatOpenRef.current = isFullscreenChatOpen;
    if (isFullscreenChatOpen) {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    } else if (prevOpen && isFullscreen) {
      isPointerOverUiRef.current = false;
      queueMicrotask(() => {
        setIsPointerOverUi(false);
        resetControlsTimer();
      });
    }
  }, [isFullscreenChatOpen, isFullscreen, resetControlsTimer]);

  const handleIncomingMessage = useCallback((msg: IncomingChatToast) => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
    };
    const inFullscreen = Boolean(
      document.fullscreenElement || doc.webkitFullscreenElement
    );
    if (!inFullscreen) {
      if (
        stageModeRef.current === "listen" &&
        !isDesktopRef.current &&
        !(isListenMobileSheetOpenRef.current && mobileTabRef.current === "chat")
      ) {
        setListenUnreadCount((c) => c + 1);
      }
      return;
    }

    if (isFullscreenChatOpenRef.current) return;

    setFullscreenUnreadCount((c) => c + 1);

    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setFullscreenToast(msg);
    toastTimerRef.current = setTimeout(() => {
      setFullscreenToast(null);
    }, 4500);
  }, []);

  const chat = useRoomChat({
    roomId,
    username,
    avatar: profile.avatar,
    isChatVisible: isFullscreen
      ? isFullscreenChatOpen
      : stageMode === "listen" && !isDesktop
      ? isListenMobileSheetOpen && mobileTab === "chat"
      : isDesktop || mobileTab === "chat",
    onOnlineCountChange,
    onIncomingMessage: handleIncomingMessage,
  });

  const [showIdleWarning, setShowIdleWarning] = useState(false);
  const lastActivityRef = useRef<number>(0);
  const isActivePlayingRef = useRef(isActivePlaying);
  const onIdleDisconnectRef = useRef(onIdleDisconnect);

  useEffect(() => {
    lastActivityRef.current = Date.now();
  }, []);

  useEffect(() => {
    isActivePlayingRef.current = isActivePlaying;
    if (isActivePlaying) {
      lastActivityRef.current = Date.now();
      queueMicrotask(() => setShowIdleWarning(false));
    }
  }, [isActivePlaying]);

  useEffect(() => {
    onIdleDisconnectRef.current = onIdleDisconnect;
  }, [onIdleDisconnect]);

  useEffect(() => {
    lastActivityRef.current = Date.now();
    queueMicrotask(() => setShowIdleWarning(false));
  }, [chat.messages.length]);

  useEffect(() => {
    if (!hasLiveKit) return;

    const markActive = () => {
      if (document.visibilityState !== "visible") return;
      lastActivityRef.current = Date.now();
      setShowIdleWarning((prev) => (prev ? false : prev));
    };

    window.addEventListener("pointerdown", markActive, { passive: true });
    window.addEventListener("keydown", markActive);

    const interval = setInterval(() => {
      if (isActivePlayingRef.current) {
        lastActivityRef.current = Date.now();
        setShowIdleWarning((prev) => (prev ? false : prev));
        return;
      }
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs >= 15 * 60 * 1000) {
        onIdleDisconnectRef.current();
      } else if (idleMs >= 13 * 60 * 1000) {
        setShowIdleWarning(true);
      }
    }, 30_000);

    return () => {
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
      clearInterval(interval);
    };
  }, [hasLiveKit]);

  const triggerSkipFeedback = useCallback((side: "left" | "right") => {
    if (skipTimerRef.current) clearTimeout(skipTimerRef.current);
    setSkipFeedback(side);
    skipTimerRef.current = setTimeout(() => {
      setSkipFeedback(null);
    }, 600);
  }, []);

  const triggerCenterFlash = useCallback((type: "play" | "pause") => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setCenterFlash(type);
    flashTimerRef.current = setTimeout(() => {
      setCenterFlash(null);
    }, 500);
  }, []);

  const handleStageActivity = useCallback(
    (
      e?:
        | React.MouseEvent<HTMLDivElement>
        | React.PointerEvent<HTMLDivElement>
    ) => {
      if (e && "pointerType" in e && e.pointerType === "touch") {
        return;
      }
      if (Date.now() - lastTouchTimeRef.current < 800) {
        return;
      }
      if (e && isFullscreen) {
        const prev = lastMousePosRef.current;
        const dx = prev ? Math.abs(e.clientX - prev.x) : 999;
        const dy = prev ? Math.abs(e.clientY - prev.y) : 999;
        lastMousePosRef.current = { x: e.clientX, y: e.clientY };
        if (dx <= 2 && dy <= 2) {
          return;
        }
      }
      resetControlsTimer();
    },
    [isFullscreen, resetControlsTimer]
  );

  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "touch") return;
      lastTouchTimeRef.current = Date.now();
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, input, [role="slider"], [data-fullscreen-ui="true"]'
        )
      ) {
        resetControlsTimer();
        touchStartRef.current = null;
        return;
      }
      touchStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        time: Date.now(),
      };
    },
    [resetControlsTimer]
  );

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "touch") return;
      lastTouchTimeRef.current = Date.now();
      const start = touchStartRef.current;
      touchStartRef.current = null;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, input, [role="slider"], [data-fullscreen-ui="true"]'
        )
      ) {
        resetControlsTimer();
        return;
      }

      if (!start || !isFullscreen) return;
      const dx = Math.abs(e.clientX - start.x);
      const dy = Math.abs(e.clientY - start.y);
      if (dx < 12 && dy < 12) {
        lastTouchHandledAtRef.current = Date.now();
        if (!controlsVisible) {
          resetControlsTimer();
        } else if (!isFullscreenChatOpenRef.current) {
          if (hideTimerRef.current) {
            clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
          }
          isPointerOverUiRef.current = false;
          setIsPointerOverUi(false);
          setControlsVisible(false);
        }
      }
    },
    [isFullscreen, controlsVisible, resetControlsTimer]
  );

  const handleToggleFullscreen = async () => {
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void>;
      };
      const el = stageContainerRef.current as
        | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> })
        | null;

      if (!document.fullscreenElement && !doc.webkitFullscreenElement) {
        if (el?.requestFullscreen) {
          try {
            await el.requestFullscreen({ navigationUI: "hide" });
          } catch {
            await el.requestFullscreen();
          }
        } else if (el?.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        }
        try {
          await (
            screen.orientation as ScreenOrientation & {
              lock?: (orientation: string) => Promise<void>;
            }
          )?.lock?.("landscape");
        } catch {
          // Ignore orientation lock errors on desktop or unsupported browsers
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
      }
    } catch {
      // Ignore fullscreen errors if blocked by browser policy
    }
  };

  const handleScreenStateChange = useCallback(
    (active: boolean, isRemote: boolean) => {
      setHasActiveScreenShare(active);
      if (!prevScreenActiveRef.current && active) {
        if (isRemote || stageModeRef.current !== "file") {
          setStageMode("screen");
        }
      } else if (prevScreenActiveRef.current && !active) {
        if (stageModeRef.current === "screen") {
          setStageMode("link");
        }
      }
      prevScreenActiveRef.current = active;
    },
    []
  );

  // Safely watch livekitRoom for incoming remote local-file-video tracks
  useEffect(() => {
    if (!livekitRoom) {
      lastHandledLocalFileSidRef.current = null;
      return;
    }

    const checkRemoteLocalFile = () => {
      let foundSid: string | null = null;
      for (const p of livekitRoom.remoteParticipants.values()) {
        for (const pub of p.trackPublications.values()) {
          if (pub.trackName === "local-file-video" && pub.trackSid) {
            foundSid = pub.trackSid;
            break;
          }
        }
        if (foundSid) break;
      }

      if (foundSid && foundSid !== lastHandledLocalFileSidRef.current) {
        lastHandledLocalFileSidRef.current = foundSid;
        setStageMode("file");
      } else if (!foundSid && lastHandledLocalFileSidRef.current !== null) {
        lastHandledLocalFileSidRef.current = null;
      }
    };

    const handleRoomEvent = (...args: unknown[]) => {
      const maybeParticipant = args.find(
        (a): a is { isLocal?: boolean } =>
          typeof a === "object" && a !== null && "isLocal" in a
      );
      if (maybeParticipant?.isLocal) return;
      checkRemoteLocalFile();
    };

    checkRemoteLocalFile();

    livekitRoom.on(RoomEvent.TrackSubscribed, handleRoomEvent);
    livekitRoom.on(RoomEvent.TrackUnsubscribed, handleRoomEvent);
    livekitRoom.on(RoomEvent.TrackPublished, handleRoomEvent);
    livekitRoom.on(RoomEvent.TrackUnpublished, handleRoomEvent);
    livekitRoom.on(RoomEvent.ParticipantDisconnected, handleRoomEvent);

    return () => {
      livekitRoom.off(RoomEvent.TrackSubscribed, handleRoomEvent);
      livekitRoom.off(RoomEvent.TrackUnsubscribed, handleRoomEvent);
      livekitRoom.off(RoomEvent.TrackPublished, handleRoomEvent);
      livekitRoom.off(RoomEvent.TrackUnpublished, handleRoomEvent);
      livekitRoom.off(RoomEvent.ParticipantDisconnected, handleRoomEvent);
    };
  }, [livekitRoom]);

  const handleCopyInvite = async () => {
    try {
      const inviteUrl = `${window.location.origin}/room/${roomId}`;
      const textToCopy =
        isLocked && roomPin ? `${inviteUrl}\nPIN: ${roomPin}` : inviteUrl;
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission issues
    }
  };

  const handleCopyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard permission issues
    }
  };

  const showPinConfirmation = useCallback((msg: string) => {
    if (pinToastTimerRef.current) clearTimeout(pinToastTimerRef.current);
    setPinToast(msg);
    pinToastTimerRef.current = setTimeout(() => {
      setPinToast(null);
    }, 3000);
  }, []);

  const handleOpenPinModal = () => {
    setPinModalInput(roomPin ?? "");
    setPinModalError(null);
    setShowPinModal(true);
  };

  const handleSaveRoomPin = async (nextPin: string | null) => {
    if (pinModalSaving) return;
    const cleaned = nextPin === null ? "" : nextPin.trim();
    if (cleaned && !/^[A-Za-z0-9]{4,8}$/.test(cleaned)) {
      setPinModalError("PIN must be 4-8 letters or digits.");
      return;
    }

    setPinModalSaving(true);
    setPinModalError(null);
    try {
      const res = await fetch("/api/livekit", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: roomId,
          pin: cleaned || null,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        isLocked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setPinModalError(data.error ?? "Could not update room PIN.");
        return;
      }

      try {
        if (cleaned) {
          sessionStorage.setItem(`huss_pin_${roomId}`, cleaned);
        } else {
          sessionStorage.removeItem(`huss_pin_${roomId}`);
        }
      } catch {
        // Ignore sessionStorage errors
      }

      onPinUpdated(Boolean(data.isLocked), cleaned || null);
      setShowPinModal(false);
      showPinConfirmation(cleaned ? "4-digit PIN saved" : "Room PIN removed");
    } catch {
      setPinModalError("Failed to update room PIN.");
    } finally {
      setPinModalSaving(false);
    }
  };

  const handleTogglePlay = useCallback(() => {
    if (stageModeRef.current === "link") {
      linkPlayerRef.current?.togglePlay();
    } else if (stageModeRef.current === "file") {
      filePlayerRef.current?.togglePlay();
    }
  }, []);

  const handleSeek = useCallback(
    (seconds: number) => {
      if (stageModeRef.current === "link") {
        linkPlayerRef.current?.seekTo(seconds);
        setLinkTime((prev) => ({ ...prev, current: seconds }));
      } else if (stageModeRef.current === "file") {
        filePlayerRef.current?.seekTo(seconds);
        setFileTime((prev) => ({ ...prev, current: seconds }));
      }
    },
    []
  );

  const handleSkip = useCallback(
    (deltaSeconds: number) => {
      if (!isHost) return;
      const mode = stageModeRef.current;
      if (mode !== "link" && mode !== "file") return;

      const active = mode === "file" ? fileTimeRef.current : linkTimeRef.current;
      const target = Math.max(
        0,
        active.duration > 0
          ? Math.min(active.duration, active.current + deltaSeconds)
          : active.current + deltaSeconds
      );
      handleSeek(target);
    },
    [isHost, handleSeek]
  );

  const handleStageClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const isVideoSurface =
        target?.tagName === "VIDEO" ||
        Boolean(target?.closest('[data-video-surface="true"]'));
      if (!isVideoSurface) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const zone: "left" | "center" | "right" =
        relX < 0.35 ? "left" : relX > 0.65 ? "right" : "center";

      const canControlPlayback =
        stageModeRef.current === "file" ||
        (stageModeRef.current === "link" && !isLinkYouTube);

      const runSingleTap = () => {
        if (isFullscreen) {
          if (Date.now() - lastTouchHandledAtRef.current < 350) {
            if (zone === "center" && canControlPlayback && controlsVisible) {
              handleTogglePlay();
              triggerCenterFlash(isActivePlaying ? "pause" : "play");
            }
            return;
          }
          if (!controlsVisible) {
            resetControlsTimer();
          } else if (zone === "center" && canControlPlayback) {
            handleTogglePlay();
            triggerCenterFlash(isActivePlaying ? "pause" : "play");
            resetControlsTimer();
          } else if (!isFullscreenChatOpenRef.current) {
            if (hideTimerRef.current) {
              clearTimeout(hideTimerRef.current);
              hideTimerRef.current = null;
            }
            setControlsVisible(false);
          }
        } else if (canControlPlayback) {
          handleTogglePlay();
          triggerCenterFlash(isActivePlaying ? "pause" : "play");
        }
      };

      // Guests cannot double-tap skip, so handle single tap immediately
      if (!isHost || !canControlPlayback) {
        runSingleTap();
        return;
      }

      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
        const effectiveZone =
          zone !== "center" ? zone : lastTapZoneRef.current;
        if (effectiveZone === "left") {
          handleSkip(-10);
          triggerSkipFeedback("left");
        } else if (effectiveZone === "right") {
          handleSkip(10);
          triggerSkipFeedback("right");
        }
        return;
      }

      lastTapZoneRef.current = zone;
      tapTimerRef.current = setTimeout(() => {
        tapTimerRef.current = null;
        runSingleTap();
      }, 240);
    },
    [
      isHost,
      isLinkYouTube,
      isFullscreen,
      controlsVisible,
      isActivePlaying,
      handleTogglePlay,
      handleSkip,
      triggerCenterFlash,
      triggerSkipFeedback,
      resetControlsTimer,
    ]
  );

  useEffect(() => {
    if (!isHost) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        isTypingInInput(e.target) ||
        isTypingInInput(document.activeElement)
      ) {
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSkip(-10);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSkip(10);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isHost, handleSkip]);

  const handleLinkTimeUpdate = useCallback(
    (current: number, duration: number) => {
      setLinkTime({ current, duration });
    },
    []
  );

  const handleFileTimeUpdate = useCallback(
    (current: number, duration: number) => {
      setFileTime({ current, duration });
    },
    []
  );

  const handleVolumeChange = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setVolume(clamped);
    if (clamped > 0 && muted) {
      setMuted(false);
      linkPlayerRef.current?.setMuted(false);
      filePlayerRef.current?.setMuted(false);
    }
    linkPlayerRef.current?.setVolume(clamped);
    filePlayerRef.current?.setVolume(clamped);
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    linkPlayerRef.current?.setMuted(nextMuted);
    filePlayerRef.current?.setMuted(nextMuted);
  };

  const handleProfileSave = useCallback(
    (next: UserProfile) => {
      onUpdateProfile(next);
      setShowProfileModal(false);
      if (maybeRoom && maybeRoom.state === ConnectionState.Connected) {
        void maybeRoom.localParticipant
          .setMetadata(
            JSON.stringify({
              avatar: next.avatar,
              displayName: next.displayName,
            })
          )
          .catch(() => {});
      }
    },
    [maybeRoom, onUpdateProfile]
  );

  const effectiveChatExpanded = isChatExpanded || isKeyboardOpen;

  const showOverlayBar = isFullscreen
    ? controlsVisible
    : controlsVisible || !isActivePlaying;

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0B0A09] text-zinc-100">
      {hasLiveKit && (
        <>
          <LiveKitRoomBridge onRoomChange={setLivekitRoom} />
          <RoomAudioRenderer />
          <ScreenShareWatcher onScreenStateChange={handleScreenStateChange} />
          <ScreenShareAudioController volume={volume} muted={muted} />
          <LocalVoiceMuteController locallyMutedIds={locallyMutedIds} />
        </>
      )}

      {/* Desktop Grouped Pill Header */}
      <header className="hidden shrink-0 items-center justify-between gap-4 px-4 pt-3 lg:flex">
        {/* Left unified pill container */}
        <div className="flex items-center gap-3 rounded-xl border border-white/[0.08] bg-[#141417] px-3 py-1.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 font-heading text-lg font-extrabold tracking-tight text-white transition hover:opacity-80"
          >
            <span className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_#f59e0b]" />
            <span>
              huss<span className="text-amber-500">.</span>
            </span>
          </Link>

          <div className="h-4 w-px bg-white/[0.08]" />

          <button
            type="button"
            onClick={() => void handleCopyRoomCode()}
            title="Click to copy room code"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1C1D22] px-2.5 py-1 font-mono text-xs font-semibold tracking-wider text-zinc-200 transition hover:bg-[#25262E]"
          >
            <span>{roomId}</span>
            {copiedCode ? (
              <Check className="h-3 w-3 text-amber-400" />
            ) : (
              <Copy className="h-3 w-3 text-zinc-500" />
            )}
          </button>

          <span
            title="Online members"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1C1D22] px-2.5 py-1 text-xs font-medium text-zinc-300"
          >
            <Users className="h-3.5 w-3.5 text-amber-400" />
            {onlineCount}
          </span>
        </div>

        {/* Center unified pill container */}
        {isHost ? (
          <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#141417] p-1">
            <button
              type="button"
              onClick={() => handleSelectStageMode("link")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition ${
                stageMode === "link"
                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              <span>Link Sync</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectStageMode("screen")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition ${
                stageMode === "screen"
                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>Screen Share</span>
              {hasActiveScreenShare && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse"
                  title="Screen share active"
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => handleSelectStageMode("file")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition ${
                stageMode === "file"
                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <FileVideo className="h-3.5 w-3.5" />
              <span>Local File</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectStageMode("listen")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition ${
                stageMode === "listen"
                  ? "bg-white font-semibold text-zinc-950 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Headphones className="h-3.5 w-3.5" />
              <span>Listen Together</span>
            </button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#141417] px-3 py-1.5 text-xs font-medium text-zinc-200">
            {stageMode === "link" ? (
              <Film className="h-3.5 w-3.5 text-amber-400" />
            ) : stageMode === "screen" ? (
              <Monitor className="h-3.5 w-3.5 text-amber-400" />
            ) : stageMode === "listen" ? (
              <Headphones className="h-3.5 w-3.5 text-rose-400" />
            ) : (
              <FileVideo className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span>
              {stageMode === "link"
                ? "Link Sync"
                : stageMode === "screen"
                ? "Screen Share"
                : stageMode === "listen"
                ? "Listen Together"
                : "Local File"}
            </span>
            {stageMode === "screen" && hasActiveScreenShare && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            )}
          </div>
        )}

        {/* Right unified pill container */}
        <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#141417] p-1.5">
          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            title="Edit profile, pinned rooms & theme"
            aria-label="Edit profile"
            className="flex items-center gap-1.5 rounded-lg bg-[#1D1E24] px-2 py-1 text-xs font-medium text-zinc-200 transition hover:bg-[#25262E]"
          >
            <div className="relative">
              <UserAvatar
                name={username}
                avatar={profile.avatar}
                size="sm"
                className="!h-5 !w-5 !text-[9px] ring-1 ring-amber-500/70"
              />
              {isCurrentRoomPinned && (
                <span
                  title="Room pinned"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-[#141417] bg-amber-400"
                />
              )}
            </div>
            <span className="max-w-[80px] truncate">{username}</span>
          </button>

          <button
            type="button"
            onClick={() => setIsTheaterMode((prev) => !prev)}
            title={isTheaterMode ? "Exit Theater Mode" : "Expand Theater Mode"}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              isTheaterMode
                ? "bg-amber-500/20 text-amber-200"
                : "bg-[#1D1E24] text-zinc-200 hover:bg-[#25262E]"
            }`}
          >
            {isTheaterMode ? (
              <PanelRightOpen className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <PanelRightClose className="h-3.5 w-3.5 text-zinc-400" />
            )}
            <span>Theater</span>
          </button>

          {isHost && (
            <button
              type="button"
              onClick={handleOpenPinModal}
              title={isLocked ? "Manage Room PIN" : "Set Room PIN"}
              aria-label="Room PIN"
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                isLocked
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                  : "border-white/10 bg-[#1D1E24] text-zinc-300 hover:bg-[#25262E]"
              }`}
            >
              {isLocked ? (
                <Lock className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Unlock className="h-3.5 w-3.5 text-zinc-400" />
              )}
              <span>PIN</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyInvite}
            className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>Copied</span>
              </>
            ) : (
              <>
                {isLocked && roomPin ? (
                  <Lock className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Invite</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Mobile 2-Row Header */}
      <header className="flex shrink-0 flex-col gap-1.5 bg-[#0E0E11] px-3 pb-1.5 pt-2 lg:hidden">
        {/* Top Row: • huss. left + Marquee Amber Invite top-right */}
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 font-heading text-lg font-extrabold tracking-tight text-white"
          >
            <span className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_#f59e0b]" />
            <span>
              huss<span className="text-amber-500">.</span>
            </span>
          </Link>

          <div className="flex items-center gap-1.5">
            {isHost && (
              <button
                type="button"
                onClick={handleOpenPinModal}
                title={isLocked ? "Manage Room PIN" : "Set Room PIN"}
                aria-label="Room PIN"
                className={`inline-flex shrink-0 items-center justify-center rounded-xl border p-1.5 text-xs transition ${
                  isLocked
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    : "border-white/10 bg-[#141417] text-zinc-400"
                }`}
              >
                {isLocked ? (
                  <Lock className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Unlock className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyInvite}
              title="Copy Invite Link"
              aria-label="Copy Invite Link"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  {isLocked && roomPin ? (
                    <Lock className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>Invite</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Second Row: 3-column centered layout (hidden when chat/keyboard expanded on mobile) */}
        <div
          className={
            effectiveChatExpanded
              ? "hidden"
              : "grid grid-cols-[1fr_auto_1fr] items-center gap-2"
          }
        >
          <div className="flex items-center gap-1 justify-self-start rounded-xl border border-white/[0.08] bg-[#141417] p-0.5">
            <button
              type="button"
              onClick={() => void handleCopyRoomCode()}
              title="Click to copy room code"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-[11px] font-semibold tracking-wider text-zinc-200"
            >
              <span>{roomId}</span>
              {copiedCode && <Check className="h-3 w-3 text-amber-400" />}
            </button>
            <span className="inline-flex items-center gap-1 rounded-lg bg-[#1C1D22] px-2 py-1 text-[11px] font-medium text-zinc-300">
              <Users className="h-3 w-3 text-amber-400" />
              {onlineCount}
            </span>
          </div>

          {isHost ? (
            <div className="flex items-center gap-0.5 justify-self-center rounded-xl border border-white/[0.08] bg-[#141417] p-0.5">
              <button
                type="button"
                onClick={() => handleSelectStageMode("link")}
                aria-label="Link Sync"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  stageMode === "link"
                    ? "bg-white text-zinc-950"
                    : "text-zinc-400"
                }`}
              >
                <Film className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleSelectStageMode("screen")}
                aria-label="Screen Share"
                className={`relative flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  stageMode === "screen"
                    ? "bg-white text-zinc-950"
                    : "text-zinc-400"
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                {hasActiveScreenShare && (
                  <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSelectStageMode("file")}
                aria-label="Local File"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  stageMode === "file"
                    ? "bg-white text-zinc-950"
                    : "text-zinc-400"
                }`}
              >
                <FileVideo className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleSelectStageMode("listen")}
                aria-label="Listen Together"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                  stageMode === "listen"
                    ? "bg-white text-zinc-950"
                    : "text-zinc-400"
                }`}
              >
                <Headphones className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 justify-self-center rounded-xl border border-white/[0.08] bg-[#141417] px-2.5 py-1 text-[11px] font-medium text-zinc-200">
              {stageMode === "link" ? (
                <Film className="h-3 w-3 text-amber-400" />
              ) : stageMode === "screen" ? (
                <Monitor className="h-3 w-3 text-amber-400" />
              ) : stageMode === "listen" ? (
                <Headphones className="h-3 w-3 text-rose-400" />
              ) : (
                <FileVideo className="h-3 w-3 text-amber-400" />
              )}
              <span>
                {stageMode === "link"
                  ? "Link Sync"
                  : stageMode === "screen"
                  ? "Screen Share"
                  : stageMode === "listen"
                  ? "Listen"
                  : "Local File"}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            title="Edit profile, pinned rooms & theme"
            aria-label="Edit profile"
            className="relative justify-self-end rounded-full p-0.5 transition hover:ring-2 hover:ring-amber-500/60"
          >
            <UserAvatar
              name={username}
              avatar={profile.avatar}
              size="sm"
              className="!h-8 !w-8 ring-2 ring-amber-500/60"
            />
            {isCurrentRoomPinned && (
              <span
                title="Room pinned"
                className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#0E0E11] bg-amber-400"
              />
            )}
          </button>
        </div>
      </header>

      {/* Main Theater Body */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:gap-4 lg:p-4">
        {/* Stage Column */}
        <div
          className={`flex flex-col bg-[#0B0A09] lg:min-h-0 lg:flex-1 ${
            stageMode === "listen" ? "min-h-0 flex-1" : "shrink-0"
          } ${isTheaterMode ? "lg:w-full" : "lg:w-3/4"}`}
        >
          {liveKitError && (
            <div className="mb-0 flex items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200 lg:mb-2 lg:rounded-xl lg:border">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{liveKitError}</span>
              </div>
              <button
                type="button"
                onClick={onDismissLiveKitError}
                aria-label="Dismiss warning"
                className="rounded p-0.5 text-amber-300 hover:bg-amber-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {showIdleWarning && (
            <div className="mb-0 flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-1.5 text-xs text-amber-100 lg:mb-2 lg:rounded-xl lg:border">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Idle for 13m — disconnecting in 2m to save room bandwidth
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    lastActivityRef.current = Date.now();
                    setShowIdleWarning(false);
                  }}
                  className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-400"
                >
                  Stay Connected
                </button>
                <button
                  type="button"
                  onClick={() => setShowIdleWarning(false)}
                  aria-label="Dismiss idle warning"
                  className="rounded p-0.5 text-amber-300 hover:bg-amber-500/20"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Relative wrapper for Desktop Ambient Amber Backlight Halo */}
          <div
            className={`relative ${
              isFullscreen
                ? "h-full w-full"
                : stageMode === "listen"
                ? "min-h-0 w-full flex-1 lg:h-full"
                : "h-auto w-full lg:h-full lg:min-h-0 lg:flex-1"
            }`}
          >
            {/* Visible warm amber radial backlight halo behind rounded desktop stage */}
            {!isFullscreen && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-4 hidden rounded-3xl bg-[radial-gradient(ellipse_at_center,rgba(245,158,11,0.22)_0%,rgba(245,158,11,0.06)_50%,transparent_75%)] blur-2xl lg:block"
              />
            )}

            {/* Cinema Stage Container */}
            <div
              ref={stageContainerRef}
              data-fullscreen={isFullscreen ? "true" : "false"}
              onTouchStartCapture={() => {
                lastTouchTimeRef.current = Date.now();
              }}
              onPointerDownCapture={(e) => {
                if (e.pointerType === "touch") {
                  lastTouchTimeRef.current = Date.now();
                }
              }}
              onPointerDown={handleStagePointerDown}
              onPointerUp={handleStagePointerUp}
              onPointerMove={handleStageActivity}
              onMouseMove={handleStageActivity}
              onMouseEnter={() => handleStageActivity()}
              onClick={handleStageClick}
              className={`huss-stage-fullscreen relative touch-manipulation overflow-hidden transition-all duration-200 ${
                isFullscreen
                  ? `h-full w-full bg-black ${
                      isActivePlaying &&
                      !controlsVisible &&
                      !isFullscreenChatOpen &&
                      !isPointerOverUi
                        ? "cursor-none"
                        : "cursor-auto"
                    }`
                  : stageMode === "listen"
                  ? "h-full w-full bg-[#0d0d11] lg:rounded-2xl lg:border lg:border-white/[0.08] lg:shadow-[0_0_80px_-15px_rgba(245,158,11,0.25)]"
                  : effectiveChatExpanded
                  ? "max-h-[128px] w-full bg-[#050507] lg:h-full lg:max-h-none lg:rounded-2xl lg:border lg:border-white/[0.08] lg:shadow-[0_0_80px_-15px_rgba(245,158,11,0.25)]"
                  : "h-auto w-full bg-[#050507] lg:h-full lg:rounded-2xl lg:border lg:border-white/[0.08] lg:shadow-[0_0_80px_-15px_rgba(245,158,11,0.25)]"
              }`}
            >

            <div
              className={
                stageMode === "link"
                  ? `relative z-10 w-full ${isFullscreen ? "h-full" : "lg:h-full"}`
                  : "hidden"
              }
            >
              <SyncedPlayer
                ref={linkPlayerRef}
                roomId={roomId}
                username={username}
                isHost={isHost}
                isFullscreen={isFullscreen}
                showCenterControls={
                  isFullscreen && showOverlayBar && !isLinkYouTube
                }
                centerFlash={centerFlash}
                onCenterTogglePlay={() => {
                  handleTogglePlay();
                  scheduleHideControls(isActivePlaying, 3000);
                }}
                onPlayingChange={setLinkPlaying}
                onTimeUpdate={handleLinkTimeUpdate}
                onMediaTypeChange={setIsLinkYouTube}
              />
            </div>

            {stageMode === "screen" && (
              <div
                className={`relative z-10 w-full ${
                  isFullscreen ? "huss-fs-fill-wrap h-full" : "lg:h-full"
                }`}
              >
                {hasLiveKit ? (
                  <ScreenShareStage
                    isFullscreen={isFullscreen}
                    supportsScreenShare={supportsScreenShare}
                    onSwitchMode={isHost ? handleSelectStageMode : undefined}
                    isHost={isHost}
                    zoomMode={isFullscreen ? screenZoomMode : "fit"}
                    cinemaScale={cinemaScale}
                    onCycleZoom={handleCycleScreenZoom}
                    fallbackBadgeLabel={screenQualityBadge}
                  />
                ) : (
                  <ScreenShareStage
                    onStartHint
                    isFullscreen={isFullscreen}
                    supportsScreenShare={supportsScreenShare}
                    onSwitchMode={isHost ? handleSelectStageMode : undefined}
                    isHost={isHost}
                    zoomMode={isFullscreen ? screenZoomMode : "fit"}
                    cinemaScale={cinemaScale}
                    onCycleZoom={handleCycleScreenZoom}
                    fallbackBadgeLabel={screenQualityBadge}
                  />
                )}
              </div>
            )}

            <div
              className={
                stageMode === "file"
                  ? `relative z-10 w-full ${
                      isFullscreen ? "huss-fs-fill-wrap h-full" : "lg:h-full"
                    }`
                  : "hidden"
              }
            >
              <LocalFilePlayer
                ref={filePlayerRef}
                roomId={roomId}
                username={username}
                room={livekitRoom}
                isHost={isHost}
                isActiveMode={stageMode === "file"}
                isFullscreen={isFullscreen}
                showCenterControls={isFullscreen && showOverlayBar && isHost}
                centerFlash={centerFlash}
                streamSettings={localFileSettings}
                zoomMode={isFullscreen ? screenZoomMode : "fit"}
                cinemaScale={cinemaScale}
                qualityBadgeLabel={formatQualityBadgeLabel(
                  localFileSettings.resolution,
                  localFileSettings.fps
                )}
                onCycleZoom={handleCycleScreenZoom}
                onBroadcastStateChange={setLocalFileBroadcastState}
                onCenterTogglePlay={() => {
                  handleTogglePlay();
                  scheduleHideControls(isActivePlaying, 3000);
                }}
                onPlayingChange={setFilePlaying}
                onTimeUpdate={handleFileTimeUpdate}
              />
            </div>

            {stageMode === "listen" && (
              <div className="relative z-10 h-full min-h-0 w-full">
                <ListenTogetherPlayer
                  roomId={roomId}
                  username={username}
                  room={livekitRoom}
                  isHost={isHost}
                  hostIdentity={hostIdentity}
                  isActiveMode={stageMode === "listen"}
                  onCopyCode={() => void handleCopyRoomCode()}
                  onCopyLink={() => void handleCopyInvite()}
                  copiedCode={copiedCode}
                  copiedLink={copied}
                />

                {/* Mobile Floating Dark-Glass Chat Button (opens the existing RoomChat sheet) */}
                {!isFullscreen && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileTab("chat");
                      setListenUnreadCount(0);
                      setIsListenMobileSheetOpen(true);
                    }}
                    aria-label="Open room chat"
                    className="absolute bottom-3 right-3 z-40 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-zinc-950/75 px-3.5 py-2 text-xs font-medium text-white shadow-[0_10px_30px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl transition hover:bg-zinc-900/90 active:scale-95 lg:hidden"
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-rose-400" />
                    <span>Chat</span>
                    {listenUnreadCount > 0 && (
                      <span className="ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                        {listenUnreadCount > 99 ? "99+" : listenUnreadCount}
                      </span>
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Darker Liquid Glass Fullscreen Message Notification Bubble */}
            {isFullscreen && !isFullscreenChatOpen && (
              <FullscreenMessageToast
                toast={fullscreenToast}
                onDismiss={() => {
                  if (toastTimerRef.current) {
                    clearTimeout(toastTimerRef.current);
                  }
                  setFullscreenToast(null);
                  setFullscreenUnreadCount(0);
                  setIsFullscreenChatOpen(true);
                }}
              />
            )}

            {/* Fullscreen Liquid-Glass Open Chat Pill & Mini Chat Overlay */}
            <FullscreenChatOverlay
              isFullscreen={isFullscreen}
              isOpen={isFullscreenChatOpen}
              showTogglePill={showOverlayBar}
              unreadCount={fullscreenUnreadCount}
              username={username}
              avatar={profile.avatar}
              chat={chat}
              onOpen={() => {
                if (toastTimerRef.current) {
                  clearTimeout(toastTimerRef.current);
                }
                setFullscreenToast(null);
                setFullscreenUnreadCount(0);
                setIsFullscreenChatOpen(true);
              }}
              onClose={() => {
                isPointerOverUiRef.current = false;
                setIsPointerOverUi(false);
                setIsFullscreenChatOpen(false);
                resetControlsTimer();
              }}
              onPointerHoverChange={(hovering) => {
                if (
                  hovering &&
                  (Date.now() - lastTouchTimeRef.current < 800 ||
                    (typeof window !== "undefined" &&
                      window.matchMedia("(pointer: coarse)").matches))
                ) {
                  return;
                }
                isPointerOverUiRef.current = hovering;
                setIsPointerOverUi(hovering);
                if (hovering) {
                  if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
                  setControlsVisible(true);
                } else if (isFullscreen) {
                  resetControlsTimer();
                }
              }}
            />

            {/* Host Double-Tap -10s / +10s Visual Feedback */}
            {skipFeedback === "left" && (
              <div className="pointer-events-none absolute inset-y-0 left-0 z-30 flex w-[35%] items-center justify-center bg-gradient-to-r from-amber-500/15 to-transparent">
                <div className="flex items-center gap-1.5 rounded-full border border-white/15 bg-[#14151A]/90 px-3.5 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-md">
                  <RotateCcw className="h-4 w-4 text-amber-400" />
                  <span>-10s</span>
                </div>
              </div>
            )}

            {skipFeedback === "right" && (
              <div className="pointer-events-none absolute inset-y-0 right-0 z-30 flex w-[35%] items-center justify-center bg-gradient-to-l from-amber-500/15 to-transparent">
                <div className="flex items-center gap-1.5 rounded-full border border-white/15 bg-[#14151A]/90 px-3.5 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-md">
                  <span>+10s</span>
                  <RotateCw className="h-4 w-4 text-amber-400" />
                </div>
              </div>
            )}

            {/* YouTube Mode & Listen Together: rely on native/built-in controls */}
            {(stageMode === "link" && isLinkYouTube) ||
            stageMode === "listen" ? null : (
              /* Auto-hiding Glassmorphic Cinema Control Bar (Desktop, and all screens in Fullscreen) */
              <div
                data-fullscreen-ui="true"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isFullscreen) {
                    resetControlsTimer();
                  }
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (isFullscreen) {
                    resetControlsTimer();
                  }
                }}
                onMouseEnter={() => {
                  if (
                    Date.now() - lastTouchTimeRef.current < 800 ||
                    (typeof window !== "undefined" &&
                      window.matchMedia("(pointer: coarse)").matches)
                  ) {
                    return;
                  }
                  isPointerOverUiRef.current = true;
                  setIsPointerOverUi(true);
                  if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
                  setControlsVisible(true);
                }}
                onMouseLeave={() => {
                  isPointerOverUiRef.current = false;
                  setIsPointerOverUi(false);
                  if (isFullscreen) {
                    resetControlsTimer();
                  } else {
                    scheduleHideControls(isActivePlaying, 2500);
                  }
                }}
                style={
                  isFullscreen
                    ? {
                        bottom: "max(0.75rem, env(safe-area-inset-bottom))",
                        maxWidth:
                          "calc(100vw - env(safe-area-inset-left) - env(safe-area-inset-right) - 1.5rem)",
                      }
                    : undefined
                }
                className={`absolute bottom-3 left-1/2 z-30 w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 cursor-auto touch-manipulation items-center gap-3 rounded-2xl border border-white/15 bg-[#1A1815]/80 px-4 py-2.5 shadow-[0_12px_40px_rgba(0,0,0,0.65)] backdrop-blur-xl transition-opacity duration-150 ${
                  isFullscreen ? "flex" : "hidden lg:flex"
                } ${
                  showOverlayBar
                    ? "opacity-100"
                    : "pointer-events-none opacity-0"
                } ${stageMode === "screen" ? "!w-auto" : ""}`}
              >
                {(stageMode === "screen" || stageMode === "file") &&
                  isFullscreen && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <div className="flex items-center rounded-lg border border-white/10 bg-black/40 p-0.5">
                      {(
                        [
                          { id: "fit", label: "Fit" },
                          { id: "fill", label: "Fill" },
                          { id: "cinema", label: "Cinema" },
                        ] as { id: ScreenZoomMode; label: string }[]
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            setScreenZoomMode(mode.id);
                            resetControlsTimer();
                          }}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold transition ${
                            screenZoomMode === mode.id
                              ? "bg-[var(--huss-accent)] text-[var(--huss-accent-fg)]"
                              : "text-zinc-300 hover:text-white"
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                    {screenZoomMode === "cinema" && (
                      <div className="flex items-center gap-1.5 pl-1">
                        <input
                          type="range"
                          min={1}
                          max={1.5}
                          step={0.01}
                          value={cinemaScale}
                          onChange={(e) => {
                            setCinemaScale(Number(e.target.value));
                            resetControlsTimer();
                          }}
                          aria-label="Cinema zoom level"
                          className="h-1 w-16 cursor-pointer accent-amber-400"
                        />
                        <span className="font-mono text-[10px] tabular-nums text-zinc-300">
                          {cinemaScale.toFixed(2)}x
                        </span>
                      </div>
                    )}
                    <div className="h-4 w-px shrink-0 bg-white/15" />
                  </div>
                )}
                {stageMode !== "screen" && (
                  <>
                    {isHost && (
                      <button
                        type="button"
                        onClick={handleTogglePlay}
                        title={isActivePlaying ? "Pause" : "Play"}
                        aria-label={isActivePlaying ? "Pause" : "Play"}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
                      >
                        {isActivePlaying ? (
                          <Pause className="h-4 w-4 fill-current" />
                        ) : (
                          <Play className="h-4 w-4 translate-x-[1.5px] fill-current" />
                        )}
                      </button>
                    )}

                    {isHost && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleSkip(-10)}
                          title="Skip back 10s (ArrowLeft)"
                          aria-label="Skip back 10 seconds"
                          className="flex h-7 items-center gap-0.5 rounded-full bg-white/10 px-2 text-[10px] font-semibold text-zinc-100 transition hover:bg-white/20"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>10</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSkip(10)}
                          title="Skip forward 10s (ArrowRight)"
                          aria-label="Skip forward 10 seconds"
                          className="flex h-7 items-center gap-0.5 rounded-full bg-white/10 px-2 text-[10px] font-semibold text-zinc-100 transition hover:bg-white/20"
                        >
                          <RotateCw className="h-3 w-3" />
                          <span>10</span>
                        </button>
                      </div>
                    )}

                    {/* Stacked Seekbar + Timestamp */}
                    {(() => {
                      const activeTime =
                        stageMode === "file" ? fileTime : linkTime;
                      const pct =
                        activeTime.duration > 0
                          ? Math.min(
                              100,
                              Math.max(
                                0,
                                (activeTime.current / activeTime.duration) * 100
                              )
                            )
                          : 0;
                      return (
                        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
                          <input
                            type="range"
                            min={0}
                            max={activeTime.duration || 0}
                            step={0.5}
                            value={Math.min(
                              activeTime.current,
                              activeTime.duration || 0
                            )}
                            disabled={!activeTime.duration || !isHost}
                            onChange={(e) => {
                              handleSeek(Number(e.target.value));
                              if (isFullscreen) {
                                scheduleHideControls(isActivePlaying, 3000);
                              }
                            }}
                            style={{
                              background: `linear-gradient(to right, #f59e0b ${pct}%, #3f3f46 ${pct}%)`,
                            }}
                            aria-label="Seek video"
                            className="huss-seekbar w-full cursor-pointer disabled:cursor-default disabled:opacity-40"
                          />
                          <span className="font-mono text-[10px] leading-none tabular-nums text-zinc-300">
                            {formatDuration(activeTime.current)} /{" "}
                            {formatDuration(activeTime.duration)}
                          </span>
                        </div>
                      );
                    })()}
                  </>
                )}

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    title={muted || volume === 0 ? "Unmute" : "Mute"}
                    aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10"
                  >
                    {muted || volume === 0 ? (
                      <VolumeX className="h-4 w-4 text-zinc-400" />
                    ) : (
                      <Volume2 className="h-4 w-4 text-white" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : Math.round(volume * 100)}
                    onChange={(e) => {
                      handleVolumeChange(Number(e.target.value) / 100);
                      if (isFullscreen) {
                        scheduleHideControls(isActivePlaying, 3000);
                      }
                    }}
                    aria-label="Volume"
                    className="hidden h-1 w-16 cursor-pointer accent-white sm:block"
                  />
                </div>

                <div className="h-4 w-px shrink-0 bg-white/15" />

                <button
                  type="button"
                  onClick={() => void handleToggleFullscreen()}
                  title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4 text-amber-400" />
                  ) : (
                    <Maximize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}
            </div>
          </div>

          {/* Mobile Docked Video Controls (directly below video, above MediaControlBar) */}
          {!(stageMode === "link" && isLinkYouTube) &&
            stageMode !== "listen" && (
            <div className="flex w-full shrink-0 items-center gap-2 border-y border-white/[0.06] bg-[#141418] px-3 py-1.5 lg:hidden">
              {stageMode !== "screen" ? (
                <>
                  {isHost && (
                    <button
                      type="button"
                      onClick={handleTogglePlay}
                      title={isActivePlaying ? "Pause" : "Play"}
                      aria-label={isActivePlaying ? "Pause" : "Play"}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-zinc-100 transition hover:bg-white/20"
                    >
                      {isActivePlaying ? (
                        <Pause className="h-4 w-4 fill-current" />
                      ) : (
                        <Play className="h-4 w-4 translate-x-[1.5px] fill-current" />
                      )}
                    </button>
                  )}

                  {isHost && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleSkip(-10)}
                        title="Skip back 10s"
                        aria-label="Skip back 10 seconds"
                        className="flex h-7 items-center gap-0.5 rounded-full bg-white/10 px-1.5 text-[10px] font-semibold text-zinc-200 transition hover:bg-white/20"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>10</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSkip(10)}
                        title="Skip forward 10s"
                        aria-label="Skip forward 10 seconds"
                        className="flex h-7 items-center gap-0.5 rounded-full bg-white/10 px-1.5 text-[10px] font-semibold text-zinc-200 transition hover:bg-white/20"
                      >
                        <RotateCw className="h-3 w-3" />
                        <span>10</span>
                      </button>
                    </div>
                  )}

                  {(() => {
                    const activeTime =
                      stageMode === "file" ? fileTime : linkTime;
                    const pct =
                      activeTime.duration > 0
                        ? Math.min(
                            100,
                            Math.max(
                              0,
                              (activeTime.current / activeTime.duration) * 100
                            )
                          )
                        : 0;
                    return (
                      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
                        <input
                          type="range"
                          min={0}
                          max={activeTime.duration || 0}
                          step={0.5}
                          value={Math.min(
                            activeTime.current,
                            activeTime.duration || 0
                          )}
                          disabled={!activeTime.duration || !isHost}
                          onChange={(e) => handleSeek(Number(e.target.value))}
                          style={{
                            background: `linear-gradient(to right, #f59e0b ${pct}%, #3f3f46 ${pct}%)`,
                          }}
                          aria-label="Seek video"
                          className="huss-seekbar w-full cursor-pointer disabled:cursor-default disabled:opacity-40"
                        />
                        <span className="font-mono text-[10px] leading-none tabular-nums text-zinc-300">
                          {formatDuration(activeTime.current)} /{" "}
                          {formatDuration(activeTime.duration)}
                        </span>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <span className="flex-1 text-[11px] font-medium text-zinc-400">
                  Live Screen Stream
                </span>
              )}

              <button
                type="button"
                onClick={handleToggleMute}
                title={muted || volume === 0 ? "Unmute" : "Mute"}
                aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4 text-zinc-400" />
                ) : (
                  <Volume2 className="h-4 w-4 text-white" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-200 transition hover:bg-white/10"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-4 w-4 text-amber-400" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </button>
            </div>
          )}

          {/* Bottom Media Control Bar (hidden on mobile when chat/keyboard is expanded) */}
          <div
            className={`shrink-0 bg-[#0B0A09] lg:mt-3 lg:block lg:rounded-2xl lg:border lg:border-white/[0.08] lg:bg-[#121317] lg:px-4 lg:py-2 ${
              effectiveChatExpanded ? "hidden" : "block"
            }`}
          >
            {hasLiveKit ? (
              <MediaControlBar
                isHost={isHost}
                stageMode={stageMode}
                onLeave={onLeave}
                isTheaterMode={isTheaterMode}
                onToggleTheaterMode={() => setIsTheaterMode((prev) => !prev)}
                supportsScreenShare={supportsScreenShare}
                onReportError={onReportMediaError}
                onScreenQualityLabelChange={setScreenQualityBadge}
                localFileSettings={localFileSettings}
                localFileBroadcastState={localFileBroadcastState}
                onChangeLocalFileSettings={handleChangeLocalFileSettings}
                onRestartLocalFileStream={handleRestartLocalFileStream}
              />
            ) : (
              <div className="flex items-center justify-between px-3 py-2 text-xs text-zinc-500 lg:px-0 lg:py-0.5">
                <span className="truncate">
                  Voice, webcam &amp; screen share require LiveKit credentials.
                </span>
                <button
                  type="button"
                  onClick={onLeave}
                  className="shrink-0 rounded-xl border border-white/10 bg-[#1A1B21] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  Leave Room
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Backdrop when mobile Listen Together Chat/Participants sheet is open */}
        {stageMode === "listen" && isListenMobileSheetOpen && (
          <div
            onClick={() => setIsListenMobileSheetOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 z-[55] bg-black/60 backdrop-blur-[2px] lg:hidden"
          />
        )}

        {/* Right Sidebar (Modular Obsidian Cards on Desktop + Docked Sheet on Mobile / Slide-up Sheet in Listen mode) */}
        <aside
          className={`${
            stageMode === "listen"
              ? isListenMobileSheetOpen
                ? "fixed inset-x-0 bottom-0 z-[60] flex h-[min(78dvh,640px)] flex-col rounded-t-3xl border-t border-white/15 bg-[#121216] shadow-2xl lg:static lg:z-auto lg:h-auto lg:rounded-none lg:border-t-0 lg:bg-transparent lg:shadow-none"
                : "hidden lg:flex lg:flex-col"
              : "flex min-h-0 flex-1 flex-col rounded-t-2xl border-t border-white/[0.08] bg-[#121216]"
          } lg:flex-none lg:gap-3 lg:rounded-none lg:border-t-0 lg:bg-transparent ${
            isTheaterMode ? "lg:hidden" : "lg:w-1/4 lg:min-w-[300px]"
          }`}
        >
          {/* Interactive Mobile Sheet Expand / Collapse Handle (non-listen modes only) */}
          {stageMode !== "listen" && (
            <button
              type="button"
              onClick={() => setIsChatExpanded((prev) => !prev)}
              aria-label={effectiveChatExpanded ? "Collapse chat" : "Expand chat"}
              title={effectiveChatExpanded ? "Collapse chat" : "Expand chat"}
              className="mx-auto flex w-full shrink-0 items-center justify-center gap-1.5 py-1.5 text-zinc-500 transition hover:text-zinc-300 lg:hidden"
            >
              <span className="h-1 w-10 rounded-full bg-white/20" />
              {effectiveChatExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          {/* Mobile Underline Tab Bar (< lg) */}
          <div className="flex shrink-0 items-center border-b border-white/[0.08] px-3 lg:hidden">
            <button
              type="button"
              onClick={() => {
                setMobileTab("chat");
                setListenUnreadCount(0);
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs transition ${
                mobileTab === "chat"
                  ? "border-amber-500 font-semibold text-white"
                  : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5 text-amber-500" />
              Chat
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("participants")}
              className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs transition ${
                mobileTab === "participants"
                  ? "border-amber-500 font-semibold text-white"
                  : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Users className="h-3.5 w-3.5 text-amber-500" />
              Participants ({onlineCount})
            </button>
            {stageMode === "listen" && (
              <button
                type="button"
                onClick={() => setIsListenMobileSheetOpen(false)}
                aria-label="Close chat sheet"
                className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Participants Modular Card (compact, max-h ~38% on desktop) */}
          <div
            className={`${
              mobileTab === "participants"
                ? "flex flex-1 min-h-0 flex-col"
                : "hidden"
            } shrink-0 overflow-hidden lg:flex lg:max-h-[38%] lg:flex-col lg:rounded-2xl lg:border lg:border-white/[0.08] lg:bg-[#121317]`}
          >
            <div className="hidden shrink-0 items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5 lg:flex">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Participants ({onlineCount})
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {hasLiveKit ? (
                <WebcamGrid
                  onEditOwnProfile={() => setShowProfileModal(true)}
                  locallyMutedIds={locallyMutedIds}
                  onToggleLocalMute={handleToggleLocalMute}
                  hostIdentity={hostIdentity}
                />
              ) : (
                <div className="grid grid-cols-2 gap-2.5 p-3">
                  <button
                    type="button"
                    onClick={() => setShowProfileModal(true)}
                    className="group relative aspect-[4/4.2] w-full overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/90 text-left transition-all hover:border-[var(--huss-accent)]/50"
                  >
                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-b from-zinc-800/35 via-zinc-900/80 to-zinc-950/90 pb-5">
                      <UserAvatar
                        name={username}
                        avatar={profile.avatar}
                        size="md"
                        className="!h-14 !w-14 ring-2 ring-white/15"
                      />
                    </div>
                    <span className="absolute left-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-black/50 text-zinc-200 opacity-80 backdrop-blur-md transition group-hover:text-[var(--huss-accent-light)] sm:opacity-0 sm:group-hover:opacity-100">
                      <Pencil className="h-3 w-3" />
                    </span>
                    <span className="absolute right-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-black/50 backdrop-blur-md">
                      <MicOff className="h-3.5 w-3.5 text-zinc-400" />
                    </span>
                    <div className="absolute inset-x-2.5 bottom-2.5 z-10 flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-zinc-950/60 px-2.5 py-1.5 backdrop-blur-md">
                      <span className="truncate text-xs font-medium text-white">
                        {username}
                      </span>
                      {isHost && (
                        <span className="shrink-0 rounded border border-[var(--huss-accent)]/40 bg-[var(--huss-accent)]/20 px-1 py-0.5 text-[8px] font-semibold uppercase leading-none text-[var(--huss-accent-light)]">
                          Host
                        </span>
                      )}
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Room Chat Modular Card */}
          <div
            className={`${
              mobileTab === "chat" ? "flex flex-1 min-h-0" : "hidden"
            } flex-col lg:flex lg:min-h-0 lg:flex-1`}
          >
            <RoomChat
              username={username}
              avatar={profile.avatar}
              chat={chat}
            />
          </div>
        </aside>
      </div>

      {showProfileModal && (
        <ProfileModal
          initialProfile={profile}
          currentRoomCode={roomId}
          onClose={() => setShowProfileModal(false)}
          onSave={handleProfileSave}
        />
      )}

      {showPinModal &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            onClick={() => setShowPinModal(false)}
            className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl border border-white/15 bg-[#121317] p-5 text-zinc-100 shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
            >
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-xl border ${
                      isLocked
                        ? "border-amber-500/35 bg-amber-500/15 text-amber-400"
                        : "border-white/10 bg-[#1A1B21] text-zinc-300"
                    }`}
                  >
                    {isLocked ? (
                      <Lock className="h-4 w-4" />
                    ) : (
                      <Unlock className="h-4 w-4" />
                    )}
                  </div>
                  <div>
                    <h2 className="font-heading text-sm font-semibold text-white">
                      Room PIN
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      {isLocked
                        ? roomPin
                          ? `Room Locked • Current PIN: ${roomPin}`
                          : "Room Locked"
                        : "Room is Open"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  aria-label="Close PIN modal"
                  className="rounded-lg p-1 text-zinc-400 transition hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveRoomPin(pinModalInput);
                }}
                className="space-y-3"
              >
                <input
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  autoFocus
                  maxLength={8}
                  value={pinModalInput}
                  onChange={(e) => {
                    setPinModalInput(
                      e.target.value.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)
                    );
                    if (pinModalError) setPinModalError(null);
                  }}
                  placeholder="Enter 4-8 char PIN (digits or letters)"
                  className={`w-full rounded-xl border bg-[#1A1B21] px-4 py-3 text-center font-mono text-base tracking-[0.28em] text-white placeholder:font-sans placeholder:text-xs placeholder:tracking-normal placeholder-zinc-500 outline-none transition focus:ring-2 ${
                    pinModalInput.length === 0
                      ? "border-white/[0.08] focus:border-amber-500/60 focus:ring-amber-500/20"
                      : /^[A-Za-z0-9]{4,8}$/.test(pinModalInput)
                      ? "border-emerald-500/50 focus:border-emerald-500/70 focus:ring-emerald-500/20"
                      : "border-rose-500/50 focus:border-rose-500/70 focus:ring-rose-500/20"
                  }`}
                />

                <div className="flex items-center justify-between px-1 text-[10px]">
                  <span className="flex items-center gap-1.5 text-zinc-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full transition-colors ${
                        pinModalInput.length === 0
                          ? "bg-zinc-600"
                          : /^[A-Za-z0-9]{4,8}$/.test(pinModalInput)
                          ? "bg-emerald-400"
                          : "bg-rose-400"
                      }`}
                    />
                    <span>
                      {pinModalInput.length === 0
                        ? "4–8 chars · alphanumeric only"
                        : /^[A-Za-z0-9]{4,8}$/.test(pinModalInput)
                        ? "Valid room PIN"
                        : `${pinModalInput.length}/4 min characters`}
                    </span>
                  </span>
                  <span className="font-mono text-zinc-500">
                    {pinModalInput.length}/8
                  </span>
                </div>

                {pinModalError && (
                  <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {pinModalError}
                  </p>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={
                      pinModalSaving ||
                      !/^[A-Za-z0-9]{4,8}$/.test(pinModalInput)
                    }
                    className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-[#09090B] transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {pinModalSaving
                      ? "Saving..."
                      : isLocked
                      ? "Save PIN"
                      : "Lock Room"}
                  </button>
                  {isLocked && (
                    <HoldToConfirmButton
                      disabled={pinModalSaving}
                      holdDuration={1200}
                      holdingLabel="Hold..."
                      title="Hold 1.2s to remove room PIN"
                      ariaLabel="Hold to remove room PIN"
                      fillClassName="bg-rose-500/40"
                      onConfirm={() => void handleSaveRoomPin(null)}
                      className="rounded-xl border border-white/10 bg-[#1A1B21] px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition hover:border-rose-500/40 hover:bg-zinc-800 hover:text-rose-200 disabled:opacity-50"
                    >
                      Remove PIN
                    </HoldToConfirmButton>
                  )}
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}

      {pinToast &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed bottom-5 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-amber-500/35 bg-[#121317]/95 px-4 py-2 text-xs font-medium text-amber-200 shadow-2xl backdrop-blur-md">
            {pinToast}
          </div>,
          document.body
        )}
    </div>
  );
}

function RoomPageInner() {
  const params = useParams<{ id: string }>();
  const router = useRouter();

  const roomId = decodeURIComponent(String(params?.id || ""))
    .trim()
    .toUpperCase();

  const [mounted, setMounted] = useState(false);
  const [userId, setUserId] = useState<string>("");
  const [isHost, setIsHost] = useState(false);
  const [hostIdentity, setHostIdentity] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile>({
    displayName: "",
    avatar: "preset:cinema-cat",
  });
  const [nameDraft, setNameDraft] = useState("");
  const displayName = profile.displayName.trim() || null;
  const needsNameModal = mounted && !displayName;

  const [token, setToken] = useState<string | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [roomPin, setRoomPin] = useState<string | null>(null);
  const [pinRequired, setPinRequired] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [blockedError, setBlockedError] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [isIdleDisconnected, setIsIdleDisconnected] = useState(false);
  const [tokenAttempt, setTokenAttempt] = useState(0);
  const [liveKitError, setLiveKitError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [onlineCount, setOnlineCount] = useState(1);

  const livekitUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;
  const tokenFetchedKeyRef = useRef<string | null>(null);
  const idleDisconnectingRef = useRef(false);

  useEffect(() => {
    queueMicrotask(() => {
      const stored = loadStoredProfile();
      setProfile(stored);
      try {
        let uid = localStorage.getItem("huss_user_id");
        if (!uid || !uid.trim()) {
          uid =
            typeof crypto !== "undefined" &&
            typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random()}`;
          localStorage.setItem("huss_user_id", uid);
        }
        setUserId(uid.trim());
      } catch {
        // Ignore localStorage errors
      }
      if (roomId) {
        try {
          const savedPin = sessionStorage.getItem(`huss_pin_${roomId}`);
          if (savedPin && /^\d{4}$/.test(savedPin)) {
            setRoomPin(savedPin);
          }
        } catch {
          // Ignore sessionStorage errors
        }
      }
      setMounted(true);
    });
  }, [roomId]);

  useEffect(() => {
    if (!mounted || !displayName || !roomId) return;
    const fetchKey = `${roomId}:${tokenAttempt}`;
    if (tokenFetchedKeyRef.current === fetchKey) return;
    tokenFetchedKeyRef.current = fetchKey;

    let cancelled = false;
    const fetchToken = async () => {
      setIsConnecting(true);
      setLiveKitError(null);
      setBlockedError(null);

      let pinToSend: string | null = roomPin;
      if (!pinToSend) {
        try {
          const saved = sessionStorage.getItem(`huss_pin_${roomId}`);
          if (saved && /^\d{4}$/.test(saved)) {
            pinToSend = saved;
          }
        } catch {
          // Ignore sessionStorage errors
        }
      }

      let resolvedUserId = userId;
      if (!resolvedUserId) {
        try {
          let uid = localStorage.getItem("huss_user_id");
          if (!uid || !uid.trim()) {
            uid =
              typeof crypto !== "undefined" &&
              typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `${Date.now()}-${Math.random()}`;
            localStorage.setItem("huss_user_id", uid);
          }
          resolvedUserId = uid.trim();
        } catch {
          resolvedUserId = `${Date.now()}-${Math.random()}`;
        }
      }

      try {
        const res = await fetch("/api/livekit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: roomId,
            username: displayName,
            avatar: profile.avatar,
            userId: resolvedUserId,
            ...(pinToSend ? { pin: pinToSend } : {}),
          }),
        });
        const data = (await res.json()) as {
          token?: string;
          isLocked?: boolean;
          isHost?: boolean;
          hostIdentity?: string | null;
          error?: string;
          code?: string;
        };

        if (cancelled) return;

        if (res.status === 401 && data.code === "PIN_REQUIRED") {
          try {
            sessionStorage.removeItem(`huss_pin_${roomId}`);
          } catch {
            // Ignore sessionStorage errors
          }
          setRoomPin(null);
          setToken(null);
          setPinRequired(true);
          setPinError(
            pinToSend ? data.error ?? "Incorrect 4-digit PIN." : null
          );
          return;
        }

        if (
          (res.status === 403 && data.code === "ROOM_FULL") ||
          res.status === 429
        ) {
          setToken(null);
          setPinRequired(false);
          setBlockedError({
            code: data.code ?? "BLOCKED",
            message:
              data.error ??
              (res.status === 429
                ? "Too many requests. Please wait a minute and try again."
                : "This room is full (max 5 people)."),
          });
          return;
        }

        if (!res.ok || !data.token) {
          setLiveKitError(
            data.error ?? "Unable to connect to LiveKit media server."
          );
          setToken(null);
        } else {
          setPinRequired(false);
          setPinError(null);
          setIsLocked(Boolean(data.isLocked));
          setIsHost(Boolean(data.isHost));
          setHostIdentity(
            typeof data.hostIdentity === "string" ? data.hostIdentity : null
          );
          if (pinToSend) {
            setRoomPin(pinToSend);
            try {
              sessionStorage.setItem(`huss_pin_${roomId}`, pinToSend);
            } catch {
              // Ignore sessionStorage errors
            }
          }
          idleDisconnectingRef.current = false;
          setIsIdleDisconnected(false);
          setToken(data.token);
        }
      } catch {
        if (!cancelled) {
          setLiveKitError("Failed to reach /api/livekit token endpoint.");
        }
      } finally {
        if (!cancelled) {
          setIsConnecting(false);
        }
      }
    };

    void fetchToken();
    return () => {
      cancelled = true;
    };
  }, [mounted, displayName, profile.avatar, roomId, roomPin, userId, tokenAttempt]);

  const handleUnlockRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!/^\d{4}$/.test(cleaned)) {
      setPinError("Enter the 4-digit room PIN.");
      return;
    }
    setPinError(null);
    setRoomPin(cleaned);
    try {
      sessionStorage.setItem(`huss_pin_${roomId}`, cleaned);
    } catch {
      // Ignore sessionStorage errors
    }
    setTokenAttempt((n) => n + 1);
  };

  const handlePinUpdated = useCallback(
    (nextLocked: boolean, nextPin: string | null) => {
      setIsLocked(nextLocked);
      setRoomPin(nextPin);
    },
    []
  );

  const handleIdleDisconnect = useCallback(() => {
    idleDisconnectingRef.current = true;
    setIsIdleDisconnected(true);
  }, []);

  const handleReconnect = useCallback(() => {
    idleDisconnectingRef.current = false;
    setIsIdleDisconnected(false);
    setToken(null);
    setTokenAttempt((n) => n + 1);
  }, []);

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameDraft.trim().slice(0, 20);
    if (!trimmed) return;
    const next: UserProfile = {
      displayName: trimmed,
      avatar: profile.avatar || "preset:cinema-cat",
    };
    saveStoredProfile(next);
    setProfile(next);
  };

  const handleUpdateProfile = useCallback((next: UserProfile) => {
    saveStoredProfile(next);
    setProfile(next);
  }, []);

  const handleLeave = useCallback(() => {
    router.push("/");
  }, [router]);

  if (!mounted) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#070709] text-xs text-zinc-400">
        Loading theater...
      </div>
    );
  }

  // Guest Display Name Prompt Modal
  if (needsNameModal || !displayName) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#09090B] px-4 text-zinc-100">
        <div className="w-full max-w-sm rounded-3xl border border-white/[0.08] bg-[#121317] p-6 shadow-[0_0_80px_-20px_rgba(245,158,11,0.2)]">
          <div className="mb-4">
            <span className="inline-flex items-center gap-2 font-heading text-2xl font-extrabold tracking-tight text-white">
              <span className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_#f59e0b]" />
              <span>
                huss<span className="text-amber-500">.</span>
              </span>
            </span>
            <h1 className="mt-2 font-heading text-lg font-semibold text-white">
              Join Room{" "}
              <span className="font-mono text-amber-400">{roomId}</span>
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Choose a display name so friends know who you are.
            </p>
          </div>

          <form onSubmit={handleSaveName} className="space-y-4">
            <input
              type="text"
              autoFocus
              maxLength={32}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Your display name"
              className="w-full rounded-xl border border-white/[0.08] bg-[#1A1B21] px-4 py-3 text-sm text-white placeholder-zinc-500 outline-none transition focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/20"
            />
            <button
              type="submit"
              disabled={!nameDraft.trim()}
              className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[#09090B] transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Enter Theater
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (blockedError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#09090B] px-4 text-zinc-100">
        <div className="w-full max-w-sm rounded-3xl border border-white/[0.08] bg-[#121317] p-6 text-center shadow-[0_0_80px_-20px_rgba(245,158,11,0.2)]">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-red-500/30 bg-red-500/10 text-red-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="font-heading text-lg font-semibold text-white">
            {blockedError.code === "ROOM_FULL"
              ? "Room is Full"
              : "Too Many Requests"}
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            {blockedError.message}
          </p>
          <button
            type="button"
            onClick={handleLeave}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[#09090B] transition hover:bg-amber-400"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </button>
        </div>
      </div>
    );
  }

  if (pinRequired) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#09090B] px-4 text-zinc-100">
        <div className="w-full max-w-sm rounded-3xl border border-white/[0.08] bg-[#121317] p-6 shadow-[0_0_80px_-20px_rgba(245,158,11,0.2)]">
          <div className="mb-4">
            <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
              <Lock className="h-5 w-5" />
            </div>
            <h1 className="font-heading text-lg font-semibold text-white">
              Locked Room{" "}
              <span className="font-mono text-amber-400">{roomId}</span>
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Enter the 4-digit PIN to join this watch party.
            </p>
          </div>

          <form onSubmit={handleUnlockRoom} className="space-y-4">
            <input
              type="tel"
              inputMode="numeric"
              autoFocus
              maxLength={4}
              value={pinInput}
              onChange={(e) => {
                setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4));
                if (pinError) setPinError(null);
              }}
              placeholder="••••"
              className="w-full rounded-xl border border-white/[0.08] bg-[#1A1B21] px-4 py-3 text-center font-mono text-lg tracking-[0.5em] text-white placeholder-zinc-500 outline-none transition focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/20"
            />
            {pinError && (
              <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {pinError}
              </p>
            )}
            <button
              type="submit"
              disabled={pinInput.length !== 4 || isConnecting}
              className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[#09090B] transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isConnecting ? "Unlocking..." : "Unlock Room"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (isIdleDisconnected) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#09090B] px-4 text-zinc-100">
        <div className="w-full max-w-sm rounded-3xl border border-white/[0.08] bg-[#121317] p-6 text-center shadow-[0_0_80px_-20px_rgba(245,158,11,0.2)]">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
            <WifiOff className="h-6 w-6" />
          </div>
          <h1 className="font-heading text-lg font-semibold text-white">
            Disconnected due to inactivity
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            You were idle for 15 minutes, so we paused your media connection to
            save room bandwidth.
          </p>
          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={handleReconnect}
              className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-[#09090B] transition hover:bg-amber-400"
            >
              Reconnect
            </button>
            <button
              type="button"
              onClick={handleLeave}
              className="w-full rounded-xl border border-white/10 bg-[#1A1B21] px-4 py-2.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isConnecting && !token && !liveKitError) {
    return (
      <div
        aria-busy="true"
        aria-label={`Joining room ${roomId}`}
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0B0A09] text-zinc-300"
      >
        {/* Top bar skeleton */}
        <div className="hidden shrink-0 items-center justify-between gap-4 px-4 pt-3 lg:flex">
          <div className="huss-skeleton h-10 w-56 rounded-xl" />
          <div className="huss-skeleton h-10 w-72 rounded-xl" />
          <div className="huss-skeleton h-10 w-48 rounded-xl" />
        </div>

        {/* Main theater skeleton (same bounds as real room) */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:gap-4 lg:p-4">
          <div className="flex shrink-0 flex-col lg:min-h-0 lg:flex-1 lg:w-3/4">
            <div className="huss-skeleton flex aspect-video w-full flex-col items-center justify-center rounded-none lg:h-full lg:aspect-auto lg:rounded-2xl">
              <div className="flex items-center gap-2.5 rounded-full border border-white/10 bg-black/50 px-4 py-2 text-xs text-zinc-300 backdrop-blur-md">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-700 border-t-[var(--huss-accent)]" />
                <span>
                  Joining room{" "}
                  <span className="font-mono text-white">{roomId}</span>...
                </span>
              </div>
            </div>
            <div className="huss-skeleton mt-3 hidden h-12 w-full rounded-2xl lg:block" />
          </div>

          <aside className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:w-1/4 lg:p-0">
            <div className="hidden shrink-0 grid-cols-2 gap-2.5 rounded-2xl border border-white/[0.06] bg-[#121317] p-3 lg:grid">
              <div className="huss-skeleton aspect-[4/4.2] w-full rounded-2xl" />
              <div className="huss-skeleton aspect-[4/4.2] w-full rounded-2xl" />
            </div>
            <div className="huss-skeleton min-h-[160px] flex-1 rounded-2xl" />
          </aside>
        </div>
      </div>
    );
  }

  const hasValidLiveKit = Boolean(
    token &&
      livekitUrl &&
      !livekitUrl.includes("your-project.livekit.cloud")
  );

  if (hasValidLiveKit && token && livekitUrl) {
    return (
      <LiveKitRoom
        serverUrl={livekitUrl}
        token={token}
        connect={true}
        audio={false}
        video={false}
        data-lk-theme="default"
        onDisconnected={() => {
          if (idleDisconnectingRef.current) return;
          handleLeave();
        }}
        onError={(err) => {
          const msg = err.message.toLowerCase();
          if (
            msg.includes("requested device not found") ||
            msg.includes("notfounderror")
          ) {
            return;
          }
          if (
            msg.includes("permission") ||
            msg.includes("notallowed") ||
            msg.includes("denied")
          ) {
            setLiveKitError(
              "Mic/Camera blocked — close any floating bubbles/overlays or allow permissions in Chrome's address bar."
            );
            return;
          }
          setLiveKitError(err.message);
        }}
        onMediaDeviceFailure={(failure) => {
          // Automatically hide if user simply has no mic/camera attached
          if (failure === MediaDeviceFailure.NotFound) {
            return;
          }
          if (
            failure === MediaDeviceFailure.PermissionDenied ||
            String(failure ?? "")
              .toLowerCase()
              .includes("permission")
          ) {
            setLiveKitError(
              "Mic/Camera blocked — close any floating bubbles/overlays or allow permissions in Chrome's address bar."
            );
            return;
          }
          setLiveKitError(
            `Media device error (${failure ?? "unknown"}). Check browser permissions if you want to use mic or camera.`
          );
        }}
        options={{
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          videoCaptureDefaults: {
            resolution: VideoPresets.h720.resolution,
          },
          publishDefaults: {
            audioPreset: AudioPresets.speech,
            dtx: true,
            red: true,
            screenShareEncoding: {
              maxBitrate: 5_000_000,
              maxFramerate: 30,
            },
            videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
          },
        }}
        className="h-[100dvh] w-full overflow-hidden"
      >
        <TheaterContent
          roomId={roomId}
          profile={profile}
          onUpdateProfile={handleUpdateProfile}
          isHost={isHost}
          hostIdentity={hostIdentity}
          isLocked={isLocked}
          roomPin={roomPin}
          onPinUpdated={handlePinUpdated}
          hasLiveKit={true}
          liveKitError={liveKitError}
          onDismissLiveKitError={() => setLiveKitError(null)}
          onReportMediaError={setLiveKitError}
          onlineCount={onlineCount}
          onOnlineCountChange={setOnlineCount}
          onIdleDisconnect={handleIdleDisconnect}
          onLeave={handleLeave}
        />
      </LiveKitRoom>
    );
  }

  return (
    <div data-lk-theme="default" className="h-[100dvh] w-full overflow-hidden">
      <TheaterContent
        roomId={roomId}
        profile={profile}
        onUpdateProfile={handleUpdateProfile}
        isHost={isHost}
        isLocked={isLocked}
        roomPin={roomPin}
        onPinUpdated={handlePinUpdated}
        hasLiveKit={false}
        liveKitError={
          liveKitError ??
          "LiveKit URL is not configured in .env.local. Link Sync & Chat remain active."
        }
        onDismissLiveKitError={() => setLiveKitError(null)}
        onlineCount={onlineCount}
        onOnlineCountChange={setOnlineCount}
        onIdleDisconnect={handleIdleDisconnect}
        onLeave={handleLeave}
      />
    </div>
  );
}

export default function RoomPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#070709] text-xs text-zinc-400">
          Loading theater...
        </div>
      }
    >
      <RoomPageInner />
    </Suspense>
  );
}
