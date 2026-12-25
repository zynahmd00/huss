"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  Check,
  ChevronLeft,
  ClipboardPaste,
  Copy,
  Headphones,
  Link2,
  ListMusic,
  Lock,
  Maximize2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Share2,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import {
  cleanAudioFileTitle,
  extractYouTubeId,
  getYouTubeThumbnailUrl,
  loadYouTubeIframeAPI,
  validateRemoteMediaUrl,
  type YTPlayerInstance,
} from "@/lib/mediaUrl";
import { safePlay } from "@/lib/media";
import { type ScreenAudioBitrate } from "@/lib/screenShareConfig";
import HoldToConfirmButton from "@/components/HoldToConfirmButton";
import ScallopedArtworkPlayer, {
  ScallopedThumb,
} from "@/components/ScallopedArtworkPlayer";
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";

export const MUSIC_AUDIO_TRACK_NAME = "huss-music-audio";
const MUSIC_AUDIO_STREAM_NAME = "huss-music-stream";
const DRIFT_THRESHOLD_SEC = 0.9;

type TrackKind = "youtube" | "direct" | "local";
type RepeatMode = "off" | "one" | "all";
type ViewMode = "song" | "video";
type MobilePanel = "player" | "queue";
type AddTab = "link" | "local";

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
}

type CapturableAudioElement = HTMLAudioElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const rounded = Math.floor(sec);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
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
}: ListenTogetherPlayerProps) {
  const localIdentity = room?.localParticipant?.identity ?? username;
  // Never trust participant.metadata.isHost — strictly compare server-issued hostIdentity
  const isVerifiedHost = Boolean(
    isHost || (hostIdentity && room?.localParticipant?.identity === hostIdentity)
  );

  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [currentTrack, setCurrentTrack] = useState<MusicQueueItem | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [shuffle, setShuffle] = useState(false);
  const [allowGuestsControl, setAllowGuestsControl] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("song");
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("player");

  // Add Track sheet + Share popover + Mobile volume popover
  const [showAddSheet, setShowAddSheet] = useState(false);
  const [addTab, setAddTab] = useState<AddTab>("link");
  const [showShareMenu, setShowShareMenu] = useState(false);
  const [showMobileVolume, setShowMobileVolume] = useState(false);

  // Independent local music volume (never alters friends' voice volume)
  const [musicVolume, setMusicVolume] = useState(0.85);
  const [musicMuted, setMusicMuted] = useState(false);

  // Audio publish quality for Local Audio streaming (tucked inside Add Track -> Local Audio)
  const [audioBitrate, setAudioBitrate] = useState<ScreenAudioBitrate>(128_000);
  const [redEnabled, setRedEnabled] = useState(true);

  // Input & feedback state
  const [urlInput, setUrlInput] = useState("");
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [artworkLoaded, setArtworkLoaded] = useState(false);
  const [isReceivingLocalAudio, setIsReceivingLocalAudio] = useState(false);
  const [isPublishingLocalAudio, setIsPublishingLocalAudio] = useState(false);
  const [localAudioUrl, setLocalAudioUrl] = useState<string | null>(null);

  const canControl = isVerifiedHost || allowGuestsControl;
  const activeYoutubeId =
    currentTrack?.kind === "youtube" ? currentTrack.youtubeId ?? null : null;

  const progressPercent =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  const nextUpTrack = (() => {
    if (queue.length === 0) return null;
    if (!currentTrack) return queue[0];
    const idx = queue.findIndex((item) => item.id === currentTrack.id);
    if (idx >= 0 && idx < queue.length - 1) return queue[idx + 1];
    if (repeatMode === "all" && queue.length > 0) return queue[0];
    return queue.find((item) => item.id !== currentTrack.id) ?? null;
  })();

  const channelRef = useRef<RealtimeChannel | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const directAudioRef = useRef<CapturableAudioElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteTrackObjRef = useRef<RemoteAudioTrack | null>(null);
  const publishedMusicPubRef = useRef<LocalTrackPublication | null>(null);
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const localObjectUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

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

  const { scrollRef: mobileQueueScrollRef, contentRef: mobileQueueContentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const {
    scrollRef: desktopQueueScrollRef,
    contentRef: desktopQueueContentRef,
  } = useElasticOverscroll<HTMLDivElement, HTMLDivElement>();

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

  // Reset artwork skeleton whenever track changes
  useEffect(() => {
    const id = window.setTimeout(() => setArtworkLoaded(false), 0);
    return () => window.clearTimeout(id);
  }, [currentTrack?.id, currentTrack?.thumbnailUrl]);

  // Cleanly stop & unpublish ONLY "huss-music-audio" (never touches Microphone or ScreenShareAudio)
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
      try {
        localAudioTrackRef.current.stop();
      } catch {
        // Ignore
      }
      localAudioTrackRef.current = null;
    }
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
      localObjectUrlRef.current = null;
    }
    setLocalAudioUrl(null);
    setIsPublishingLocalAudio(false);
  }, [room]);

  // Stop local audio when leaving Listen Together mode or unmounting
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
      if (pub.trackName === MUSIC_AUDIO_TRACK_NAME) {
        attachRemoteMusic(track);
      }
    };
    const onUnsub = (track: RemoteTrack, pub: { trackName?: string }) => {
      if (pub.trackName === MUSIC_AUDIO_TRACK_NAME) {
        detachRemoteMusic(track);
      }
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

  const applySeekInternal = useCallback((targetTime: number) => {
    const safeTime = Math.max(0, targetTime);
    setCurrentTime(safeTime);
    currentTimeRef.current = safeTime;
    const track = currentTrackRef.current;
    if (!track) return;
    if (track.kind === "youtube" && ytPlayerRef.current) {
      try {
        const cur = ytPlayerRef.current.getCurrentTime() || 0;
        if (Math.abs(cur - safeTime) > DRIFT_THRESHOLD_SEC) {
          ytPlayerRef.current.seekTo(safeTime, true);
        }
      } catch {
        // Ignore transient YT error
      }
    } else if (directAudioRef.current) {
      const cur = directAudioRef.current.currentTime || 0;
      if (Math.abs(cur - safeTime) > DRIFT_THRESHOLD_SEC) {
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

      if (autoEnded && repeatModeRef.current === "one" && cur) {
        return cur;
      }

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

      if (idx >= 0 && idx < list.length - 1) {
        return list[idx + 1];
      }
      if (repeatModeRef.current === "all" || !autoEnded) {
        return list[0];
      }
      return null;
    },
    []
  );

  const playTrackItem = useCallback(
    (item: MusicQueueItem | null, startAt = 0, broadcast = true) => {
      setCurrentTrack(item);
      currentTrackRef.current = item;
      setCurrentTime(startAt);
      currentTimeRef.current = startAt;
      setDuration(0);
      setPlaying(Boolean(item));
      playingRef.current = Boolean(item);
      if (broadcast) {
        sendMusicState({
          currentTrack: item,
          playing: Boolean(item),
          currentTime: startAt,
          duration: 0,
        });
      }
    },
    [sendMusicState]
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
    if (!canControl || !currentTrackRef.current) return;
    const nextPlaying = !playingRef.current;
    setPlaying(nextPlaying);
    playingRef.current = nextPlaying;
    if (currentTrackRef.current.kind === "youtube" && ytPlayerRef.current) {
      try {
        if (nextPlaying) ytPlayerRef.current.playVideo();
        else ytPlayerRef.current.pauseVideo();
      } catch {
        // Ignore
      }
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
      if (next) {
        playTrackItem(next, 0, true);
      }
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

    // Note: Client-side MVP enforcement matching Huss's current public anon Supabase Realtime tradeoff.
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
        if (data.currentTrack !== undefined) {
          setCurrentTrack(data.currentTrack);
          currentTrackRef.current = data.currentTrack;
        }
        if (typeof data.playing === "boolean") {
          setPlaying(data.playing);
          playingRef.current = data.playing;
        }
        if (typeof data.currentTime === "number") {
          const latency =
            data.playing && data.sentAt
              ? Math.max(0, (Date.now() - data.sentAt) / 1000)
              : 0;
          applySeekInternal(data.currentTime + latency);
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
          setQueue(data.queue);
          queueRef.current = data.queue;
        }
        if (data.currentTrack !== undefined) {
          setCurrentTrack(data.currentTrack);
          currentTrackRef.current = data.currentTrack;
        }
        if (typeof data.playing === "boolean") {
          setPlaying(data.playing);
          playingRef.current = data.playing;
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
    sendMusicState,
    sendQueueSnapshot,
    applySeekInternal,
  ]);

  // Persistent YouTube IFrame API: instantiate ONLY when activeYoutubeId changes (NEVER on viewMode change!)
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
            autoplay: playingRef.current ? 1 : 0,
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
              if (currentTimeRef.current > 0) {
                ev.target.seekTo(currentTimeRef.current, true);
              }
              if (playingRef.current) ev.target.playVideo();
            },
            onStateChange: (ev) => {
              if (ev.data === YT.PlayerState.ENDED) {
                handleTrackEndedRef.current();
                return;
              }
              if (isRemoteActionRef.current) return;
              if (ev.data === YT.PlayerState.PLAYING) {
                setPlaying(true);
                playingRef.current = true;
                const d = ev.target.getDuration?.() ?? 0;
                if (d > 0) setDuration(d);
              } else if (ev.data === YT.PlayerState.PAUSED) {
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

  // Progress poll for YouTube scrubber
  useEffect(() => {
    if (!activeYoutubeId) return;
    const id = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p) return;
      try {
        const t = p.getCurrentTime?.() ?? 0;
        const d = p.getDuration?.() ?? 0;
        if (Number.isFinite(t)) {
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
    }, 500);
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
        artist: `Huss • Added by ${currentTrack.addedBy}`,
        album: "Listen Together",
        artwork: currentTrack.thumbnailUrl
          ? [{ src: currentTrack.thumbnailUrl, sizes: "480x360" }]
          : [],
      });
      navigator.mediaSession.setActionHandler("play", () => handlePlayPause());
      navigator.mediaSession.setActionHandler("pause", () => handlePlayPause());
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

  const handleAddLink = async (e: React.FormEvent) => {
    e.preventDefault();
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

    const nextQueue = [...queueRef.current, item];
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    setUrlInput("");
    setShowAddSheet(false);

    if (!currentTrackRef.current) {
      playTrackItem(item, 0, true);
      sendQueueSnapshot(nextQueue, item, true, 0);
    } else {
      sendQueueSnapshot(nextQueue);
    }
  };

  const handleLocalAudioFile = async (file: File) => {
    if (!canControl) return;
    setLocalError(null);
    await stopLocalAudioBroadcast();

    const url = URL.createObjectURL(file);
    localObjectUrlRef.current = url;
    setLocalAudioUrl(url);

    const item: MusicQueueItem = {
      id:
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`,
      kind: "local",
      title: cleanAudioFileTitle(file.name) || file.name,
      url: "local-audio",
      addedBy: username || "Guest",
      addedByIdentity: localIdentity,
    };

    const nextQueue = [...queueRef.current, item];
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    setShowAddSheet(false);
    playTrackItem(item, 0, true);
    sendQueueSnapshot(nextQueue, item, true, 0);

    window.setTimeout(async () => {
      const audioEl = directAudioRef.current;
      if (!audioEl) return;
      audioEl.src = url;
      audioEl.volume = musicMutedRef.current ? 0 : musicVolumeRef.current;
      audioEl.muted = musicMutedRef.current;
      safePlay(audioEl);

      if (!room || room.state !== ConnectionState.Connected) return;

      const captureFn =
        audioEl.captureStream?.bind(audioEl) ??
        audioEl.mozCaptureStream?.bind(audioEl);
      if (!captureFn) {
        setLocalError(
          "Your browser doesn't support streaming local audio files. Use Paste Link or Local File video mode instead."
        );
        return;
      }

      try {
        const stream = captureFn();
        const rawTrack = stream.getAudioTracks()[0];
        if (!rawTrack) {
          setLocalError("Could not capture audio track from this file.");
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
            // Proceed with browser default constraints
          }
        }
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
      } catch (err) {
        setLocalError(
          err instanceof Error
            ? `Audio stream failed: ${err.message}`
            : "Could not publish local audio to room."
        );
      }
    }, 60);
  };

  const handleRemoveQueueItem = (id: string) => {
    if (!canControl) return;
    const nextQueue = queueRef.current.filter((item) => item.id !== id);
    setQueue(nextQueue);
    queueRef.current = nextQueue;
    sendQueueSnapshot(nextQueue);
  };

  const handleClearQueue = () => {
    if (!canControl) return;
    // Clear empties Up Next only — leaves currentTrack & playback untouched
    setQueue([]);
    queueRef.current = [];
    sendQueueSnapshot([]);
  };

  const safeDirectSrc =
    currentTrack?.kind === "direct"
      ? validateRemoteMediaUrl(currentTrack.url) ?? undefined
      : currentTrack?.kind === "local"
      ? localAudioUrl ?? undefined
      : undefined;

  const hairlineBtn =
    "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.03] text-zinc-200 transition hover:bg-white/[0.08] disabled:opacity-35";

  const renderQueueItems = (
    listScrollRef: React.RefObject<HTMLDivElement | null>,
    listContentRef: React.RefObject<HTMLDivElement | null>,
    allowCluster: boolean
  ) => (
    <div
      ref={listScrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
      style={{ overscrollBehaviorY: "contain" }}
    >
      <div ref={listContentRef} className="h-full">
        {queue.length === 0 ? (
          <div className="huss-empty-enter flex h-full flex-col items-center justify-center py-8 text-center">
            <div className="mb-2.5 flex h-12 w-12 items-center justify-center rounded-full border border-dashed border-white/12 text-zinc-500">
              <ListMusic className="h-5 w-5" />
            </div>
            <p className="text-xs font-medium text-zinc-400">Queue is empty</p>
            <p className="mt-0.5 text-[11px] text-zinc-600">
              Tap + to add a song
            </p>
          </div>
        ) : allowCluster && queue.length <= 3 ? (
          <div className="flex flex-wrap items-center justify-center gap-4 py-4">
            {queue.map((item, idx) => {
              const isCurrent = currentTrack?.id === item.id;
              const sizeClass =
                idx === 0
                  ? "h-24 w-24"
                  : idx === 1
                  ? "h-20 w-20"
                  : "h-16 w-16";
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (canControl) {
                      playTrackItem(item, 0, true);
                      setMobilePanel("player");
                    }
                  }}
                  className="group relative flex w-28 cursor-pointer flex-col items-center gap-1.5 text-center"
                >
                  <ScallopedThumb
                    src={item.thumbnailUrl}
                    alt={item.title}
                    active={isCurrent}
                    className={sizeClass}
                  />
                  <span className="line-clamp-2 w-full text-[11px] font-medium text-zinc-200">
                    {item.title}
                  </span>
                  <span className="truncate text-[10px] text-zinc-500">
                    {item.addedBy}
                  </span>
                  {canControl && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveQueueItem(item.id);
                      }}
                      aria-label={`Remove ${item.title}`}
                      className="absolute right-2 top-0 rounded-full border border-white/15 bg-[#0d0d11]/90 p-1 text-zinc-400 hover:text-rose-300"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-1.5">
            {queue.map((item) => {
              const isCurrent = currentTrack?.id === item.id;
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (canControl) {
                      playTrackItem(item, 0, true);
                      setMobilePanel("player");
                    }
                  }}
                  className={`group flex cursor-pointer items-center gap-2.5 rounded-2xl border p-2 transition ${
                    isCurrent
                      ? "border-rose-400/35 bg-rose-500/[0.08]"
                      : "border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05]"
                  }`}
                >
                  <ScallopedThumb
                    src={item.thumbnailUrl}
                    alt={item.title}
                    active={isCurrent}
                    className="h-10 w-10"
                  />
                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-xs font-medium ${
                        isCurrent ? "text-rose-200" : "text-zinc-100"
                      }`}
                    >
                      {item.title}
                    </p>
                    <p className="truncate text-[10px] text-zinc-500">
                      {item.addedBy}
                    </p>
                  </div>
                  {canControl && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveQueueItem(item.id);
                      }}
                      aria-label={`Remove ${item.title}`}
                      className="rounded-full p-1.5 text-zinc-500 opacity-70 transition hover:bg-white/10 hover:text-rose-300 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  const renderTransportRow = (compact = false) => (
    <div
      className={`flex w-full items-center justify-center ${
        compact ? "gap-3" : "gap-4 sm:gap-5"
      }`}
    >
      <button
        type="button"
        disabled={!canControl}
        onClick={handleCycleRepeat}
        aria-label="Cycle repeat mode"
        className={`${hairlineBtn} ${
          repeatMode !== "off"
            ? "!border-rose-400/50 !bg-rose-500/15 !text-rose-300"
            : "text-zinc-400"
        }`}
      >
        {repeatMode === "one" ? (
          <Repeat1 className="h-3.5 w-3.5" />
        ) : (
          <Repeat className="h-3.5 w-3.5" />
        )}
      </button>

      <button
        type="button"
        disabled={!canControl}
        onClick={() => handleSkip("prev")}
        aria-label="Previous track"
        className={hairlineBtn}
      >
        <SkipBack className="h-4 w-4" />
      </button>

      <button
        type="button"
        disabled={!canControl || !currentTrack}
        onClick={handlePlayPause}
        aria-label={playing ? "Pause" : "Play"}
        className={`flex shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[#0d0d11] shadow-[0_10px_30px_rgba(255,255,255,0.12)] transition hover:scale-[1.03] hover:bg-white active:scale-95 disabled:opacity-40 ${
          compact ? "h-14 w-14" : "h-14 w-14 sm:h-16 sm:w-16"
        }`}
      >
        {playing ? (
          <Pause className="h-5 w-5 fill-current" />
        ) : (
          <Play className="h-5 w-5 translate-x-[1.5px] fill-current" />
        )}
      </button>

      <button
        type="button"
        disabled={!canControl}
        onClick={() => handleSkip("next")}
        aria-label="Next track"
        className={hairlineBtn}
      >
        <SkipForward className="h-4 w-4" />
      </button>

      <button
        type="button"
        disabled={!canControl}
        onClick={handleToggleShuffle}
        aria-label="Toggle shuffle"
        className={`${hairlineBtn} ${
          shuffle
            ? "!border-rose-400/50 !bg-rose-500/15 !text-rose-300"
            : "text-zinc-400"
        }`}
      >
        <Shuffle className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  const renderEmptyState = (isMobileEmpty = false) => (
    <div className="huss-empty-enter flex h-full w-full flex-col items-center justify-center px-4 text-center">
      <div className="relative mb-4 flex h-28 w-28 items-center justify-center sm:h-32 sm:w-32">
        <ScallopedThumb className="h-full w-full opacity-55" />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Headphones className="h-8 w-8 text-rose-300/90" />
        </div>
      </div>

      <h3 className="font-heading text-lg tracking-tight text-zinc-100 sm:text-xl">
        <span className="font-semibold">Start</span>{" "}
        <span className="font-light text-zinc-400">Listening Together</span>
      </h3>

      <form
        onSubmit={(e) => void handleAddLink(e)}
        className="mt-4 flex w-full max-w-md items-center gap-1.5"
      >
        <div className="relative flex min-w-0 flex-1 items-center">
          <input
            ref={urlInputRef}
            type="url"
            disabled={!canControl}
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (localError) setLocalError(null);
              if (pasteHint) setPasteHint(null);
            }}
            placeholder="Paste YouTube or audio URL..."
            className={`w-full rounded-full border bg-white/[0.04] py-2.5 pl-4 pr-16 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition disabled:opacity-40 ${
              urlInput.trim().length === 0
                ? "border-white/12 focus:border-rose-400/60"
                : validateRemoteMediaUrl(urlInput.trim())
                ? "border-emerald-500/50"
                : "border-rose-500/50"
            }`}
          />
          <button
            type="button"
            disabled={!canControl}
            onClick={() => void handlePasteClipboard()}
            className="absolute right-1.5 inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#1a1b22] px-2.5 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
          >
            <ClipboardPaste className="h-3 w-3" />
            <span>Paste</span>
          </button>
        </div>
        <button
          type="submit"
          disabled={!canControl || isLoadingMeta || !urlInput.trim()}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-rose-500 px-4 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
        >
          <Play className="h-3 w-3 fill-current" />
          <span>Play</span>
        </button>
      </form>

      {(pasteHint || localError) && (
        <p className="mt-2 text-[11px] text-rose-300">
          {pasteHint ?? localError}
        </p>
      )}

      <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          disabled={!canControl}
          onClick={() => {
            setAddTab("local");
            setShowAddSheet(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-white/[0.08] disabled:opacity-40"
        >
          <Upload className="h-3 w-3 text-rose-400" />
          <span>Local audio</span>
        </button>
        {isMobileEmpty && (
          <>
            <button
              type="button"
              onClick={onCopyCode}
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.08]"
            >
              {copiedCode ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{copiedCode ? "Copied" : "Copy Code"}</span>
            </button>
            <button
              type="button"
              onClick={onCopyLink}
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.08]"
            >
              {copiedLink ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Link2 className="h-3 w-3" />
              )}
              <span>{copiedLink ? "Copied" : "Copy Link"}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#0d0d11] text-zinc-100">
      {/* Dedicated single remote audio element for "huss-music-audio" */}
      <audio ref={remoteAudioRef} playsInline autoPlay className="hidden" />

      {/* Direct / Local audio element */}
      <audio
        ref={directAudioRef}
        src={safeDirectSrc}
        playsInline
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          setCurrentTime(el.currentTime || 0);
          currentTimeRef.current = el.currentTime || 0;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
            durationRef.current = el.duration;
          }
        }}
        onEnded={handleTrackEnded}
        onPlay={() => {
          setPlaying(true);
          playingRef.current = true;
        }}
        onPause={() => {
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

      {/* Desktop Single Slim Header Bar */}
      <div className="hidden h-12 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#0d0d11]/90 px-4 lg:flex">
        <div className="flex items-center gap-2.5">
          <Headphones className="h-4 w-4 text-rose-400" />
          <span className="font-heading text-sm tracking-tight">
            <span className="font-semibold text-zinc-100">Listen</span>{" "}
            <span className="font-light text-zinc-400">Together</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-zinc-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isPublishingLocalAudio || isReceivingLocalAudio
                  ? "animate-pulse bg-emerald-400"
                  : isSupabaseConfigured()
                  ? "bg-emerald-400/80"
                  : "bg-zinc-500"
              }`}
            />
            {isPublishingLocalAudio || isReceivingLocalAudio
              ? "Stereo Live"
              : isSupabaseConfigured()
              ? "Synced"
              : "Local"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isVerifiedHost ? (
            <button
              type="button"
              onClick={handleToggleGuestControl}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                allowGuestsControl
                  ? "border-white/12 bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]"
                  : "border-rose-400/40 bg-rose-500/15 text-rose-200"
              }`}
            >
              {allowGuestsControl ? (
                <Unlock className="h-3 w-3" />
              ) : (
                <Lock className="h-3 w-3" />
              )}
              <span>
                {allowGuestsControl
                  ? "Guests can control"
                  : "Host controls music"}
              </span>
            </button>
          ) : !allowGuestsControl ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-200">
              <Lock className="h-3 w-3" />
              Host controls music
            </span>
          ) : null}

          <button
            type="button"
            onClick={onCopyCode}
            className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:bg-white/[0.08]"
          >
            {copiedCode ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copiedCode ? "Copied" : "Copy Code"}</span>
          </button>

          <button
            type="button"
            onClick={onCopyLink}
            className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 transition hover:bg-white/[0.08]"
          >
            {copiedLink ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Link2 className="h-3 w-3" />
            )}
            <span>{copiedLink ? "Copied" : "Copy Link"}</span>
          </button>

          {canControl && (
            <button
              type="button"
              onClick={() => {
                setAddTab("link");
                setShowAddSheet(true);
              }}
              className="inline-flex items-center gap-1 rounded-full bg-rose-500 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Calm 1-Row Header */}
      <div className="relative z-20 flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5 pt-2.5 lg:hidden">
        <button
          type="button"
          onClick={() =>
            setMobilePanel((p) => (p === "player" ? "queue" : "player"))
          }
          aria-label={mobilePanel === "player" ? "Open queue" : "Back to player"}
          className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.03] text-zinc-200 transition hover:bg-white/[0.08]"
        >
          {mobilePanel === "player" ? (
            <>
              <ListMusic className="h-4 w-4" />
              {queue.length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">
                  {queue.length}
                </span>
              )}
            </>
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>

        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs text-zinc-400">
            {mobilePanel === "player" ? "Current Track" : "Up Next"}
          </span>
          {activeYoutubeId && mobilePanel === "player" && (
            <div className="flex items-center rounded-full border border-white/10 bg-white/[0.04] p-0.5">
              {(["song", "video"] as ViewMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize transition ${
                    viewMode === m
                      ? "bg-white text-[#0d0d11]"
                      : "text-zinc-400"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isVerifiedHost && (
            <button
              type="button"
              onClick={handleToggleGuestControl}
              aria-label="Toggle guest controls"
              className={`flex h-9 w-9 items-center justify-center rounded-full border transition ${
                allowGuestsControl
                  ? "border-white/12 bg-white/[0.03] text-zinc-300"
                  : "border-rose-400/40 bg-rose-500/15 text-rose-200"
              }`}
            >
              {allowGuestsControl ? (
                <Unlock className="h-3.5 w-3.5" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowShareMenu((v) => !v)}
              aria-label="Copy room code or link"
              className={hairlineBtn}
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
            {showShareMenu && (
              <div className="absolute right-0 top-11 z-40 w-36 rounded-xl border border-white/12 bg-[#14141a]/95 p-1 shadow-2xl backdrop-blur-xl">
                <button
                  type="button"
                  onClick={() => {
                    onCopyCode();
                    setShowShareMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
                >
                  {copiedCode ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>Copy Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCopyLink();
                    setShowShareMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
                >
                  {copiedLink ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  <span>Copy Link</span>
                </button>
              </div>
            )}
          </div>
          {canControl && (
            <button
              type="button"
              onClick={() => {
                setAddTab("link");
                setShowAddSheet(true);
              }}
              aria-label="Add track"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-500 text-white transition hover:bg-rose-400"
            >
              <Plus className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Subtle top hairline indicator */}
      <div className="relative h-[1px] w-full shrink-0 bg-white/[0.06]">
        <div
          className="absolute inset-y-0 left-0 bg-rose-400/70 transition-all duration-300"
          style={{
            width: `${progressPercent}%`,
          }}
        />
      </div>

      {/* Main Content Area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-4 lg:p-4">
        {/* Left Stage (Player + Single Persistent YouTube Mount) */}
        <div
          className={`relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0d0d11] lg:flex lg:rounded-2xl lg:border lg:border-white/[0.06] ${
            mobilePanel === "queue" ? "flex lg:flex" : "flex"
          }`}
        >
          {/* Ambient Artwork Glow behind player (cross-fade opacity only, never opaque black) */}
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
                className="huss-fade-in h-full w-full scale-125 object-cover opacity-[0.22] blur-3xl"
              />
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(13,13,17,0.42)_0%,rgba(13,13,17,0.88)_68%,#0d0d11_100%)]" />
            </div>
          )}

          {/* SINGLE PERSISTENT YOUTUBE IFRAME CONTAINER — NEVER UNMOUNTED ON Song <-> Video TOGGLE */}
          {activeYoutubeId && (
            <div
              className={`z-20 overflow-hidden border border-white/15 bg-black shadow-2xl transition-all duration-300 ease-out ${
                viewMode === "video"
                  ? "absolute inset-x-3 bottom-[120px] top-12 rounded-2xl lg:inset-x-8 lg:bottom-[138px] lg:top-14"
                  : "absolute bottom-[68px] right-3 aspect-video w-[124px] rounded-xl lg:bottom-4 lg:right-4 lg:w-[210px]"
              } ${
                mobilePanel === "queue"
                  ? "pointer-events-none opacity-0 lg:pointer-events-auto lg:opacity-100"
                  : "opacity-100"
              }`}
            >
              <div ref={ytContainerRef} className="h-full w-full" />
              {viewMode === "song" && (
                <button
                  type="button"
                  onClick={() => setViewMode("video")}
                  aria-label="Expand to video mode"
                  title="Expand video"
                  className="absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-md transition hover:bg-black/85"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {/* Desktop Song | Video Toggle */}
          {activeYoutubeId && (
            <div className="relative z-10 hidden shrink-0 justify-center pt-3 lg:flex">
              <div className="flex items-center rounded-full border border-white/10 bg-white/[0.04] p-0.5 backdrop-blur-md">
                {(["song", "video"] as ViewMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setViewMode(m)}
                    className={`rounded-full px-3.5 py-1 text-[11px] font-semibold capitalize transition ${
                      viewMode === m
                        ? "bg-white text-[#0d0d11]"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Mobile Queue Panel overlay inside left stage on < lg */}
          {mobilePanel === "queue" && (
            <div className="relative z-30 flex h-full min-h-0 flex-col bg-[#0d0d11] lg:hidden">
              <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-3">
                <h2 className="font-heading text-lg tracking-tight">
                  <span className="font-semibold text-zinc-100">Up</span>{" "}
                  <span className="font-light text-zinc-400">Next</span>
                </h2>
                {canControl && queue.length > 0 && (
                  <HoldToConfirmButton
                    holdDuration={1200}
                    holdingLabel="Hold..."
                    onConfirm={handleClearQueue}
                    title="Hold 1.2s to clear queue"
                    ariaLabel="Hold to clear queue"
                    fillClassName="bg-rose-500/40"
                    className="rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                  >
                    Clear
                  </HoldToConfirmButton>
                )}
              </div>
              {renderQueueItems(
                mobileQueueScrollRef,
                mobileQueueContentRef,
                true
              )}
            </div>
          )}

          {/* Player Body */}
          <div
            className={`relative z-10 flex min-h-0 flex-1 flex-col items-center justify-between px-4 pb-2 pt-2 lg:pb-4 ${
              mobilePanel === "queue" ? "hidden lg:flex" : "flex"
            }`}
          >
            {!currentTrack ? (
              renderEmptyState(true)
            ) : viewMode === "video" && activeYoutubeId ? (
              /* Video Mode: persistent YT iframe fills the upper area; title + scrubber + transport sit below */
              <div className="mt-auto flex w-full max-w-lg flex-col items-center gap-2 pb-1">
                <div className="w-full text-center">
                  <h3 className="truncate font-heading text-sm font-semibold text-white">
                    {currentTrack.title}
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Added by {currentTrack.addedBy}
                  </p>
                </div>
                <div className="flex w-full items-center gap-2 font-mono text-[10px] tabular-nums text-zinc-400">
                  <span className="text-zinc-200">
                    {formatTime(currentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step={0.5}
                    disabled={!canControl || !duration}
                    value={Math.min(currentTime, duration || 0)}
                    onChange={(e) => handleSeek(Number(e.target.value))}
                    className="huss-seekbar flex-1 cursor-pointer disabled:opacity-40"
                  />
                  <span>{formatTime(duration)}</span>
                </div>
                {renderTransportRow(true)}
              </div>
            ) : (
              /* Song Mode: Editorial Scalloped Ring + Centered Title + Minimalist Transport */
              <>
                {/* Timestamp above ring */}
                <div className="shrink-0 pt-1 font-mono text-[11px] tabular-nums tracking-wider">
                  <span className="text-zinc-100">
                    {formatTime(currentTime)}
                  </span>
                  <span className="mx-1.5 text-zinc-600">|</span>
                  <span className="text-zinc-500">{formatTime(duration)}</span>
                </div>

                {/* Responsive Scalloped Artwork Ring */}
                <div className="flex min-h-0 flex-1 items-center justify-center py-1">
                  <ScallopedArtworkPlayer
                    artworkUrl={currentTrack.thumbnailUrl}
                    title={currentTrack.title}
                    currentTime={currentTime}
                    duration={duration}
                    playing={playing}
                    canSeek={canControl}
                    artworkLoaded={artworkLoaded}
                    onArtworkLoad={() => setArtworkLoaded(true)}
                    onSeek={handleSeek}
                    className="h-full max-h-[230px] w-auto max-w-[230px] sm:max-h-[260px] sm:max-w-[260px] lg:max-h-[300px] lg:max-w-[300px]"
                  />
                </div>

                {/* Track Title + Added by */}
                <div className="shrink-0 max-w-md px-2 text-center">
                  <div className="flex items-center justify-center gap-2">
                    {playing && (
                      <span
                        aria-hidden="true"
                        className="inline-flex h-3 items-end gap-0.5"
                      >
                        <span className="huss-eq-bar h-3 w-0.5 rounded-full bg-rose-400 [animation-delay:0ms]" />
                        <span className="huss-eq-bar h-3 w-0.5 rounded-full bg-rose-400 [animation-delay:200ms]" />
                        <span className="huss-eq-bar h-3 w-0.5 rounded-full bg-rose-400 [animation-delay:400ms]" />
                      </span>
                    )}
                    <h3 className="line-clamp-2 font-heading text-base font-semibold tracking-tight text-white lg:text-lg">
                      {currentTrack.title}
                    </h3>
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    Added by {currentTrack.addedBy}
                  </p>
                </div>

                {/* Transport Row */}
                <div className="shrink-0 pt-2">{renderTransportRow(false)}</div>

                {/* Desktop Local Volume Slider */}
                <div className="hidden shrink-0 items-center gap-2 pt-2 lg:flex">
                  <button
                    type="button"
                    onClick={() => setMusicMuted((m) => !m)}
                    aria-label={musicMuted ? "Unmute music" : "Mute music"}
                    className="rounded-full p-1 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100"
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
                    aria-label="Music volume"
                    className="h-1 w-28 cursor-pointer accent-rose-400"
                  />
                </div>
              </>
            )}

            {/* Mobile Slim Bottom Up-Next Peek Bar + 1-tap Volume Popover */}
            <div className="mt-2 flex h-11 w-full shrink-0 items-center justify-between gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3 backdrop-blur-md lg:hidden">
              <button
                type="button"
                onClick={() => setMobilePanel("queue")}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Up Next
                </span>
                <span className="truncate text-xs text-zinc-200">
                  {nextUpTrack ? nextUpTrack.title : "Add a track to queue"}
                </span>
              </button>

              <div className="relative flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowMobileVolume((v) => !v)}
                  aria-label="Music volume"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-zinc-300"
                >
                  {musicMuted || musicVolume === 0 ? (
                    <VolumeX className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                </button>
                {showMobileVolume && (
                  <div className="absolute bottom-10 right-0 z-40 flex items-center gap-2 rounded-full border border-white/15 bg-[#14141a]/95 px-3 py-2 shadow-2xl backdrop-blur-xl">
                    <button
                      type="button"
                      onClick={() => setMusicMuted((m) => !m)}
                      className="text-zinc-300"
                    >
                      {musicMuted ? (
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
                      aria-label="Music volume"
                      className="h-1 w-24 cursor-pointer accent-rose-400"
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setMobilePanel("queue")}
                  aria-label="Expand queue"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-zinc-300"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Right Desktop Up Next Panel */}
        <aside className="hidden min-h-0 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#111116]/90 lg:flex">
          <div className="flex shrink-0 items-center justify-between border-b border-white/[0.06] px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="font-heading text-sm tracking-tight">
                <span className="font-semibold text-zinc-100">Up</span>{" "}
                <span className="font-light text-zinc-400">Next</span>
              </h2>
              <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                {queue.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {canControl && queue.length > 0 && (
                <HoldToConfirmButton
                  holdDuration={1200}
                  holdingLabel="Hold..."
                  onConfirm={handleClearQueue}
                  title="Hold 1.2s to clear queue"
                  ariaLabel="Hold to clear queue"
                  fillClassName="bg-rose-500/40"
                  className="rounded-full border border-white/12 bg-white/[0.03] px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                >
                  Clear
                </HoldToConfirmButton>
              )}
              {canControl && (
                <button
                  type="button"
                  onClick={() => {
                    setAddTab("link");
                    setShowAddSheet(true);
                  }}
                  aria-label="Add track"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/12 bg-white/[0.03] text-zinc-200 transition hover:bg-white/[0.08]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {renderQueueItems(
            desktopQueueScrollRef,
            desktopQueueContentRef,
            false
          )}
        </aside>
      </div>

      {/* Add Track Modal / Sheet (Paste Link + Local Audio with tucked Stereo Quality controls) */}
      {showAddSheet &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            onClick={() => setShowAddSheet(false)}
            className="fixed inset-0 z-[80] flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-3xl border border-white/12 bg-[#111116] p-5 text-zinc-100 shadow-2xl"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-heading text-base tracking-tight">
                  <span className="font-semibold text-zinc-100">Add</span>{" "}
                  <span className="font-light text-zinc-400">a Track</span>
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAddSheet(false)}
                  aria-label="Close add track"
                  className="rounded-full p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mb-4 flex rounded-full border border-white/10 bg-white/[0.03] p-0.5">
                <button
                  type="button"
                  onClick={() => setAddTab("link")}
                  className={`flex-1 rounded-full py-1.5 text-xs font-semibold transition ${
                    addTab === "link"
                      ? "bg-white text-[#0d0d11]"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Paste Link
                </button>
                <button
                  type="button"
                  onClick={() => setAddTab("local")}
                  className={`flex-1 rounded-full py-1.5 text-xs font-semibold transition ${
                    addTab === "local"
                      ? "bg-white text-[#0d0d11]"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Local Audio
                </button>
              </div>

              {addTab === "link" ? (
                <form
                  onSubmit={(e) => void handleAddLink(e)}
                  className="space-y-3"
                >
                  <div className="relative flex items-center">
                    <input
                      ref={urlInputRef}
                      type="url"
                      autoFocus
                      value={urlInput}
                      onChange={(e) => {
                        setUrlInput(e.target.value);
                        if (localError) setLocalError(null);
                        if (pasteHint) setPasteHint(null);
                      }}
                      placeholder="YouTube, YouTube Music, or .mp3/.m4a/.flac URL"
                      className={`w-full rounded-xl border bg-[#191a21] py-2.5 pl-3 pr-16 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition ${
                        urlInput.trim().length === 0
                          ? "border-white/10 focus:border-rose-400/60"
                          : validateRemoteMediaUrl(urlInput.trim())
                          ? "border-emerald-500/50"
                          : "border-rose-500/50"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => void handlePasteClipboard()}
                      className="absolute right-1.5 inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#252630] px-2 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-700"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>Paste</span>
                    </button>
                  </div>

                  {(pasteHint || localError) && (
                    <p className="text-[11px] text-rose-300">
                      {pasteHint ?? localError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={isLoadingMeta || !urlInput.trim()}
                    className="w-full rounded-xl bg-rose-500 py-2.5 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
                  >
                    {isLoadingMeta ? "Fetching info..." : "Add to Queue"}
                  </button>
                </form>
              ) : (
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 bg-white/[0.02] px-4 py-6 text-center transition hover:border-rose-400/45 hover:bg-white/[0.04]"
                  >
                    <Upload className="mb-2 h-6 w-6 text-rose-400" />
                    <span className="text-xs font-semibold text-white">
                      Choose local audio file
                    </span>
                    <span className="mt-1 text-[11px] text-zinc-500">
                      .mp3, .m4a, .flac, .wav, .ogg — raw stereo via LiveKit
                    </span>
                  </button>

                  {/* Tucked Stereo Quality Controls */}
                  <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#16161d] p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Stereo Bitrate
                      </span>
                      <div className="flex gap-1">
                        {([128_000, 192_000] as ScreenAudioBitrate[]).map(
                          (b) => (
                            <button
                              key={b}
                              type="button"
                              onClick={() => setAudioBitrate(b)}
                              className={`rounded-md border px-2.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                                audioBitrate === b
                                  ? "border-rose-400 bg-rose-500/20 text-rose-200"
                                  : "border-white/10 bg-[#1e1f27] text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              {b === 192_000 ? "192k" : "128k"}
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center justify-between text-[11px] text-zinc-300">
                      <span>Packet-loss protection (RED)</span>
                      <input
                        type="checkbox"
                        checked={redEnabled}
                        onChange={(e) => setRedEnabled(e.target.checked)}
                        className="h-3.5 w-3.5 accent-rose-500"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
