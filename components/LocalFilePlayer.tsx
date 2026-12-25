"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  ConnectionState,
  LocalAudioTrack,
  LocalTrackPublication,
  LocalVideoTrack,
  RemoteAudioTrack,
  RemoteTrack,
  Room,
  RoomEvent,
} from "livekit-client";
import {
  getSupabaseClient,
  isPublishableKey,
  isSupabaseConfigured,
} from "@/lib/supabase";
import { safePlay } from "@/lib/media";
import type { CinemaPlayerHandle } from "@/components/SyncedPlayer";
import HoldToConfirmButton from "@/components/HoldToConfirmButton";
import type {
  AudioTrackInfo,
  SubtitleCue,
  SubtitleTrackInfo,
} from "@/lib/mediaTracks";
import {
  DEFAULT_SCREEN_SHARE_SETTINGS,
  buildLocalFileAudioPublishOptions,
  buildLocalFileVideoPublishOptions,
  computeLocalFileCanvasSize,
  getContentHint,
  getDegradationPreference,
  getPresetEncoding,
  getResolutionPreset,
  type ScreenAudioBitrate,
  type ScreenCodec,
  type ScreenShareSettings,
  type ScreenZoomMode,
} from "@/lib/screenShareConfig";
import {
  AlertCircle,
  AudioLines,
  Captions,
  Check,
  FileVideo,
  Info,
  Loader2,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";

type FileSyncAction = "play" | "pause" | "seek" | "progress" | "sync_state";

interface FileSyncPayload {
  action: FileSyncAction;
  playing: boolean;
  currentTime: number;
  duration: number;
  sentAt: number;
  senderId: string;
}

export interface LocalFileBroadcastState {
  isBroadcasting: boolean;
  videoTrack: LocalVideoTrack | null;
  audioTrack: LocalAudioTrack | null;
  activeCodec: ScreenCodec | null;
  activeAudioBitrate: ScreenAudioBitrate | null;
  activeRed: boolean | null;
  requiresRestart: boolean;
}

export interface LocalFilePlayerHandle extends CinemaPlayerHandle {
  applyStreamSettings: (next: ScreenShareSettings) => void;
  restartStream: () => void;
}

interface LocalFilePlayerProps {
  roomId: string;
  username: string;
  room?: Room | null;
  isHost?: boolean;
  isActiveMode?: boolean;
  isFullscreen?: boolean;
  showCenterControls?: boolean;
  centerFlash?: "play" | "pause" | null;
  streamSettings?: ScreenShareSettings;
  zoomMode?: ScreenZoomMode;
  cinemaScale?: number;
  qualityBadgeLabel?: string;
  onCycleZoom?: () => void;
  onBroadcastStateChange?: (state: LocalFileBroadcastState) => void;
  onCenterTogglePlay?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
}

interface WebKitVideoElement extends HTMLVideoElement {
  webkitAudioDecodedByteCount?: number;
}

interface SharedAudioPipeline {
  ctx: AudioContext;
  videoSource: MediaElementAudioSourceNode;
  videoGain: GainNode;
  altSource: MediaElementAudioSourceNode;
  altGain: GainNode;
  mixBus: GainNode;
  hostVolumeGain: GainNode;
  dest: MediaStreamAudioDestinationNode;
}

// Keep at most one MediaElementAudioSourceNode per <video> DOM element
const videoAudioMap = new WeakMap<HTMLVideoElement, SharedAudioPipeline>();

function findActiveCueText(cues: SubtitleCue[], timeSec: number): string {
  if (cues.length === 0) return "";
  // Binary search for efficiency
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (timeSec < cue.start) {
      hi = mid - 1;
    } else if (timeSec > cue.end) {
      lo = mid + 1;
    } else {
      return cue.text;
    }
  }
  return "";
}

function drawCanvasSubtitles(
  ctx: CanvasRenderingContext2D,
  text: string,
  canvasW: number,
  canvasH: number
) {
  if (!text) return;

  const fontSize = Math.max(14, Math.round(canvasH * 0.05));
  ctx.save();
  ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const maxLineWidth = canvasW * 0.86;
  const paragraphs = text.split("\n");
  const wrappedLines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width > maxLineWidth && current) {
        wrappedLines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) wrappedLines.push(current);
  }

  if (wrappedLines.length === 0) {
    ctx.restore();
    return;
  }

  const lineHeight = fontSize * 1.28;
  const padX = Math.round(fontSize * 0.6);
  const padY = Math.round(fontSize * 0.35);
  const blockHeight = wrappedLines.length * lineHeight + padY * 2;
  const maxMeasured = Math.max(
    ...wrappedLines.map((l) => ctx.measureText(l).width)
  );
  const blockWidth = Math.min(canvasW * 0.92, maxMeasured + padX * 2);

  const bottomMargin = Math.max(14, Math.round(canvasH * 0.055));
  const boxX = (canvasW - blockWidth) / 2;
  const boxY = canvasH - bottomMargin - blockHeight;

  ctx.fillStyle = "rgba(9, 9, 11, 0.72)";
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, blockWidth, blockHeight, 8);
  ctx.fill();

  ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.14));
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.fillStyle = "#FFFFFF";

  for (let i = 0; i < wrappedLines.length; i++) {
    const y = boxY + padY + lineHeight * (i + 0.5);
    ctx.strokeText(wrappedLines[i], canvasW / 2, y);
    ctx.fillText(wrappedLines[i], canvasW / 2, y);
  }

  ctx.restore();
}

const DRIFT_THRESHOLD_SECONDS = 1.5;
const FOUR_GB_BYTES = 4 * 1024 * 1024 * 1024;
const UNSUPPORTED_AUDIO_CODECS = new Set([
  "ac3",
  "eac3",
  "dts",
  "truehd",
  "mlp",
]);

const CHROME_NATIVE_AUDIO_CODECS = new Set([
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
]);

function isUnsupportedAudioCodec(codec: string): boolean {
  const c = codec.toLowerCase();
  return UNSUPPORTED_AUDIO_CODECS.has(c) || c.startsWith("pcm_");
}

const LOCAL_FILE_VIDEO_NAME = "local-file-video";
const LOCAL_FILE_AUDIO_NAME = "local-file-audio";

const LANG_LABEL_MAP: Record<string, string> = {
  eng: "English",
  en: "English",
  hin: "Hindi",
  hi: "Hindi",
  jpn: "Japanese",
  ja: "Japanese",
  ben: "Bengali",
  bn: "Bengali",
  spa: "Spanish",
  es: "Spanish",
  fre: "French",
  fra: "French",
  fr: "French",
  ger: "German",
  deu: "German",
  de: "German",
  kor: "Korean",
  ko: "Korean",
  chi: "Chinese",
  zho: "Chinese",
  zh: "Chinese",
  ara: "Arabic",
  ar: "Arabic",
  und: "Default",
};

function formatLangLabel(lang: string): string {
  return LANG_LABEL_MAP[lang.toLowerCase()] ?? lang.toUpperCase();
}

const LocalFilePlayer = forwardRef<LocalFilePlayerHandle, LocalFilePlayerProps>(
  function LocalFilePlayer(
    {
      roomId,
      username,
      room = null,
      isHost = false,
      isActiveMode = true,
      isFullscreen = false,
      showCenterControls = false,
      centerFlash = null,
      streamSettings = DEFAULT_SCREEN_SHARE_SETTINGS,
      zoomMode = "fit",
      cinemaScale = 1.33,
      qualityBadgeLabel,
      onCycleZoom,
      onBroadcastStateChange,
      onCenterTogglePlay,
      onPlayingChange,
      onTimeUpdate,
    },
    ref
  ) {
    const videoRef = useRef<WebKitVideoElement | null>(null);
    const altAudioRef = useRef<HTMLAudioElement | null>(null);
    const guestVideoRef = useRef<HTMLVideoElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const subFileInputRef = useRef<HTMLInputElement | null>(null);
    const channelRef = useRef<RealtimeChannel | null>(null);
    const isRemoteRef = useRef(false);

    const publishedPubsRef = useRef<LocalTrackPublication[]>([]);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
    const targetSizeRef = useRef<{ w: number; h: number }>({ w: 960, h: 540 });
    const canvasVideoTrackRef = useRef<MediaStreamTrack | null>(null);
    const workerRef = useRef<Worker | null>(null);
    const workerUrlRef = useRef<string | null>(null);
    const rvfcIdRef = useRef<number | null>(null);
    const rafIdRef = useRef<number | null>(null);
    const lastDrawnTimeRef = useRef<number>(-1);
    const lastDrawnCueRef = useRef<string>("");
    const isPublishingRef = useRef(false);

    const lastTapZoomRef = useRef(0);
    const streamSettingsRef = useRef<ScreenShareSettings>(streamSettings);
    const activeVideoPubTrackRef = useRef<LocalVideoTrack | null>(null);
    const activeAudioPubTrackRef = useRef<LocalAudioTrack | null>(null);
    const activeMetaRef = useRef<{
      codec: ScreenCodec | null;
      audioBitrate: ScreenAudioBitrate | null;
      red: boolean | null;
      requiresRestart: boolean;
    }>({ codec: null, audioBitrate: null, red: null, requiresRestart: false });

    useEffect(() => {
      streamSettingsRef.current = streamSettings;
    }, [streamSettings]);

    const [clientId] = useState<string>(() =>
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${username}-${Date.now()}`
    );

    const [fileName, setFileName] = useState<string | null>(null);
    const [objectUrl, setObjectUrl] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [isBroadcasting, setIsBroadcasting] = useState(false);
    const [isHostTabHiddenWarning, setIsHostTabHiddenWarning] = useState(false);
    const [isPipActive, setIsPipActive] = useState(false);
    const [autoplayBlocked, setAutoplayBlocked] = useState(false);
    const [isTranscoding, setIsTranscoding] = useState(false);
    const [audioFixProgress, setAudioFixProgress] = useState(0);
    const [unsupportedCodecPrompt, setUnsupportedCodecPrompt] = useState<{
      audioIndex: number;
      codec: string;
    } | null>(null);
    const [audioReadyBanner, setAudioReadyBanner] = useState(false);
    const [mobileLargeFileHint, setMobileLargeFileHint] = useState<
      string | null
    >(null);
    const [syncStatus, setSyncStatus] = useState<
      "connected" | "connecting" | "error" | "unconfigured"
    >(() => (isSupabaseConfigured() ? "connecting" : "unconfigured"));
    const [syncError, setSyncError] = useState<string | null>(null);
    const [codecError, setCodecError] = useState<string | null>(null);

    // Multi-audio & subtitle state
    const [isProbingTracks, setIsProbingTracks] = useState(false);
    const [audioTracks, setAudioTracks] = useState<AudioTrackInfo[]>([]);
    const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrackInfo[]>(
      []
    );
    const [activeAudioIndex, setActiveAudioIndex] = useState(0);
    const [isExtractingAudio, setIsExtractingAudio] = useState(false);
    const [showAudioMenu, setShowAudioMenu] = useState(false);

    const [activeSubKey, setActiveSubKey] = useState<string>("off"); // "off" | "emb:<idx>" | "ext:<name>"
    const [externalSubLabel, setExternalSubLabel] = useState<string | null>(
      null
    );
    const [isExtractingSub, setIsExtractingSub] = useState(false);
    const [showSubMenu, setShowSubMenu] = useState(false);
    const [popoverPos, setPopoverPos] = useState<{
      top: number;
      left: number;
    } | null>(null);
    const [activeCueText, setActiveCueText] = useState("");

    const selectedFileRef = useRef<File | null>(null);
    const mediaJobGenRef = useRef(0);
    const isTranscodingRef = useRef(false);
    const audioFixedRef = useRef(false);
    const isAltAudioActiveRef = useRef(false);
    const audioReadyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
      null
    );
    const pendingRestoreRef = useRef<{ time: number; play: boolean } | null>(
      null
    );
    const playingRef = useRef(playing);
    const volumeRef = useRef(1);
    const mutedRef = useRef(false);
    const lastProgressSentRef = useRef(0);
    const guestTimeRef = useRef({ current: 0, duration: 0 });
    const onTimeUpdateRef = useRef(onTimeUpdate);
    const activeAudioIndexRef = useRef(activeAudioIndex);
    const audioCacheRef = useRef<Map<string, string>>(new Map());
    const subCacheRef = useRef<Map<string, SubtitleCue[]>>(new Map());
    const activeSubCuesRef = useRef<SubtitleCue[]>([]);
    const subAbortRef = useRef<AbortController | null>(null);
    const timestampScaleRef = useRef<number>(1_000_000);
    const toolbarPopoverRef = useRef<HTMLDivElement | null>(null);
    const audioBtnRef = useRef<HTMLButtonElement | null>(null);
    const subBtnRef = useRef<HTMLButtonElement | null>(null);

    const computePopoverPos = useCallback((btn: HTMLButtonElement | null) => {
      if (!btn || typeof window === "undefined") return null;
      const rect = btn.getBoundingClientRect();
      const menuWidth = Math.min(260, window.innerWidth - 24);
      const top = Math.min(
        rect.bottom + 8,
        Math.max(12, window.innerHeight - 260)
      );
      const maxLeft = Math.max(12, window.innerWidth - menuWidth - 12);
      const left = Math.min(maxLeft, Math.max(12, rect.left));
      return { top, left };
    }, []);

    useEffect(() => {
      onTimeUpdateRef.current = onTimeUpdate;
    }, [onTimeUpdate]);

    useEffect(() => {
      activeAudioIndexRef.current = activeAudioIndex;
    }, [activeAudioIndex]);

    // Close Audio / Subtitle popovers on outside pointerdown or Escape, and update on resize
    useEffect(() => {
      if (!showAudioMenu && !showSubMenu) return;

      const handleOutside = (e: PointerEvent) => {
        const target = e.target as HTMLElement | null;
        if (target && !target.closest("[data-toolbar-popover]")) {
          setShowAudioMenu(false);
          setShowSubMenu(false);
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          setShowAudioMenu(false);
          setShowSubMenu(false);
        }
      };

      const handleResize = () => {
        const btn = showAudioMenu ? audioBtnRef.current : subBtnRef.current;
        setPopoverPos(computePopoverPos(btn));
      };

      document.addEventListener("pointerdown", handleOutside);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("resize", handleResize);
      return () => {
        document.removeEventListener("pointerdown", handleOutside);
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("resize", handleResize);
      };
    }, [showAudioMenu, showSubMenu, computePopoverPos]);

    const [remoteStreamState, setRemoteStreamState] = useState<{
      videoSid: string | null;
      audioSid: string | null;
      streamerName: string;
    }>({ videoSid: null, audioSid: null, streamerName: "Host" });

    const remoteVideoTrackObjRef = useRef<RemoteTrack | null>(null);
    const remoteAudioTrackObjRef = useRef<RemoteAudioTrack | null>(null);

    // Scan room.remoteParticipants safely for local-file-video & local-file-audio
    useEffect(() => {
      if (!room) {
        remoteVideoTrackObjRef.current = null;
        remoteAudioTrackObjRef.current = null;
        queueMicrotask(() => {
          setRemoteStreamState({
            videoSid: null,
            audioSid: null,
            streamerName: "Host",
          });
        });
        return;
      }

      const scanRemoteTracks = () => {
        let foundVideo: RemoteTrack | null = null;
        let foundVideoSid: string | null = null;
        let foundAudio: RemoteAudioTrack | null = null;
        let foundAudioSid: string | null = null;
        let streamerName = "Host";

        for (const p of room.remoteParticipants.values()) {
          for (const pub of p.trackPublications.values()) {
            if (
              pub.trackName === LOCAL_FILE_VIDEO_NAME &&
              pub.isSubscribed &&
              pub.track
            ) {
              foundVideo = pub.track;
              foundVideoSid = pub.trackSid;
              streamerName = p.name || p.identity || "Host";
            } else if (
              pub.trackName === LOCAL_FILE_AUDIO_NAME &&
              pub.isSubscribed &&
              pub.track instanceof RemoteAudioTrack
            ) {
              foundAudio = pub.track;
              foundAudioSid = pub.trackSid;
            }
          }
        }

        remoteVideoTrackObjRef.current = foundVideo;
        remoteAudioTrackObjRef.current = foundAudio;
        setRemoteStreamState((prev) => {
          if (
            prev.videoSid === foundVideoSid &&
            prev.audioSid === foundAudioSid &&
            prev.streamerName === streamerName
          ) {
            return prev;
          }
          return {
            videoSid: foundVideoSid,
            audioSid: foundAudioSid,
            streamerName,
          };
        });
      };

      const handleRoomEvent = (...args: unknown[]) => {
        const maybeParticipant = args.find(
          (a): a is { isLocal?: boolean } =>
            typeof a === "object" && a !== null && "isLocal" in a
        );
        if (maybeParticipant?.isLocal) return;
        scanRemoteTracks();
      };

      queueMicrotask(scanRemoteTracks);

      room.on(RoomEvent.TrackSubscribed, handleRoomEvent);
      room.on(RoomEvent.TrackUnsubscribed, handleRoomEvent);
      room.on(RoomEvent.TrackPublished, handleRoomEvent);
      room.on(RoomEvent.TrackUnpublished, handleRoomEvent);
      room.on(RoomEvent.ParticipantDisconnected, handleRoomEvent);

      return () => {
        room.off(RoomEvent.TrackSubscribed, handleRoomEvent);
        room.off(RoomEvent.TrackUnsubscribed, handleRoomEvent);
        room.off(RoomEvent.TrackPublished, handleRoomEvent);
        room.off(RoomEvent.TrackUnpublished, handleRoomEvent);
        room.off(RoomEvent.ParticipantDisconnected, handleRoomEvent);
      };
    }, [room]);

    const remoteVideoSid = remoteStreamState.videoSid;
    const remoteAudioSid = remoteStreamState.audioSid;
    const isReceivingStream = Boolean(!objectUrl && remoteVideoSid);

    useEffect(() => {
      playingRef.current = playing;
      onPlayingChange?.(playing);
    }, [playing, onPlayingChange]);

    // Sync guest volume & mute to remote local-file-audio track (keyed strictly on primitive SID)
    useEffect(() => {
      const audioTrack = remoteAudioTrackObjRef.current;
      if (remoteAudioSid && audioTrack) {
        audioTrack.setVolume(mutedRef.current ? 0 : volumeRef.current);
      }
    }, [remoteAudioSid]);

    // Attach remote local-file-video track strictly when primitive remoteVideoSid changes
    useEffect(() => {
      const videoEl = guestVideoRef.current;
      const track = remoteVideoTrackObjRef.current;
      if (!isReceivingStream || !remoteVideoSid || !videoEl || !track) {
        return;
      }

      track.attach(videoEl);
      const tryPlay = async () => {
        try {
          await videoEl.play();
          if (room && !room.canPlaybackAudio) {
            setAutoplayBlocked(true);
          } else {
            setAutoplayBlocked(false);
          }
        } catch {
          setAutoplayBlocked(true);
        }
      };
      void tryPlay();

      return () => {
        track.detach(videoEl);
        videoEl.srcObject = null;
      };
    }, [isReceivingStream, remoteVideoSid, room]);

    // Smoothly interpolate guest progress bar while host stream is playing
    useEffect(() => {
      if (!isReceivingStream || !playing) return;
      const interval = setInterval(() => {
        const next = Math.min(
          guestTimeRef.current.duration || guestTimeRef.current.current + 0.5,
          guestTimeRef.current.current + 0.5
        );
        guestTimeRef.current.current = next;
        onTimeUpdateRef.current?.(next, guestTimeRef.current.duration);
      }, 500);
      return () => clearInterval(interval);
    }, [isReceivingStream, playing]);

    // Guest return-to-tab auto-resume & 2s playback watchdog
    useEffect(() => {
      if (!isReceivingStream) return;

      const handleVisibility = () => {
        if (document.hidden) return;
        const videoEl = guestVideoRef.current;
        if (videoEl) {
          videoEl.play().catch(() => setAutoplayBlocked(true));
        }
        if (room) {
          room.startAudio().catch(() => {});
        }
      };

      const watchdog = setInterval(() => {
        const videoEl = guestVideoRef.current;
        if (
          videoEl &&
          !document.hidden &&
          videoEl.srcObject &&
          videoEl.paused
        ) {
          videoEl.play().catch(() => {});
        }
      }, 2000);

      document.addEventListener("visibilitychange", handleVisibility);
      return () => {
        document.removeEventListener("visibilitychange", handleVisibility);
        clearInterval(watchdog);
      };
    }, [isReceivingStream, room]);

    // Host background-tab warning while streaming a local file
    useEffect(() => {
      if (!isBroadcasting) {
        queueMicrotask(() => setIsHostTabHiddenWarning(false));
        return;
      }

      const handleHostVisibility = () => {
        if (document.hidden) {
          setIsHostTabHiddenWarning(true);
        }
      };

      document.addEventListener("visibilitychange", handleHostVisibility);
      return () => {
        document.removeEventListener("visibilitychange", handleHostVisibility);
      };
    }, [isBroadcasting]);

    // Track Picture-in-Picture state on host <video>
    useEffect(() => {
      const videoEl = videoRef.current;
      if (!videoEl) return;

      const onEnterPip = () => setIsPipActive(true);
      const onLeavePip = () => setIsPipActive(false);
      videoEl.addEventListener("enterpictureinpicture", onEnterPip);
      videoEl.addEventListener("leavepictureinpicture", onLeavePip);
      return () => {
        videoEl.removeEventListener("enterpictureinpicture", onEnterPip);
        videoEl.removeEventListener("leavepictureinpicture", onLeavePip);
      };
    }, [objectUrl]);

    // Helper: get or initialize shared AudioContext mixBus for videoEl + altAudioEl
    const ensureSharedAudioPipeline = useCallback(async (): Promise<
      SharedAudioPipeline | null
    > => {
      const videoEl = videoRef.current;
      const altEl = altAudioRef.current;
      if (!videoEl || !altEl) return null;

      let pipeline = videoAudioMap.get(videoEl);
      if (!pipeline) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        const ctx = new AudioCtx();
        const videoSource = ctx.createMediaElementSource(videoEl);
        const videoGain = ctx.createGain();
        const altSource = ctx.createMediaElementSource(altEl);
        const altGain = ctx.createGain();
        const mixBus = ctx.createGain();
        const hostVolumeGain = ctx.createGain();
        const dest = ctx.createMediaStreamDestination();

        const isAlt = isAltAudioActiveRef.current;
        videoGain.gain.value = isAlt ? 0 : 1;
        altGain.gain.value = isAlt ? 1 : 0;
        hostVolumeGain.gain.value = mutedRef.current ? 0 : volumeRef.current;

        videoSource.connect(videoGain);
        videoGain.connect(mixBus);
        altSource.connect(altGain);
        altGain.connect(mixBus);
        mixBus.connect(hostVolumeGain);
        hostVolumeGain.connect(ctx.destination);
        mixBus.connect(dest);

        pipeline = {
          ctx,
          videoSource,
          videoGain,
          altSource,
          altGain,
          mixBus,
          hostVolumeGain,
          dest,
        };
        videoAudioMap.set(videoEl, pipeline);
      }

      await pipeline.ctx.resume();
      return pipeline;
    }, []);

    const stopDrawLoop = useCallback(() => {
      if (rvfcIdRef.current !== null && videoRef.current?.cancelVideoFrameCallback) {
        try {
          videoRef.current.cancelVideoFrameCallback(rvfcIdRef.current);
        } catch {
          // Ignore cancelVideoFrameCallback errors
        }
        rvfcIdRef.current = null;
      }
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (workerRef.current) {
        try {
          workerRef.current.postMessage("stop");
          workerRef.current.terminate();
        } catch {
          // Ignore worker terminate errors
        }
        workerRef.current = null;
      }
      if (workerUrlRef.current) {
        URL.revokeObjectURL(workerUrlRef.current);
        workerUrlRef.current = null;
      }
      lastDrawnTimeRef.current = -1;
      lastDrawnCueRef.current = "";
    }, []);

    // Stop draw loop, unpublish LiveKit tracks, stop canvas video track, release canvas
    const stopBroadcast = useCallback(async () => {
      stopDrawLoop();

      const localParticipant = room?.localParticipant;

      for (const pub of publishedPubsRef.current) {
        try {
          if (localParticipant && pub.track) {
            await localParticipant.unpublishTrack(pub.track, false);
          }
        } catch {
          // Ignore unpublish errors
        }
      }
      publishedPubsRef.current = [];

      if (localParticipant) {
        for (const pub of localParticipant.trackPublications.values()) {
          if (
            pub.trackName === LOCAL_FILE_VIDEO_NAME ||
            pub.trackName === LOCAL_FILE_AUDIO_NAME
          ) {
            try {
              if (pub.track) {
                await localParticipant.unpublishTrack(pub.track, false);
              }
            } catch {
              // Ignore cleanup errors
            }
          }
        }
      }

      if (canvasVideoTrackRef.current) {
        try {
          canvasVideoTrackRef.current.stop();
        } catch {
          // Ignore track stop errors
        }
        canvasVideoTrackRef.current = null;
      }

      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
        canvasRef.current = null;
      }
      canvasCtxRef.current = null;

      activeVideoPubTrackRef.current = null;
      activeAudioPubTrackRef.current = null;
      activeMetaRef.current = {
        codec: null,
        audioBitrate: null,
        red: null,
        requiresRestart: false,
      };
      setIsBroadcasting(false);
      onBroadcastStateChange?.({
        isBroadcasting: false,
        videoTrack: null,
        audioTrack: null,
        activeCodec: null,
        activeAudioBitrate: null,
        activeRed: null,
        requiresRestart: false,
      });
    }, [room, stopDrawLoop, onBroadcastStateChange]);

    // Aspect-fitted <canvas> (with burned-in subtitles) + Shared Stereo MixBus Audio + configurable codec
    const startBroadcast = useCallback(
      async (settingsOverride?: ScreenShareSettings) => {
        if (
          !room ||
          room.state !== ConnectionState.Connected ||
          !videoRef.current ||
          !objectUrl ||
          !isActiveMode ||
          isPublishingRef.current
        ) {
          return;
        }

        const videoEl = videoRef.current;
        if (videoEl.readyState < 1) {
          setCodecError("Wait for the video to finish loading before streaming.");
          return;
        }

        isPublishingRef.current = true;
        setCodecError(null);

        const activeSettings = settingsOverride ?? streamSettingsRef.current;
        const captureFps = Math.max(24, Math.min(60, activeSettings.fps));
        const workerIntervalMs = Math.max(16, Math.round(1000 / captureFps));

        try {
          await stopBroadcast();

          const { w: targetW, h: targetH } = computeLocalFileCanvasSize(
            videoEl.videoWidth,
            videoEl.videoHeight,
            activeSettings.resolution
          );
          targetSizeRef.current = { w: targetW, h: targetH };

          const canvas = document.createElement("canvas");
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx2d = canvas.getContext("2d", {
            alpha: false,
            desynchronized: true,
          });
          if (!ctx2d) {
            throw new Error("2D canvas context unavailable");
          }
          canvasRef.current = canvas;
          canvasCtxRef.current = ctx2d;

          const canvasStream = canvas.captureStream(captureFps);
          const videoTrack = canvasStream.getVideoTracks()[0] as
            | (MediaStreamTrack & { requestFrame?: () => void })
            | undefined;

          if (!videoTrack) {
            throw new Error("Failed to capture video track from canvas");
          }
          videoTrack.contentHint = getContentHint(activeSettings);
          canvasVideoTrackRef.current = videoTrack;

          const drawFrame = (force = false) => {
            if (videoEl.readyState < 2) return;
            const { w, h } = targetSizeRef.current;
            const curCue = findActiveCueText(
              activeSubCuesRef.current,
              videoEl.currentTime
            );
            const timeChanged =
              !videoEl.paused &&
              videoEl.currentTime !== lastDrawnTimeRef.current;
            const cueChanged = curCue !== lastDrawnCueRef.current;

            if (force || timeChanged || cueChanged) {
              ctx2d.drawImage(videoEl, 0, 0, w, h);
              drawCanvasSubtitles(ctx2d, curCue, w, h);
              lastDrawnTimeRef.current = videoEl.currentTime;
              lastDrawnCueRef.current = curCue;
              videoTrack.requestFrame?.();
            }
          };

          drawFrame(true);

          // Unthrottled Web Worker frame clock for background tabs when document.hidden is true
          const workerCode = `
            let timer = null;
            self.onmessage = (e) => {
              if (e.data === "start") {
                if (timer) clearInterval(timer);
                timer = setInterval(() => self.postMessage("tick"), ${workerIntervalMs});
              } else if (e.data === "stop") {
                if (timer) { clearInterval(timer); timer = null; }
              }
            };
          `;
          const workerBlob = new Blob([workerCode], {
            type: "application/javascript",
          });
          const workerUrl = URL.createObjectURL(workerBlob);
          const worker = new Worker(workerUrl);
          workerRef.current = worker;
          workerUrlRef.current = workerUrl;

          worker.onmessage = () => {
            if (document.hidden) {
              drawFrame(false);
              videoTrack.requestFrame?.();
            } else if (videoEl.paused) {
              drawFrame(false);
            }
          };
          worker.postMessage("start");

          // Foreground tear-free frame sync via requestVideoFrameCallback (or requestAnimationFrame fallback)
          if (typeof videoEl.requestVideoFrameCallback === "function") {
            const onVideoFrame = () => {
              if (!document.hidden) {
                drawFrame(true);
              }
              if (videoRef.current === videoEl && canvasRef.current === canvas) {
                rvfcIdRef.current =
                  videoEl.requestVideoFrameCallback?.(onVideoFrame) ?? null;
              }
            };
            rvfcIdRef.current = videoEl.requestVideoFrameCallback(onVideoFrame);
          } else {
            const onRaf = () => {
              if (!document.hidden) {
                drawFrame(false);
              }
              if (videoRef.current === videoEl && canvasRef.current === canvas) {
                rafIdRef.current = requestAnimationFrame(onRaf);
              }
            };
            rafIdRef.current = requestAnimationFrame(onRaf);
          }

          // Shared Web Audio mixBus (keep videoEl.muted = false so Chrome keeps decoding frames in background tabs)
          const pipeline = await ensureSharedAudioPipeline();
          if (pipeline) {
            videoEl.muted = false;
          }
          const audioTrack = pipeline?.dest.stream.getAudioTracks()[0];

          const pubs: LocalTrackPublication[] = [];
          const videoPub = await room.localParticipant.publishTrack(
            videoTrack,
            buildLocalFileVideoPublishOptions(activeSettings)
          );
          pubs.push(videoPub);

          let audioPub: LocalTrackPublication | null = null;
          if (audioTrack) {
            audioPub = await room.localParticipant.publishTrack(
              audioTrack,
              buildLocalFileAudioPublishOptions(activeSettings)
            );
            pubs.push(audioPub);
          }

          publishedPubsRef.current = pubs;
          const vPubTrack =
            videoPub.track instanceof LocalVideoTrack ? videoPub.track : null;
          const aPubTrack =
            audioPub?.track instanceof LocalAudioTrack ? audioPub.track : null;
          activeVideoPubTrackRef.current = vPubTrack;
          activeAudioPubTrackRef.current = aPubTrack;
          activeMetaRef.current = {
            codec: activeSettings.codec,
            audioBitrate: activeSettings.audioBitrate,
            red: activeSettings.red,
            requiresRestart: false,
          };
          setIsBroadcasting(true);
          onBroadcastStateChange?.({
            isBroadcasting: true,
            videoTrack: vPubTrack,
            audioTrack: aPubTrack,
            activeCodec: activeSettings.codec,
            activeAudioBitrate: activeSettings.audioBitrate,
            activeRed: activeSettings.red,
            requiresRestart: false,
          });
        } catch (err) {
          console.warn("Failed to broadcast local file stream:", err);
          await stopBroadcast();
          setCodecError(
            err instanceof Error
              ? `Stream failed: ${err.message}`
              : "Could not start room stream."
          );
        } finally {
          isPublishingRef.current = false;
        }
      },
      [
        room,
        objectUrl,
        isActiveMode,
        stopBroadcast,
        ensureSharedAudioPipeline,
        onBroadcastStateChange,
      ]
    );

    // Unpublish if host switches away from Local File mode
    useEffect(() => {
      if (!isActiveMode && isBroadcasting) {
        void stopBroadcast();
      }
    }, [isActiveMode, isBroadcasting, stopBroadcast]);

    const cleanupCachedMedia = useCallback(() => {
      subAbortRef.current?.abort();
      subAbortRef.current = null;
      for (const url of audioCacheRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      audioCacheRef.current.clear();
      subCacheRef.current.clear();
      activeSubCuesRef.current = [];
      setActiveCueText("");
      setAudioTracks([]);
      setSubtitleTracks([]);
      setActiveAudioIndex(0);
      setActiveSubKey("off");
      setExternalSubLabel(null);
      if (altAudioRef.current) {
        altAudioRef.current.pause();
        altAudioRef.current.removeAttribute("src");
        altAudioRef.current.load();
      }
      void import("@/lib/mediaTracks")
        .then((m) => m.unmountMediaWorker())
        .catch(() => {});
    }, []);

    // Cleanup on unmount
    useEffect(() => {
      return () => {
        void stopBroadcast();
        cleanupCachedMedia();
      };
    }, [stopBroadcast, cleanupCachedMedia]);

    useImperativeHandle(
      ref,
      () => ({
        togglePlay: () => {
          const videoEl = videoRef.current;
          if (!videoEl) return;
          if (videoEl.paused) {
            safePlay(videoEl);
          } else {
            videoEl.pause();
          }
        },
        seekTo: (seconds: number) => {
          const videoEl = videoRef.current;
          if (!videoEl || !Number.isFinite(seconds)) return;
          try {
            videoEl.currentTime = seconds;
            if (altAudioRef.current && isAltAudioActiveRef.current) {
              altAudioRef.current.currentTime = seconds;
            }
          } catch {
            // Ignore seek errors before metadata loads
          }
        },
        setVolume: (vol: number) => {
          const clamped = Math.max(0, Math.min(1, vol));
          volumeRef.current = clamped;
          const videoEl = videoRef.current;
          const pipeline = videoEl ? videoAudioMap.get(videoEl) : undefined;
          if (pipeline) {
            pipeline.hostVolumeGain.gain.value = mutedRef.current ? 0 : clamped;
          } else if (videoEl) {
            videoEl.volume = clamped;
            if (altAudioRef.current) {
              altAudioRef.current.volume = clamped;
            }
          }
          const audioTrack = remoteAudioTrackObjRef.current;
          if (audioTrack) {
            audioTrack.setVolume(mutedRef.current ? 0 : clamped);
          }
        },
        setMuted: (muted: boolean) => {
          mutedRef.current = muted;
          const videoEl = videoRef.current;
          const pipeline = videoEl ? videoAudioMap.get(videoEl) : undefined;
          if (pipeline) {
            pipeline.hostVolumeGain.gain.value = muted ? 0 : volumeRef.current;
          } else if (videoEl) {
            videoEl.muted = muted || isAltAudioActiveRef.current;
            if (altAudioRef.current) {
              altAudioRef.current.muted = muted;
            }
          }
          const audioTrack = remoteAudioTrackObjRef.current;
          if (audioTrack) {
            audioTrack.setVolume(muted ? 0 : volumeRef.current);
          }
        },
        applyStreamSettings: (next: ScreenShareSettings) => {
          streamSettingsRef.current = next;
          const vTrack = activeVideoPubTrackRef.current;
          if (!vTrack) return;

          const videoEl = videoRef.current;
          const canvas = canvasRef.current;
          const ctx2d = canvasCtxRef.current;
          const preset = getResolutionPreset(next.resolution);
          const encoding = getPresetEncoding(next);
          const degradationPreference = getDegradationPreference(next);

          try {
            if (canvasVideoTrackRef.current) {
              canvasVideoTrackRef.current.contentHint = getContentHint(next);
            }
          } catch {
            // Ignore
          }

          if (videoEl && canvas) {
            const nextSize = computeLocalFileCanvasSize(
              videoEl.videoWidth,
              videoEl.videoHeight,
              next.resolution
            );
            targetSizeRef.current = nextSize;
            canvas.width = nextSize.w;
            canvas.height = nextSize.h;
            if (ctx2d && videoEl.readyState >= 2) {
              ctx2d.drawImage(videoEl, 0, 0, nextSize.w, nextSize.h);
              const curCue = findActiveCueText(
                activeSubCuesRef.current,
                videoEl.currentTime
              );
              drawCanvasSubtitles(ctx2d, curCue, nextSize.w, nextSize.h);
              (
                canvasVideoTrackRef.current as
                  | (MediaStreamTrack & { requestFrame?: () => void })
                  | null
              )?.requestFrame?.();
            }
          }

          const sender = vTrack.sender;
          if (sender && typeof sender.getParameters === "function") {
            try {
              const params = sender.getParameters();
              const sourceH =
                videoEl?.videoHeight || targetSizeRef.current.h || preset.height;
              const scaleDown = Math.max(1, sourceH / preset.height);
              if (params.encodings && params.encodings.length > 0) {
                params.encodings[0].maxBitrate = encoding.maxBitrate;
                params.encodings[0].maxFramerate = encoding.maxFramerate;
                params.encodings[0].scaleResolutionDownBy = scaleDown;
              }
              params.degradationPreference = degradationPreference;
              void sender.setParameters(params).catch(() => {
                // Retry without scaleResolutionDownBy if browser rejects live changes
                try {
                  const retryParams = sender.getParameters();
                  if (retryParams.encodings?.[0]) {
                    retryParams.encodings[0].maxBitrate = encoding.maxBitrate;
                    retryParams.encodings[0].maxFramerate =
                      encoding.maxFramerate;
                    delete retryParams.encodings[0].scaleResolutionDownBy;
                  }
                  retryParams.degradationPreference = degradationPreference;
                  void sender.setParameters(retryParams).catch(() => {
                    activeMetaRef.current.requiresRestart = true;
                    onBroadcastStateChange?.({
                      isBroadcasting: true,
                      videoTrack: activeVideoPubTrackRef.current,
                      audioTrack: activeAudioPubTrackRef.current,
                      activeCodec: activeMetaRef.current.codec,
                      activeAudioBitrate: activeMetaRef.current.audioBitrate,
                      activeRed: activeMetaRef.current.red,
                      requiresRestart: true,
                    });
                  });
                } catch {
                  activeMetaRef.current.requiresRestart = true;
                }
              });
            } catch {
              activeMetaRef.current.requiresRestart = true;
            }
          }
        },
        restartStream: () => {
          void startBroadcast(streamSettingsRef.current);
        },
      }),
      [onBroadcastStateChange, startBroadcast]
    );

    // Revoke object URL on change or unmount
    useEffect(() => {
      return () => {
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
        }
      };
    }, [objectUrl]);

    const releaseRemoteGuard = useCallback(() => {
      setTimeout(() => {
        isRemoteRef.current = false;
      }, 450);
    }, []);

    const broadcastEvent = useCallback(
      (action: FileSyncAction, overrides?: Partial<FileSyncPayload>) => {
        if (isRemoteRef.current) return;
        const channel = channelRef.current;
        if (!channel) return;

        const videoEl = videoRef.current;
        const payload: FileSyncPayload = {
          action,
          playing: overrides?.playing ?? playingRef.current,
          currentTime: overrides?.currentTime ?? videoEl?.currentTime ?? 0,
          duration:
            overrides?.duration ??
            (videoEl && Number.isFinite(videoEl.duration)
              ? videoEl.duration
              : 0),
          sentAt: Date.now(),
          senderId: clientId,
        };

        void channel.send({
          type: "broadcast",
          event: "file-sync",
          payload,
        });
      },
      [clientId]
    );

    // Subscribe to Supabase Broadcast for local file playback sync & guest progress bar
    useEffect(() => {
      const supabase = getSupabaseClient();
      if (!supabase) return;

      const channel = supabase.channel(`sync-${roomId}-file`, {
        config: {
          broadcast: { self: false },
        },
      });

      channel
        .on("broadcast", { event: "file-sync" }, ({ payload }) => {
          const data = payload as FileSyncPayload;
          if (!data || data.senderId === clientId) return;

          const latencySeconds = Math.max(0, (Date.now() - data.sentAt) / 1000);
          const targetTime =
            data.currentTime + (data.playing ? latencySeconds : 0);

          const videoEl = videoRef.current;
          if (!videoEl) {
            guestTimeRef.current = {
              current: targetTime,
              duration: data.duration || guestTimeRef.current.duration,
            };
            setPlaying(data.playing);
            onTimeUpdateRef.current?.(
              guestTimeRef.current.current,
              guestTimeRef.current.duration
            );
            return;
          }

          isRemoteRef.current = true;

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

          if (data.action !== "progress") {
            if (data.playing) {
              safePlay(videoEl);
            } else {
              videoEl.pause();
            }
            setPlaying(data.playing);
          }

          releaseRemoteGuard();
        })
        .on("broadcast", { event: "request-file-sync" }, ({ payload }) => {
          const req = payload as { senderId?: string };
          if (req?.senderId === clientId) return;
          if (!videoRef.current) return;

          const v = videoRef.current;
          void channel.send({
            type: "broadcast",
            event: "file-sync",
            payload: {
              action: "sync_state",
              playing: !v.paused,
              currentTime: v.currentTime || 0,
              duration: Number.isFinite(v.duration) ? v.duration : 0,
              sentAt: Date.now(),
              senderId: clientId,
            } satisfies FileSyncPayload,
          });
        })
        .subscribe((status, err) => {
          if (status === "SUBSCRIBED") {
            setSyncStatus("connected");
            setSyncError(null);
            void channel.send({
              type: "broadcast",
              event: "request-file-sync",
              payload: { senderId: clientId },
            });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setSyncStatus("error");
            const hint = isPublishableKey()
              ? "Realtime rejected sb_publishable_ key. Use the Legacy anon JWT key from Supabase Settings → API."
              : err?.message || "Supabase Realtime sync connection failed.";
            setSyncError(hint);
          }
        });

      channelRef.current = channel;

      return () => {
        channelRef.current = null;
        void supabase.removeChannel(channel);
      };
    }, [roomId, clientId, releaseRemoteGuard]);

    const activateAltAudioUrl = useCallback(
      async (blobUrl: string) => {
        const videoEl = videoRef.current;
        const altEl = altAudioRef.current;
        if (!videoEl || !altEl) return;

        const pipeline = await ensureSharedAudioPipeline();
        if (pipeline) {
          pipeline.videoGain.gain.value = 0;
          pipeline.altGain.gain.value = 1;
        } else {
          videoEl.muted = true;
          altEl.volume = volumeRef.current;
          altEl.muted = mutedRef.current;
        }

        isAltAudioActiveRef.current = true;
        altEl.src = blobUrl;
        altEl.playbackRate = videoEl.playbackRate || 1;
        altEl.currentTime = videoEl.currentTime || 0;
        if (!videoEl.paused) {
          safePlay(altEl);
        }
      },
      [ensureSharedAudioPipeline]
    );

    const handleCancelAudioFix = useCallback(() => {
      mediaJobGenRef.current += 1;
      void import("@/lib/mediaTracks")
        .then((m) => m.cancelAndResetMediaTracks())
        .catch(() => {});
      isTranscodingRef.current = false;
      setIsTranscoding(false);
      setAudioFixProgress(0);
    }, []);

    const repairAudioWithFFmpeg = useCallback(async () => {
      const file = selectedFileRef.current;
      const targetIndex = activeAudioIndexRef.current;
      if (!file || isTranscodingRef.current) return;

      const cacheKey = `${file.name}:${targetIndex}`;
      const cached = audioCacheRef.current.get(cacheKey);
      if (cached) {
        await activateAltAudioUrl(cached);
        audioFixedRef.current = true;
        setUnsupportedCodecPrompt(null);
        setAudioReadyBanner(true);
        if (audioReadyTimerRef.current) clearTimeout(audioReadyTimerRef.current);
        audioReadyTimerRef.current = setTimeout(() => {
          setAudioReadyBanner(false);
        }, 3500);
        return;
      }

      const gen = mediaJobGenRef.current;
      isTranscodingRef.current = true;
      setIsTranscoding(true);
      setAudioFixProgress(0);
      setCodecError(null);
      setAudioReadyBanner(false);

      try {
        const { repairAudioTrack } = await import("@/lib/mediaTracks");
        const blobUrl = await repairAudioTrack(file, targetIndex, (pct) => {
          if (gen !== mediaJobGenRef.current) return;
          setAudioFixProgress(pct);
        });

        if (gen !== mediaJobGenRef.current || selectedFileRef.current !== file) {
          URL.revokeObjectURL(blobUrl);
          return;
        }

        audioCacheRef.current.set(cacheKey, blobUrl);
        await activateAltAudioUrl(blobUrl);
        if (gen !== mediaJobGenRef.current || selectedFileRef.current !== file) {
          return;
        }
        audioFixedRef.current = true;
        setUnsupportedCodecPrompt(null);
        setAudioReadyBanner(true);
        if (audioReadyTimerRef.current) clearTimeout(audioReadyTimerRef.current);
        audioReadyTimerRef.current = setTimeout(() => {
          setAudioReadyBanner(false);
        }, 3500);
      } catch (err) {
        if (gen !== mediaJobGenRef.current || selectedFileRef.current !== file) {
          return;
        }
        console.warn("FFmpeg audio repair failed:", err);
        audioFixedRef.current = true;
        setCodecError(
          err instanceof Error
            ? `Audio repair failed: ${err.message}`
            : "Could not repair audio in-browser. Try Screen Share with VLC."
        );
      } finally {
        if (gen === mediaJobGenRef.current) {
          isTranscodingRef.current = false;
          setIsTranscoding(false);
          setAudioFixProgress(0);
        }
      }
    }, [activateAltAudioUrl]);

    // Select an embedded audio track (0 = native <video> audio unless repaired, >0 = FFmpeg extracted <audio>)
    const handleSelectAudioTrack = async (track: AudioTrackInfo) => {
      setShowAudioMenu(false);
      const videoEl = videoRef.current;
      const altEl = altAudioRef.current;
      const file = selectedFileRef.current;
      if (!videoEl || !altEl || !file) return;

      const cacheKey = `${file.name}:${track.audioIndex}`;
      let blobUrl = audioCacheRef.current.get(cacheKey);

      if (track.audioIndex === 0 && !blobUrl) {
        isAltAudioActiveRef.current = false;
        setActiveAudioIndex(0);
        activeAudioIndexRef.current = 0;
        const pipeline = await ensureSharedAudioPipeline();
        if (pipeline) {
          pipeline.videoGain.gain.value = 1;
          pipeline.altGain.gain.value = 0;
        } else {
          videoEl.muted = mutedRef.current;
        }
        altEl.pause();
        if (isUnsupportedAudioCodec(track.codec)) {
          setUnsupportedCodecPrompt({
            audioIndex: track.audioIndex,
            codec: track.codec,
          });
        } else {
          setUnsupportedCodecPrompt(null);
        }
        return;
      }

      if (!blobUrl) {
        const gen = mediaJobGenRef.current;
        setIsExtractingAudio(true);
        setCodecError(null);
        try {
          const { extractAudioTrack } = await import("@/lib/mediaTracks");
          blobUrl = await extractAudioTrack(
            file,
            track.audioIndex,
            track.codec
          );
          if (
            gen !== mediaJobGenRef.current ||
            selectedFileRef.current !== file
          ) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          audioCacheRef.current.set(cacheKey, blobUrl);
        } catch (err) {
          if (gen === mediaJobGenRef.current) {
            setIsExtractingAudio(false);
            setCodecError(
              err instanceof Error
                ? `Audio switch failed: ${err.message}`
                : "Could not extract audio track."
            );
          }
          return;
        }
        setIsExtractingAudio(false);
      }

      setActiveAudioIndex(track.audioIndex);
      activeAudioIndexRef.current = track.audioIndex;
      setUnsupportedCodecPrompt(null);
      await activateAltAudioUrl(blobUrl);
    };

    const handleCancelSubExtraction = useCallback(() => {
      subAbortRef.current?.abort();
      subAbortRef.current = null;
      setIsExtractingSub(false);
    }, []);

    // Select an embedded subtitle track
    const handleSelectEmbeddedSubtitle = async (track: SubtitleTrackInfo) => {
      if (!track.isTextSubtitle) return;
      setShowSubMenu(false);
      const file = selectedFileRef.current;
      if (!file) return;

      subAbortRef.current?.abort();
      subAbortRef.current = null;

      const key = `emb:${track.subIndex}`;
      let cues = subCacheRef.current.get(key);
      if (!cues) {
        const controller = new AbortController();
        subAbortRef.current = controller;
        setIsExtractingSub(true);
        setCodecError(null);
        try {
          const { extractSubtitleTrack } = await import("@/lib/mediaTracks");
          cues = await extractSubtitleTrack(
            file,
            track,
            timestampScaleRef.current,
            controller.signal
          );
          if (controller.signal.aborted || selectedFileRef.current !== file) {
            return;
          }
          subCacheRef.current.set(key, cues);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
          if (!controller.signal.aborted) {
            setIsExtractingSub(false);
            setCodecError(
              err instanceof Error
                ? `Subtitle load failed: ${err.message}`
                : "Could not extract subtitle track."
            );
          }
          return;
        } finally {
          if (subAbortRef.current === controller) {
            subAbortRef.current = null;
          }
          if (!controller.signal.aborted) {
            setIsExtractingSub(false);
          }
        }
      }

      activeSubCuesRef.current = cues;
      setActiveSubKey(key);
      const curTime = videoRef.current?.currentTime ?? 0;
      setActiveCueText(findActiveCueText(cues, curTime));
    };

    // Load an external .srt / .vtt subtitle file
    const handleExternalSubtitleFile = async (file: File) => {
      setShowSubMenu(false);
      handleCancelSubExtraction();
      try {
        const text = await file.text();
        const { parseSubtitles } = await import("@/lib/mediaTracks");
        const cues = parseSubtitles(text);
        const key = `ext:${file.name}`;
        subCacheRef.current.set(key, cues);
        activeSubCuesRef.current = cues;
        setExternalSubLabel(file.name);
        setActiveSubKey(key);
        const curTime = videoRef.current?.currentTime ?? 0;
        setActiveCueText(findActiveCueText(cues, curTime));
      } catch {
        setCodecError("Could not parse subtitle file.");
      }
    };

    const handleFile = (file: File) => {
      setCodecError(null);
      void stopBroadcast();
      cleanupCachedMedia();

      selectedFileRef.current = file;
      audioFixedRef.current = false;
      isAltAudioActiveRef.current = false;
      pendingRestoreRef.current = null;
      setCodecError(null);
      setUnsupportedCodecPrompt(null);
      setAudioReadyBanner(false);
      if (
        file.size > FOUR_GB_BYTES &&
        typeof window !== "undefined" &&
        window.matchMedia("(pointer: coarse)").matches
      ) {
        setMobileLargeFileHint(
          "Large file on mobile — hosting from a PC gives smoother streaming"
        );
      } else {
        setMobileLargeFileHint(null);
      }

      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }

      const url = URL.createObjectURL(file);
      setFileName(file.name);
      setObjectUrl(url);

      // Non-blocking background track probe via WORKERFS
      mediaJobGenRef.current += 1;
      const probeGen = mediaJobGenRef.current;
      isTranscodingRef.current = false;
      timestampScaleRef.current = 1_000_000;
      setIsTranscoding(false);
      setAudioFixProgress(0);
      setIsExtractingAudio(false);
      setIsExtractingSub(false);
      setIsProbingTracks(true);
      void import("@/lib/mediaTracks")
        .then(async (m) => {
          m.cancelAndResetMediaTracks();
          return m.probeMediaTracks(file);
        })
        .then((res) => {
          if (
            probeGen !== mediaJobGenRef.current ||
            selectedFileRef.current !== file
          ) {
            return;
          }
          timestampScaleRef.current = res.timestampScale ?? 1_000_000;
          setAudioTracks(res.audioTracks);
          setSubtitleTracks(res.subtitleTracks);

          const activeTrack =
            res.audioTracks.find(
              (t) => t.audioIndex === activeAudioIndexRef.current
            ) ?? res.audioTracks[0];
          if (
            activeTrack &&
            isUnsupportedAudioCodec(activeTrack.codec) &&
            !audioCacheRef.current.has(`${file.name}:${activeTrack.audioIndex}`)
          ) {
            setUnsupportedCodecPrompt({
              audioIndex: activeTrack.audioIndex,
              codec: activeTrack.codec,
            });
          }
        })
        .catch(() => {
          // Ignore probe errors if file format lacks probeable headers
        })
        .finally(() => {
          if (
            probeGen === mediaJobGenRef.current &&
            selectedFileRef.current === file
          ) {
            setIsProbingTracks(false);
          }
        });
    };

    const handleDrop = (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) {
        handleFile(file);
      }
    };

    const handleClearFile = () => {
      mediaJobGenRef.current += 1;
      void stopBroadcast();
      void import("@/lib/mediaTracks")
        .then((m) => m.cancelAndResetMediaTracks())
        .catch(() => {});
      cleanupCachedMedia();
      selectedFileRef.current = null;
      audioFixedRef.current = false;
      isAltAudioActiveRef.current = false;
      isTranscodingRef.current = false;
      activeAudioIndexRef.current = 0;
      pendingRestoreRef.current = null;
      if (audioReadyTimerRef.current) {
        clearTimeout(audioReadyTimerRef.current);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      if (subFileInputRef.current) {
        subFileInputRef.current.value = "";
      }
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      setObjectUrl(null);
      setFileName(null);
      setIsTranscoding(false);
      setAudioFixProgress(0);
      setIsExtractingAudio(false);
      setIsExtractingSub(false);
      setIsProbingTracks(false);
      setShowAudioMenu(false);
      setShowSubMenu(false);
      setCodecError(null);
      setUnsupportedCodecPrompt(null);
      setAudioReadyBanner(false);
      setMobileLargeFileHint(null);
      setPlaying(false);
      onTimeUpdate?.(0, 0);
    };

    const handlePlay = () => {
      if (altAudioRef.current && isAltAudioActiveRef.current) {
        if (videoRef.current) {
          altAudioRef.current.currentTime = videoRef.current.currentTime || 0;
          altAudioRef.current.playbackRate = videoRef.current.playbackRate || 1;
        }
        safePlay(altAudioRef.current);
      }
      if (isRemoteRef.current) return;
      setPlaying(true);
      broadcastEvent("play", { playing: true });
    };

    const handlePause = () => {
      if (altAudioRef.current) {
        altAudioRef.current.pause();
      }
      if (isRemoteRef.current) return;
      setPlaying(false);
      broadcastEvent("pause", { playing: false });
    };

    const handleSeeked = () => {
      if (
        altAudioRef.current &&
        isAltAudioActiveRef.current &&
        videoRef.current
      ) {
        altAudioRef.current.currentTime = videoRef.current.currentTime || 0;
      }
      if (isRemoteRef.current) return;
      broadcastEvent("seek");
    };

    const handleManualResync = () => {
      const channel = channelRef.current;
      if (!channel) return;
      void channel.send({
        type: "broadcast",
        event: "request-file-sync",
        payload: { senderId: clientId },
      });
    };

    const handleGuestUnlockAutoplay = async () => {
      try {
        if (room) {
          await room.startAudio();
        }
        if (guestVideoRef.current) {
          await guestVideoRef.current.play();
        }
        setAutoplayBlocked(false);
      } catch {
        // Keep pill visible if still blocked
      }
    };

    const handleTogglePip = async () => {
      const videoEl = videoRef.current;
      if (!videoEl) return;
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (document.pictureInPictureEnabled) {
          await videoEl.requestPictureInPicture();
        }
      } catch {
        // Ignore PiP errors
      }
    };

    const streamerName = remoteStreamState.streamerName;

    return (
      <div
        className={`flex w-full flex-col bg-[#050507] ${
          isFullscreen ? "h-full" : "lg:h-full"
        }`}
      >
        {/* Hidden alt audio track element for multi-audio switching */}
        <audio ref={altAudioRef} className="hidden" />

        {/* Hidden external subtitle file input */}
        <input
          ref={subFileInputRef}
          type="file"
          accept=".srt,.vtt"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void handleExternalSubtitleFile(file);
          }}
          className="hidden"
        />

        {/* Top Toolbar (hidden in fullscreen) */}
        {!isFullscreen && (
          <div
            ref={toolbarPopoverRef}
            className="relative z-40 flex flex-nowrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#121317] px-2.5 py-1 text-xs lg:px-4 lg:py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5 lg:gap-2">
              <FileVideo className="h-4 w-4 shrink-0 text-amber-500" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200">
                {objectUrl
                  ? fileName
                  : isReceivingStream
                  ? `Watching ${streamerName}'s stream`
                  : "No local video selected"}
              </span>
              {isReceivingStream && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span>LIVE</span>
                </span>
              )}
              {isBroadcasting && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span className="hidden sm:inline">Streaming to room</span>
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isHost && (
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*,.mkv,.mp4,.webm,.mov,.avi"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFile(file);
                    e.target.value = "";
                  }}
                  className="hidden"
                />
              )}

              {isHost && !isReceivingStream && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title={objectUrl ? "Change File" : "Pick Movie"}
                  aria-label={objectUrl ? "Change File" : "Pick Movie"}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl p-1.5 text-xs transition lg:px-3 lg:py-1.5 ${
                    objectUrl
                      ? "border border-white/10 bg-[#1A1B21] font-medium text-zinc-200 hover:bg-zinc-800"
                      : "bg-amber-500 font-semibold text-[#09090B] hover:bg-amber-400"
                  }`}
                >
                  <Upload
                    className={`h-3.5 w-3.5 ${
                      objectUrl ? "text-zinc-400" : "text-[#09090B]"
                    }`}
                  />
                  <span className="hidden lg:inline">
                    {objectUrl ? "Change File" : "Pick Movie"}
                  </span>
                </button>
              )}

              {isHost && objectUrl && (
                <>
                  {/* Audio Track Switcher Button + Portal Popover */}
                  <div className="relative">
                    <button
                      ref={audioBtnRef}
                      data-toolbar-popover
                      type="button"
                      onClick={() => {
                        if (showAudioMenu) {
                          setShowAudioMenu(false);
                        } else {
                          setShowSubMenu(false);
                          setPopoverPos(computePopoverPos(audioBtnRef.current));
                          setShowAudioMenu(true);
                        }
                      }}
                      title="Audio Track"
                      aria-label="Audio Track"
                      className={`inline-flex shrink-0 items-center gap-1 rounded-xl border p-1.5 text-[11px] font-medium transition ${
                        activeAudioIndex > 0 || showAudioMenu
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                          : "border-white/10 bg-[#1A1B21] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {isProbingTracks || isExtractingAudio ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : (
                        <AudioLines className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {showAudioMenu &&
                      popoverPos &&
                      typeof document !== "undefined" &&
                      createPortal(
                        <div
                          data-toolbar-popover
                          style={{
                            top: popoverPos.top,
                            left: popoverPos.left,
                          }}
                          className="fixed z-[70] w-[260px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-xl"
                        >
                          <div className="mb-1 flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                            <span>Audio Tracks</span>
                            {isProbingTracks && (
                              <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                            )}
                          </div>
                          {audioTracks.length === 0 ? (
                            <p className="px-2 py-1.5 text-[11px] text-zinc-400">
                              {isProbingTracks
                                ? "Scanning audio tracks..."
                                : "Default audio track"}
                            </p>
                          ) : (
                            audioTracks.map((t) => {
                              const isActive = activeAudioIndex === t.audioIndex;
                              const label = `${t.audioIndex + 1}. ${formatLangLabel(
                                t.lang
                              )} • ${t.codec.toUpperCase()}`;
                              return (
                                <button
                                  key={t.audioIndex}
                                  type="button"
                                  onClick={() => void handleSelectAudioTrack(t)}
                                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                    isActive
                                      ? "bg-amber-500/20 font-semibold text-amber-200"
                                      : "text-zinc-200 hover:bg-white/10"
                                  }`}
                                >
                                  <span className="truncate">
                                    {t.title ? `${label} (${t.title})` : label}
                                  </span>
                                  {isActive && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                                  )}
                                </button>
                              );
                            })
                          )}
                        </div>,
                        document.body
                      )}
                  </div>

                  {/* Subtitles Button + Portal Popover */}
                  <div className="relative">
                    <button
                      ref={subBtnRef}
                      data-toolbar-popover
                      type="button"
                      onClick={() => {
                        if (showSubMenu) {
                          setShowSubMenu(false);
                        } else {
                          setShowAudioMenu(false);
                          setPopoverPos(computePopoverPos(subBtnRef.current));
                          setShowSubMenu(true);
                        }
                      }}
                      title="Subtitles"
                      aria-label="Subtitles"
                      className={`inline-flex shrink-0 items-center gap-1 rounded-xl border p-1.5 text-[11px] font-medium transition ${
                        activeSubKey !== "off" || showSubMenu
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                          : "border-white/10 bg-[#1A1B21] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {isExtractingSub ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : (
                        <Captions className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {showSubMenu &&
                      popoverPos &&
                      typeof document !== "undefined" &&
                      createPortal(
                        <div
                          data-toolbar-popover
                          style={{
                            top: popoverPos.top,
                            left: popoverPos.left,
                          }}
                          className="fixed z-[70] w-[260px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-xl"
                        >
                          <div className="mb-1 flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                            <span>Subtitles</span>
                            {isProbingTracks && (
                              <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                            )}
                          </div>

                          {isExtractingSub && (
                            <div className="mb-1 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                              <span className="flex items-center gap-1.5">
                                <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                                Extracting subtitles…
                              </span>
                              <button
                                type="button"
                                onClick={handleCancelSubExtraction}
                                className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-white/20"
                              >
                                Cancel
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              handleCancelSubExtraction();
                              activeSubCuesRef.current = [];
                              setActiveSubKey("off");
                              setActiveCueText("");
                              setShowSubMenu(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                              activeSubKey === "off"
                                ? "bg-amber-500/20 font-semibold text-amber-200"
                                : "text-zinc-200 hover:bg-white/10"
                            }`}
                          >
                            <span>Off</span>
                            {activeSubKey === "off" && (
                              <Check className="h-3.5 w-3.5 text-amber-400" />
                            )}
                          </button>

                          {subtitleTracks.map((t) => {
                            const key = `emb:${t.subIndex}`;
                            const isActive = activeSubKey === key;
                            const label = `${t.subIndex + 1}. ${formatLangLabel(
                              t.lang
                            )}${t.title ? ` (${t.title})` : ""}`;
                            return (
                              <button
                                key={key}
                                type="button"
                                disabled={!t.isTextSubtitle}
                                onClick={() =>
                                  void handleSelectEmbeddedSubtitle(t)
                                }
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                  !t.isTextSubtitle
                                    ? "cursor-not-allowed text-zinc-500 opacity-60"
                                    : isActive
                                    ? "bg-amber-500/20 font-semibold text-amber-200"
                                    : "text-zinc-200 hover:bg-white/10"
                                }`}
                              >
                                <span className="truncate">
                                  {t.isTextSubtitle
                                    ? label
                                    : `${label} — Image sub (not supported)`}
                                </span>
                                {isActive && (
                                  <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                                )}
                              </button>
                            );
                          })}

                          {externalSubLabel && (
                            <button
                              type="button"
                              onClick={() => {
                                const key = `ext:${externalSubLabel}`;
                                const cues = subCacheRef.current.get(key) ?? [];
                                activeSubCuesRef.current = cues;
                                setActiveSubKey(key);
                                setActiveCueText(
                                  findActiveCueText(
                                    cues,
                                    videoRef.current?.currentTime ?? 0
                                  )
                                );
                                setShowSubMenu(false);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                activeSubKey === `ext:${externalSubLabel}`
                                  ? "bg-amber-500/20 font-semibold text-amber-200"
                                  : "text-zinc-200 hover:bg-white/10"
                              }`}
                            >
                              <span className="truncate">{externalSubLabel}</span>
                              {activeSubKey === `ext:${externalSubLabel}` && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                              )}
                            </button>
                          )}

                          <div className="my-1 h-px bg-white/[0.08]" />

                          <button
                            type="button"
                            onClick={() => subFileInputRef.current?.click()}
                            className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-amber-400 transition hover:bg-white/10"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            <span>+ Load .srt / .vtt file</span>
                          </button>
                        </div>,
                        document.body
                      )}
                  </div>

                  {isHost && room && room.state === ConnectionState.Connected && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          if (isBroadcasting) {
                            void stopBroadcast();
                          } else {
                            void startBroadcast();
                          }
                        }}
                        title={
                          isBroadcasting
                            ? "Stop streaming to room"
                            : "Stream local video to everyone in the room"
                        }
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                          isBroadcasting
                            ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                            : "bg-amber-500 text-[#09090B] hover:bg-amber-400"
                        }`}
                      >
                        <Radio
                          className={`h-3.5 w-3.5 ${
                            isBroadcasting
                              ? "animate-pulse text-emerald-400"
                              : ""
                          }`}
                        />
                        <span className="hidden sm:inline">
                          {isBroadcasting
                            ? "Streaming • Stop"
                            : "Stream to Room"}
                        </span>
                      </button>

                      {isBroadcasting &&
                        typeof document !== "undefined" &&
                        document.pictureInPictureEnabled && (
                          <button
                            type="button"
                            onClick={() => void handleTogglePip()}
                            title="Pop out mini-player to keep video streaming when switching tabs"
                            aria-label="Toggle Picture-in-Picture"
                            className={`shrink-0 rounded-xl border p-1.5 transition ${
                              isPipActive
                                ? "border-amber-500/50 bg-amber-500/20 text-amber-300"
                                : "border-white/10 bg-[#1A1B21] text-zinc-300 hover:bg-zinc-800"
                            }`}
                          >
                            <PictureInPicture2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void repairAudioWithFFmpeg()}
                    disabled={isTranscoding}
                    title="Fix silent/unsupported audio (AC-3 / E-AC-3 / DTS)"
                    aria-label="Fix Audio"
                    className={`inline-flex items-center gap-1 rounded-xl border p-1.5 text-[11px] transition disabled:opacity-70 lg:px-2.5 lg:py-1.5 ${
                      (unsupportedCodecPrompt &&
                        !(
                          typeof window !== "undefined" &&
                          window.matchMedia("(pointer: coarse)").matches
                        )) ||
                      isTranscoding
                        ? "border-amber-400 bg-amber-500 font-semibold text-zinc-950 shadow-[0_0_16px_-4px_rgba(245,158,11,0.6)] hover:bg-amber-400"
                        : "border-white/10 bg-[#1A1B21] font-medium text-zinc-300 hover:bg-zinc-800"
                    }`}
                  >
                    {isTranscoding ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin lg:h-3 lg:w-3" />
                        <span>Preparing audio… {audioFixProgress}%</span>
                      </>
                    ) : (
                      <>
                        <Volume2
                          className={`h-3.5 w-3.5 lg:h-3 lg:w-3 ${
                            unsupportedCodecPrompt &&
                            !(
                              typeof window !== "undefined" &&
                              window.matchMedia("(pointer: coarse)").matches
                            )
                              ? "text-zinc-950"
                              : "text-amber-400"
                          }`}
                        />
                        <span className="hidden lg:inline">Fix Audio</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleManualResync}
                    disabled={syncStatus !== "connected"}
                    title="Re-sync local playback with room"
                    aria-label="Re-sync local playback with room"
                    className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#1A1B21] p-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40 lg:px-2.5 lg:py-1.5"
                  >
                    <RefreshCw className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
                    <span className="hidden lg:inline">Sync</span>
                  </button>
                  <HoldToConfirmButton
                    onConfirm={handleClearFile}
                    holdDuration={1200}
                    title="Hold to remove file"
                    ariaLabel="Hold to remove file"
                    fillClassName="bg-rose-500/40"
                    className="rounded-xl border border-white/10 bg-[#1A1B21] p-1.5 text-zinc-400 transition hover:border-rose-500/35 hover:bg-zinc-800 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </HoldToConfirmButton>
                </>
              )}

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
                <span className="hidden lg:inline">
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

        {/* Host Background-Tab Warning Banner */}
        {!isFullscreen && isHost && isHostTabHiddenWarning && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-3 py-1.5 text-xs text-amber-100">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                Streaming in background tab — keep Chrome unminimized (or use
                PiP) so video frames stay smooth
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {typeof document !== "undefined" &&
                document.pictureInPictureEnabled && (
                  <button
                    type="button"
                    onClick={() => void handleTogglePip()}
                    className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-400"
                  >
                    Open PiP
                  </button>
                )}
              <button
                type="button"
                onClick={() => setIsHostTabHiddenWarning(false)}
                aria-label="Dismiss background tab warning"
                className="rounded p-0.5 text-amber-300 hover:bg-amber-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Compact Obsidian & Amber Dolby/DTS Prompt & Mobile >4GB Hint Bar */}
        {!isFullscreen &&
          fileName &&
          !isTranscoding &&
          (audioReadyBanner ||
            unsupportedCodecPrompt ||
            mobileLargeFileHint) && (() => {
            const nativeAltTrack = unsupportedCodecPrompt
              ? audioTracks.find(
                  (t) =>
                    t.audioIndex !== unsupportedCodecPrompt.audioIndex &&
                    CHROME_NATIVE_AUDIO_CODECS.has(t.codec.toLowerCase())
                )
              : undefined;
            const isMobileDevice =
              typeof window !== "undefined" &&
              window.matchMedia("(pointer: coarse)").matches;

            return (
              <div className="flex flex-col border-b border-white/[0.08] bg-[#121317]">
                {(isTranscoding || audioReadyBanner || unsupportedCodecPrompt) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-100">
                    <div className="flex items-center gap-2">
                      {isTranscoding ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
                          <span>Preparing audio… {audioFixProgress}%</span>
                        </>
                      ) : audioReadyBanner ? (
                        <span className="font-medium text-emerald-300">
                          Audio ready
                        </span>
                      ) : nativeAltTrack ? (
                        <>
                          <Volume2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>
                            Dolby audio (
                            {unsupportedCodecPrompt!.codec.toUpperCase()})
                            isn&apos;t supported in browsers — switch to Track{" "}
                            {nativeAltTrack.audioIndex + 1} (
                            {formatLangLabel(nativeAltTrack.lang)}) for instant
                            sound, or convert this track
                          </span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>
                            {isMobileDevice
                              ? `Dolby / DTS audio (${unsupportedCodecPrompt!.codec.toUpperCase()}) isn't supported in mobile browsers — host from a PC or use an AAC video for instant sound.`
                              : `Dolby / DTS audio detected (${unsupportedCodecPrompt!.codec.toUpperCase()}) — tap Fix Audio (~15–20s) to enable sound`}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!audioReadyBanner && unsupportedCodecPrompt && (
                        <>
                          {nativeAltTrack ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSelectAudioTrack(nativeAltTrack)
                                }
                                className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-400"
                              >
                                Switch to Track{" "}
                                {nativeAltTrack.audioIndex + 1}
                              </button>
                              <button
                                type="button"
                                onClick={() => void repairAudioWithFFmpeg()}
                                className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/25"
                              >
                                Convert
                              </button>
                            </>
                          ) : isMobileDevice ? (
                            <button
                              type="button"
                              onClick={() => void repairAudioWithFFmpeg()}
                              className="text-[11px] font-medium text-amber-300 underline decoration-amber-400/50 underline-offset-2 transition hover:text-amber-200"
                            >
                              Convert anyway (slow)
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void repairAudioWithFFmpeg()}
                              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-400"
                            >
                              Fix Audio
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setUnsupportedCodecPrompt(null)}
                            aria-label="Dismiss audio prompt"
                            className="rounded p-0.5 text-amber-300 hover:bg-amber-500/20"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
                {mobileLargeFileHint && (
                  <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] bg-zinc-900/70 px-3 py-1 text-[11px] text-zinc-300">
                    <span>{mobileLargeFileHint}</span>
                    <button
                      type="button"
                      onClick={() => setMobileLargeFileHint(null)}
                      aria-label="Dismiss large file hint"
                      className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

        {/* Stage Area */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`relative flex w-full items-center justify-center overflow-hidden bg-black ${
            isFullscreen
              ? "huss-fs-fill-wrap h-full flex-1"
              : "aspect-video lg:aspect-auto lg:flex-1"
          }`}
        >
          {(codecError || syncError) && (
            <div className="absolute left-4 right-4 top-4 z-20 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-zinc-950/90 px-3 py-2 text-xs text-amber-200 backdrop-blur">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{codecError ?? syncError}</span>
            </div>
          )}

          {Boolean(fileName && objectUrl) && isTranscoding && (
            <div className="absolute left-1/2 top-4 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-amber-500/35 bg-[#121317]/95 px-3.5 py-1.5 text-xs font-medium text-amber-200 shadow-xl backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
              <span>Fixing audio compatibility... {audioFixProgress}%</span>
              <button
                type="button"
                onClick={handleCancelAudioFix}
                className="rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-white/20"
              >
                Cancel
              </button>
            </div>
          )}

          {objectUrl ? (
            <video
              ref={videoRef}
              src={objectUrl}
              playsInline
              onLoadedMetadata={() => {
                const videoEl = videoRef.current;
                if (videoEl) {
                  videoEl.volume = volumeRef.current;
                  videoEl.muted = mutedRef.current;
                  if (pendingRestoreRef.current) {
                    const { time, play } = pendingRestoreRef.current;
                    pendingRestoreRef.current = null;
                    if (Number.isFinite(time) && time > 0) {
                      try {
                        videoEl.currentTime = time;
                      } catch {
                        // Ignore seek errors
                      }
                    }
                    if (play) {
                      safePlay(videoEl);
                    }
                  }
                  onTimeUpdate?.(
                    videoEl.currentTime || 0,
                    Number.isFinite(videoEl.duration) ? videoEl.duration : 0
                  );
                }
                if (channelRef.current && syncStatus === "connected") {
                  void channelRef.current.send({
                    type: "broadcast",
                    event: "request-file-sync",
                    payload: { senderId: clientId },
                  });
                }
              }}
              onTimeUpdate={() => {
                const videoEl = videoRef.current;
                if (!videoEl) return;
                const cur = videoEl.currentTime || 0;
                const dur = Number.isFinite(videoEl.duration)
                  ? videoEl.duration
                  : 0;
                onTimeUpdate?.(cur, dur);

                // Sync altAudioEl drift (> 0.25s)
                const altEl = altAudioRef.current;
                if (
                  altEl &&
                  isAltAudioActiveRef.current &&
                  !videoEl.paused
                ) {
                  if (altEl.paused) {
                    altEl.currentTime = cur;
                    safePlay(altEl);
                  } else if (Math.abs((altEl.currentTime || 0) - cur) > 0.25) {
                    altEl.currentTime = cur;
                  }
                }

                // Update host subtitle overlay only when cue text actually changes
                if (activeSubCuesRef.current.length > 0) {
                  const cue = findActiveCueText(activeSubCuesRef.current, cur);
                  setActiveCueText((prev) => (prev === cue ? prev : cue));
                }

                const now = Date.now();
                if (!videoEl.paused && now - lastProgressSentRef.current > 1000) {
                  lastProgressSentRef.current = now;
                  broadcastEvent("progress", {
                    playing: true,
                    currentTime: cur,
                    duration: dur,
                  });
                }

                if (
                  !videoEl.paused &&
                  cur > 1.5 &&
                  !isAltAudioActiveRef.current &&
                  !audioFixedRef.current &&
                  !isTranscodingRef.current &&
                  typeof videoEl.webkitAudioDecodedByteCount === "number" &&
                  videoEl.webkitAudioDecodedByteCount === 0
                ) {
                  void repairAudioWithFFmpeg();
                }
              }}
              onPlay={handlePlay}
              onPause={handlePause}
              onSeeked={handleSeeked}
              onError={() =>
                setCodecError(
                  "This browser cannot natively decode this file's video/audio codec (common with some .mkv HEVC/AC3 files). Try Chrome/Edge, or play it in VLC/MPV and use Screen Share."
                )
              }
              style={
                isFullscreen
                  ? {
                      objectFit: zoomMode === "fill" ? "cover" : "contain",
                      transform:
                        zoomMode === "cinema"
                          ? `scale(${cinemaScale})`
                          : undefined,
                      transformOrigin: "center center",
                    }
                  : undefined
              }
              className={`h-full w-full cursor-pointer touch-manipulation bg-black ${
                isFullscreen ? "huss-fs-video" : "object-contain"
              }`}
            />
          ) : isReceivingStream ? (
            <div
              data-video-surface="true"
              onClick={() => {
                if (!isFullscreen || !onCycleZoom) return;
                const now = Date.now();
                if (now - lastTapZoomRef.current < 320) {
                  onCycleZoom();
                  lastTapZoomRef.current = 0;
                } else {
                  lastTapZoomRef.current = now;
                }
              }}
              className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-black ${
                isFullscreen ? "huss-fs-fill-wrap" : ""
              }`}
            >
              <video
                ref={guestVideoRef}
                playsInline
                autoPlay
                muted
                style={
                  isFullscreen
                    ? {
                        objectFit: zoomMode === "fill" ? "cover" : "contain",
                        transform:
                          zoomMode === "cinema"
                            ? `scale(${cinemaScale})`
                            : undefined,
                        transformOrigin: "center center",
                      }
                    : undefined
                }
                className={`h-full w-full ${
                  isFullscreen ? "huss-fs-video" : "object-contain"
                }`}
              />
              {!isHost && qualityBadgeLabel && (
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
                  {qualityBadgeLabel}
                </div>
              )}
              {autoplayBlocked && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleGuestUnlockAutoplay();
                  }}
                  className="absolute z-30 inline-flex items-center gap-2 rounded-full bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 shadow-[0_0_24px_rgba(245,158,11,0.5)] transition hover:bg-amber-400 active:scale-95"
                >
                  <Volume2 className="h-4 w-4" />
                  Tap to Watch &amp; Unmute
                </button>
              )}
            </div>
          ) : isHost ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              className={`mx-4 flex max-w-md cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed px-6 py-7 text-center transition ${
                isDragging
                  ? "border-amber-500 bg-amber-500/10"
                  : "border-white/15 bg-[#121317]/70 hover:border-amber-500/40 hover:bg-[#121317]"
              }`}
            >
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#1A1B21] text-amber-500 shadow-lg">
                <FileVideo className="h-6 w-6" />
              </div>
              <h2 className="font-heading text-sm font-semibold text-zinc-100 sm:text-base">
                Drop a Local Video or Click to Browse
              </h2>
              <p className="mt-1.5 text-xs text-zinc-400">
                Streams live from your browser to everyone in the room (
                <code className="font-mono text-zinc-300">.mp4</code>,{" "}
                <code className="font-mono text-zinc-300">.webm</code>,{" "}
                <code className="font-mono text-zinc-300">.mkv</code>,{" "}
                <code className="font-mono text-zinc-300">.mov</code>) — guests
                don&apos;t need the file.
              </p>
              <div className="mt-3.5 flex items-start gap-1.5 rounded-lg border border-white/10 bg-zinc-950/70 px-3 py-2 text-left text-[11px] text-zinc-400">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span>
                  Unsupported <code className="font-mono">.mkv</code> audio is
                  auto-repaired in-browser, or use{" "}
                  <strong className="text-zinc-200">Screen Share</strong> with
                  VLC.
                </span>
              </div>
            </div>
          ) : (
            <div className="mx-4 flex max-w-sm flex-col items-center px-6 py-7 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121317] text-amber-500 shadow-lg">
                <Radio className="h-6 w-6 animate-pulse" />
              </div>
              <h2 className="font-heading text-sm font-semibold text-zinc-100 sm:text-base">
                Waiting for host to stream a local video...
              </h2>
              <p className="mt-1.5 text-xs text-zinc-400">
                Once the host starts a movie, it will play here automatically
                with audio.
              </p>
            </div>
          )}

          {/* Host Subtitle Overlay (rendered cleanly above bottom control bar) */}
          {objectUrl && activeCueText && (
            <div
              className={`pointer-events-none absolute left-1/2 z-20 max-w-[88%] -translate-x-1/2 whitespace-pre-line rounded-lg bg-black/75 px-3 py-1.5 text-center text-xs font-semibold leading-snug text-white shadow-lg backdrop-blur-sm sm:text-sm ${
                isFullscreen ? "bottom-16" : "bottom-3 lg:bottom-14"
              }`}
            >
              {activeCueText}
            </div>
          )}

          {/* True-centered Play/Pause Flash & Fullscreen Center Overlay */}
          {objectUrl && centerFlash && !showCenterControls && (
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

          {objectUrl && showCenterControls && (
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
  }
);

export default LocalFilePlayer;
