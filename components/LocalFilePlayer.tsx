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
  ConnectionState,
  LocalTrackPublication,
  RemoteAudioTrack,
  RemoteTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import {
  getSupabaseClient,
  isPublishableKey,
  isSupabaseConfigured,
} from "@/lib/supabase";
import { safePlay } from "@/lib/media";
import type { CinemaPlayerHandle } from "@/components/SyncedPlayer";
import {
  AlertCircle,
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

interface LocalFilePlayerProps {
  roomId: string;
  username: string;
  room?: Room | null;
  isHost?: boolean;
  isActiveMode?: boolean;
  isFullscreen?: boolean;
  showCenterControls?: boolean;
  centerFlash?: "play" | "pause" | null;
  onCenterTogglePlay?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
}

interface WebKitVideoElement extends HTMLVideoElement {
  webkitAudioDecodedByteCount?: number;
}

type StreamQuality = "480p" | "540p" | "720p";

const QUALITY_CONFIG: Record<
  StreamQuality,
  { maxW: number; maxH: number; maxBitrate: number }
> = {
  "480p": { maxW: 854, maxH: 480, maxBitrate: 800_000 },
  "540p": { maxW: 960, maxH: 540, maxBitrate: 1_200_000 },
  "720p": { maxW: 1280, maxH: 720, maxBitrate: 2_000_000 },
};

interface VideoAudioPipeline {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  dest: MediaStreamAudioDestinationNode;
}

// Keep at most one MediaElementAudioSourceNode per <video> DOM element
const videoAudioMap = new WeakMap<HTMLVideoElement, VideoAudioPipeline>();

interface FFmpegInstance {
  on: (
    event: "progress",
    cb: (data: { progress: number; time: number }) => void
  ) => void;
  load: (config: { coreURL: string; wasmURL: string }) => Promise<void>;
  writeFile: (path: string, data: Uint8Array) => Promise<void>;
  exec: (args: string[]) => Promise<number>;
  readFile: (path: string) => Promise<Uint8Array | string>;
  deleteFile: (path: string) => Promise<void>;
  terminate: () => void;
}

interface FFmpegWASMGlobal {
  FFmpeg: new () => FFmpegInstance;
}

declare global {
  interface Window {
    FFmpegWASM?: FFmpegWASMGlobal;
  }
}

let ffmpegScriptPromise: Promise<FFmpegWASMGlobal> | null = null;

function loadFFmpegRuntime(): Promise<FFmpegWASMGlobal> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Window unavailable"));
  }
  if (window.FFmpegWASM?.FFmpeg) {
    return Promise.resolve(window.FFmpegWASM);
  }
  if (ffmpegScriptPromise) {
    return ffmpegScriptPromise;
  }

  ffmpegScriptPromise = new Promise<FFmpegWASMGlobal>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/ffmpeg/ffmpeg.js";
    script.async = true;
    script.onload = () => {
      if (window.FFmpegWASM?.FFmpeg) {
        resolve(window.FFmpegWASM);
      } else {
        ffmpegScriptPromise = null;
        reject(new Error("FFmpegWASM failed to initialize"));
      }
    };
    script.onerror = () => {
      ffmpegScriptPromise = null;
      reject(new Error("Failed to load /ffmpeg/ffmpeg.js"));
    };
    document.head.appendChild(script);
  });

  return ffmpegScriptPromise;
}

const DRIFT_THRESHOLD_SECONDS = 1.5;
const TWO_GB_BYTES = 2 * 1024 * 1024 * 1024;
const LOCAL_FILE_VIDEO_NAME = "local-file-video";
const LOCAL_FILE_AUDIO_NAME = "local-file-audio";

const LocalFilePlayer = forwardRef<CinemaPlayerHandle, LocalFilePlayerProps>(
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
      onCenterTogglePlay,
      onPlayingChange,
      onTimeUpdate,
    },
    ref
  ) {
    const videoRef = useRef<WebKitVideoElement | null>(null);
    const guestVideoRef = useRef<HTMLVideoElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const channelRef = useRef<RealtimeChannel | null>(null);
    const isRemoteRef = useRef(false);

    const publishedPubsRef = useRef<LocalTrackPublication[]>([]);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const canvasVideoTrackRef = useRef<MediaStreamTrack | null>(null);
    const workerRef = useRef<Worker | null>(null);
    const workerUrlRef = useRef<string | null>(null);
    const lastDrawnTimeRef = useRef<number>(-1);
    const isPublishingRef = useRef(false);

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
    const [isPipActive, setIsPipActive] = useState(false);
    const [streamQuality, setStreamQuality] = useState<StreamQuality>("540p");
    const [autoplayBlocked, setAutoplayBlocked] = useState(false);
    const [isTranscoding, setIsTranscoding] = useState(false);
    const [audioFixProgress, setAudioFixProgress] = useState(0);
    const [syncStatus, setSyncStatus] = useState<
      "connected" | "connecting" | "error" | "unconfigured"
    >(() => (isSupabaseConfigured() ? "connecting" : "unconfigured"));
    const [syncError, setSyncError] = useState<string | null>(null);
    const [codecError, setCodecError] = useState<string | null>(null);

    const selectedFileRef = useRef<File | null>(null);
    const isTranscodingRef = useRef(false);
    const audioFixedRef = useRef(false);
    const pendingRestoreRef = useRef<{ time: number; play: boolean } | null>(
      null
    );
    const playingRef = useRef(playing);
    const volumeRef = useRef(1);
    const mutedRef = useRef(false);
    const lastProgressSentRef = useRef(0);
    const guestTimeRef = useRef({ current: 0, duration: 0 });
    const onTimeUpdateRef = useRef(onTimeUpdate);
    useEffect(() => {
      onTimeUpdateRef.current = onTimeUpdate;
    }, [onTimeUpdate]);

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

      const handleRoomEvent = (
        ...args: unknown[]
      ) => {
        // Ignore events emitted for the local participant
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

    // Guest return-to-tab auto-resume (prevents frozen video after switching apps/tabs on Android)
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

      document.addEventListener("visibilitychange", handleVisibility);
      return () => {
        document.removeEventListener("visibilitychange", handleVisibility);
      };
    }, [isReceivingStream, room]);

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

    const stopDrawLoop = useCallback(() => {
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

      setIsBroadcasting(false);
    }, [room, stopDrawLoop]);

    // Crash-safe 480p/540p/720p <canvas> + Web Worker frame pacer + Web Audio API + VP8
    const startBroadcast = useCallback(
      async (qualityOverride?: StreamQuality) => {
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

        const activeQuality = qualityOverride ?? streamQuality;
        const { maxW, maxH, maxBitrate } = QUALITY_CONFIG[activeQuality];

        try {
          await stopBroadcast();

          // 1. Scale offscreen <canvas> to fit target resolution with even dimensions
          const srcW = videoEl.videoWidth || maxW;
          const srcH = videoEl.videoHeight || maxH;
          const scale = Math.min(1, maxW / srcW, maxH / srcH);
          const targetW = Math.max(2, Math.floor((srcW * scale) / 2) * 2);
          const targetH = Math.max(2, Math.floor((srcH * scale) / 2) * 2);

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

          // Capture with captureStream(0) + manual requestFrame() if supported, else captureStream(30)
          let canvasStream = canvas.captureStream(0);
          let videoTrack = canvasStream.getVideoTracks()[0] as
            | (MediaStreamTrack & { requestFrame?: () => void })
            | undefined;

          if (!videoTrack || typeof videoTrack.requestFrame !== "function") {
            videoTrack?.stop();
            canvasStream = canvas.captureStream(30);
            videoTrack = canvasStream.getVideoTracks()[0];
          }

          if (!videoTrack) {
            throw new Error("Failed to capture video track from canvas");
          }
          videoTrack.contentHint = "motion";
          canvasVideoTrackRef.current = videoTrack;

          // Draw initial frame if ready
          if (videoEl.readyState >= 2) {
            ctx2d.drawImage(videoEl, 0, 0, targetW, targetH);
            lastDrawnTimeRef.current = videoEl.currentTime;
            videoTrack.requestFrame?.();
          }

          // Start 30fps inline Web Worker frame pacer (resistant to background-tab timer throttling)
          const workerCode = `
            let timer = null;
            self.onmessage = (e) => {
              if (e.data === "start") {
                if (timer) clearInterval(timer);
                timer = setInterval(() => self.postMessage("tick"), 1000 / 30);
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

          const activeTrack = videoTrack;
          worker.onmessage = () => {
            if (
              !videoEl.paused &&
              videoEl.readyState >= 2 &&
              videoEl.currentTime !== lastDrawnTimeRef.current
            ) {
              ctx2d.drawImage(videoEl, 0, 0, targetW, targetH);
              lastDrawnTimeRef.current = videoEl.currentTime;
              activeTrack.requestFrame?.();
            }
          };
          worker.postMessage("start");

          // 2. Web Audio API capture (at most once per <video> element via WeakMap)
          let pipeline = videoAudioMap.get(videoEl);
          if (!pipeline) {
            const AudioCtx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext: typeof AudioContext })
                .webkitAudioContext;
            const ctx = new AudioCtx();
            const source = ctx.createMediaElementSource(videoEl);
            const dest = ctx.createMediaStreamDestination();
            source.connect(ctx.destination);
            source.connect(dest);
            pipeline = { ctx, source, dest };
            videoAudioMap.set(videoEl, pipeline);
          }
          await pipeline.ctx.resume();
          const audioTrack = pipeline.dest.stream.getAudioTracks()[0];

          // 3. Publish to LiveKit with software-safe VP8 & maintain-framerate
          const pubs: LocalTrackPublication[] = [];
          const videoPub = await room.localParticipant.publishTrack(
            videoTrack,
            {
              name: LOCAL_FILE_VIDEO_NAME,
              source: Track.Source.Unknown,
              simulcast: false,
              videoCodec: "vp8",
              degradationPreference: "maintain-framerate",
              videoEncoding: {
                maxBitrate,
                maxFramerate: 30,
              },
            }
          );
          pubs.push(videoPub);

          if (audioTrack) {
            const audioPub = await room.localParticipant.publishTrack(
              audioTrack,
              {
                name: LOCAL_FILE_AUDIO_NAME,
                source: Track.Source.Unknown,
                dtx: false,
                red: true,
              }
            );
            pubs.push(audioPub);
          }

          publishedPubsRef.current = pubs;
          setIsBroadcasting(true);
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
      [room, objectUrl, isActiveMode, streamQuality, stopBroadcast]
    );

    // Unpublish if host switches away from Local File mode
    useEffect(() => {
      if (!isActiveMode && isBroadcasting) {
        void stopBroadcast();
      }
    }, [isActiveMode, isBroadcasting, stopBroadcast]);

    // Cleanup on unmount
    useEffect(() => {
      return () => {
        void stopBroadcast();
      };
    }, [stopBroadcast]);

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
          } catch {
            // Ignore seek errors before metadata loads
          }
        },
        setVolume: (vol: number) => {
          const clamped = Math.max(0, Math.min(1, vol));
          volumeRef.current = clamped;
          if (videoRef.current) {
            videoRef.current.volume = clamped;
          }
          const audioTrack = remoteAudioTrackObjRef.current;
          if (audioTrack) {
            audioTrack.setVolume(mutedRef.current ? 0 : clamped);
          }
        },
        setMuted: (muted: boolean) => {
          mutedRef.current = muted;
          if (videoRef.current) {
            videoRef.current.muted = muted;
          }
          const audioTrack = remoteAudioTrackObjRef.current;
          if (audioTrack) {
            audioTrack.setVolume(muted ? 0 : volumeRef.current);
          }
        },
      }),
      []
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

          // Guest receiving LiveKit stream: update progress bar state directly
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

    const repairAudioWithFFmpeg = useCallback(async () => {
      const file = selectedFileRef.current;
      if (!file || isTranscodingRef.current) return;

      if (file.size > TWO_GB_BYTES) {
        setCodecError(
          "This file is over 2 GB. In-browser audio repair may exceed browser memory — consider using Screen Share with VLC."
        );
        audioFixedRef.current = true;
        return;
      }

      isTranscodingRef.current = true;
      setIsTranscoding(true);
      setAudioFixProgress(0);
      setCodecError(null);

      try {
        const [{ FFmpeg }, { fetchFile, toBlobURL }] = await Promise.all([
          loadFFmpegRuntime(),
          import("@ffmpeg/util"),
        ]);

        const ffmpeg = new FFmpeg();
        ffmpeg.on("progress", ({ progress }) => {
          const pct = Math.min(99, Math.max(0, Math.round(progress * 100)));
          setAudioFixProgress(pct);
        });

        const baseURL = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd";
        await ffmpeg.load({
          coreURL: await toBlobURL(
            `${baseURL}/ffmpeg-core.js`,
            "text/javascript"
          ),
          wasmURL: await toBlobURL(
            `${baseURL}/ffmpeg-core.wasm`,
            "application/wasm"
          ),
        });

        const extMatch = file.name.match(/\.([a-zA-Z0-9]+)$/);
        const ext = extMatch?.[1]?.toLowerCase() || "mkv";
        const inputName = `input.${ext}`;

        await ffmpeg.writeFile(inputName, await fetchFile(file));
        await ffmpeg.exec([
          "-i",
          inputName,
          "-c:v",
          "copy",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "output.mp4",
        ]);

        const outputData = await ffmpeg.readFile("output.mp4");
        const bytes =
          outputData instanceof Uint8Array
            ? new Uint8Array(outputData)
            : new TextEncoder().encode(String(outputData));

        const repairedBlob = new Blob([bytes], { type: "video/mp4" });
        const repairedUrl = URL.createObjectURL(repairedBlob);

        try {
          await ffmpeg.deleteFile(inputName);
          await ffmpeg.deleteFile("output.mp4");
          ffmpeg.terminate();
        } catch {
          // Ignore cleanup errors
        }

        const currentVideo = videoRef.current;
        pendingRestoreRef.current = {
          time: currentVideo?.currentTime ?? 0,
          play: currentVideo ? !currentVideo.paused : false,
        };

        await stopBroadcast();
        audioFixedRef.current = true;
        setObjectUrl((prevUrl) => {
          if (prevUrl) URL.revokeObjectURL(prevUrl);
          return repairedUrl;
        });
      } catch (err) {
        console.warn("FFmpeg audio repair failed:", err);
        audioFixedRef.current = true;
        setCodecError(
          "Could not repair audio in-browser (file may be too large or use an unsupported stream). Try Screen Share with VLC."
        );
      } finally {
        isTranscodingRef.current = false;
        setIsTranscoding(false);
        setAudioFixProgress(0);
      }
    }, [stopBroadcast]);

    const handleFile = (file: File) => {
      setCodecError(null);
      selectedFileRef.current = file;
      audioFixedRef.current = false;
      pendingRestoreRef.current = null;
      void stopBroadcast();

      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }

      const url = URL.createObjectURL(file);
      setFileName(file.name);
      setObjectUrl(url);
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
      void stopBroadcast();
      selectedFileRef.current = null;
      audioFixedRef.current = false;
      pendingRestoreRef.current = null;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      setObjectUrl(null);
      setFileName(null);
      setCodecError(null);
      setPlaying(false);
      onTimeUpdate?.(0, 0);
    };

    const handlePlay = () => {
      if (isRemoteRef.current) return;
      setPlaying(true);
      broadcastEvent("play", { playing: true });
    };

    const handlePause = () => {
      if (isRemoteRef.current) return;
      setPlaying(false);
      broadcastEvent("pause", { playing: false });
    };

    const handleSeeked = () => {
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
        // Ignore PiP errors if browser blocks or video isn't ready
      }
    };

    const streamerName = remoteStreamState.streamerName;

    return (
      <div
        className={`flex w-full flex-col bg-[#050507] ${
          isFullscreen ? "h-full" : "lg:h-full"
        }`}
      >
        {/* Top Toolbar (hidden in fullscreen) */}
        {!isFullscreen && (
          <div className="flex flex-nowrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#121317] px-2.5 py-1 text-xs lg:px-4 lg:py-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 lg:gap-2">
              <FileVideo className="h-4 w-4 shrink-0 text-amber-500" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200">
                {objectUrl
                  ? fileName
                  : isReceivingStream
                  ? `Watching ${streamerName}'s stream`
                  : "No local video selected"}
              </span>
              {isBroadcasting && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span className="hidden sm:inline">Streaming to room</span>
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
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

              {!isReceivingStream && (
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

              {objectUrl && (
                <>
                  {isHost && room && room.state === ConnectionState.Connected && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const order: StreamQuality[] = [
                            "480p",
                            "540p",
                            "720p",
                          ];
                          const next =
                            order[
                              (order.indexOf(streamQuality) + 1) % order.length
                            ];
                          setStreamQuality(next);
                          if (isBroadcasting) {
                            void startBroadcast(next);
                          }
                        }}
                        title={`Stream quality: ${streamQuality} (click to switch 480p / 540p / 720p)`}
                        className="shrink-0 rounded-lg border border-white/10 bg-[#1A1B21] px-2 py-1 text-[10px] font-semibold text-zinc-300 transition hover:bg-zinc-800"
                      >
                        {streamQuality}
                      </button>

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
                    className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#1A1B21] p-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40 lg:px-2.5 lg:py-1.5"
                  >
                    <Volume2 className="h-3.5 w-3.5 text-amber-400 lg:h-3 lg:w-3" />
                    <span className="hidden lg:inline">Fix Audio</span>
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
                  <button
                    type="button"
                    onClick={handleClearFile}
                    title="Remove file"
                    aria-label="Remove file"
                    className="rounded-xl border border-white/10 bg-[#1A1B21] p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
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
              ? "h-full flex-1"
              : "aspect-video lg:aspect-auto lg:flex-1"
          }`}
        >
          {(codecError || syncError) && (
            <div className="absolute left-4 right-4 top-4 z-20 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-zinc-950/90 px-3 py-2 text-xs text-amber-200 backdrop-blur">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{codecError ?? syncError}</span>
            </div>
          )}

          {isTranscoding && (
            <div className="pointer-events-none absolute left-1/2 top-4 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-500/35 bg-[#121317]/90 px-3.5 py-1.5 text-xs font-medium text-amber-200 shadow-xl backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
              <span>Fixing audio compatibility... {audioFixProgress}%</span>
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
              className="h-full w-full cursor-pointer bg-black object-contain"
            />
          ) : isReceivingStream ? (
            <div
              data-video-surface="true"
              className="relative flex h-full w-full items-center justify-center bg-black"
            >
              <video
                ref={guestVideoRef}
                playsInline
                autoPlay
                muted
                className="h-full w-full object-contain"
              />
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
                Once the host picks a movie, it will stream right here
                automatically with audio.
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#1A1B21] px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800"
              >
                <Upload className="h-3 w-3 text-amber-400" />
                Or load a video file yourself
              </button>
            </div>
          )}

          {/* True-centered Play/Pause Flash & Fullscreen Center Overlay (scoped strictly to video stage) */}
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
