"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  ClipboardPaste,
  Copy,
  Headphones,
  Link2,
  ListMusic,
  Lock,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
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
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";

export const MUSIC_AUDIO_TRACK_NAME = "huss-music-audio";
const MUSIC_AUDIO_STREAM_NAME = "huss-music-stream";
const DRIFT_THRESHOLD_SEC = 0.9;

type TrackKind = "youtube" | "direct" | "local";
type RepeatMode = "off" | "one" | "all";
type ViewMode = "song" | "video";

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
  action: "play" | "pause" | "seek" | "next" | "prev" | "repeat" | "shuffle" | "guest-lock";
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
  return `${mins}:${secs.toString().padStart(2, "0")}`;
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
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [artworkLoaded, setArtworkLoaded] = useState(false);
  const [isReceivingLocalAudio, setIsReceivingLocalAudio] = useState(false);
  const [isPublishingLocalAudio, setIsPublishingLocalAudio] = useState(false);
  const [localAudioUrl, setLocalAudioUrl] = useState<string | null>(null);

  const canControl = isVerifiedHost || allowGuestsControl;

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

  const { scrollRef: queueScrollRef, contentRef: queueContentRef } =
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
      // Detach any element auto-attached by <RoomAudioRenderer /> to avoid duplicate audio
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

    const onSub = (
      track: RemoteTrack,
      pub: { trackName?: string }
    ) => {
      if (pub.trackName === MUSIC_AUDIO_TRACK_NAME) {
        attachRemoteMusic(track);
      }
    };
    const onUnsub = (
      track: RemoteTrack,
      pub: { trackName?: string }
    ) => {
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

  const sendMusicState = useCallback((overrides?: Partial<MusicStatePayload>) => {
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
      .send({
        type: "broadcast",
        event: "music-state",
        payload,
      })
      .catch(() => {});
  }, []);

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
        .send({
          type: "broadcast",
          event: "music-queue",
          payload,
        })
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
        return candidates[Math.floor(Math.random() * candidates.length)] ?? list[0];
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
          const latency = data.playing && data.sentAt ? Math.max(0, (Date.now() - data.sentAt) / 1000) : 0;
          applySeekInternal(data.currentTime + latency);
        }
        window.setTimeout(() => {
          isRemoteActionRef.current = false;
        }, 350);
      })
      .on("broadcast", { event: "music-control" }, ({ payload }) => {
        const data = payload as Partial<MusicControlPayload> | undefined;
        if (!data?.action || data.senderIdentity === localIdentityRef.current) return;
        if (data.action === "guest-lock" && typeof data.allowGuestsControl === "boolean") {
          if (hostIdentityRef.current && data.senderIdentity === hostIdentityRef.current) {
            setAllowGuestsControl(data.allowGuestsControl);
            allowGuestsRef.current = data.allowGuestsControl;
          }
          return;
        }
        if (!isAuthorizedSender(data.senderIdentity)) return;

        isRemoteActionRef.current = true;
        const latency = data.sentAt ? Math.max(0, (Date.now() - data.sentAt) / 1000) : 0;
        switch (data.action) {
          case "play":
            setPlaying(true);
            playingRef.current = true;
            if (typeof data.currentTime === "number") {
              applySeekInternal(data.currentTime + latency);
            }
            if (currentTrackRef.current?.kind === "youtube") {
              try { ytPlayerRef.current?.playVideo(); } catch {}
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
              try { ytPlayerRef.current?.pauseVideo(); } catch {}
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
  }, [roomId, isVerifiedHost, sendMusicState, sendQueueSnapshot, applySeekInternal]);

  // Mount YouTube IFrame API when currentTrack is YouTube
  useEffect(() => {
    const ytId =
      currentTrack?.kind === "youtube" ? currentTrack.youtubeId : null;
    if (!ytId || !ytContainerRef.current) {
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
          videoId: ytId,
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
                handleTrackEnded();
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
              setLocalError("This YouTube track cannot be embedded or failed to load.");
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
  }, [currentTrack?.id, currentTrack?.kind, currentTrack?.youtubeId, handleTrackEnded]);

  // Progress poll for YouTube scrubber
  useEffect(() => {
    if (currentTrack?.kind !== "youtube") return;
    const id = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p) return;
      try {
        const t = p.getCurrentTime?.() ?? 0;
        const d = p.getDuration?.() ?? 0;
        if (Number.isFinite(t)) setCurrentTime(t);
        if (Number.isFinite(d) && d > 0) setDuration(d);
      } catch {
        // Ignore
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [currentTrack?.kind]);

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
      navigator.mediaSession.setActionHandler("previoustrack", () => handleSkip("prev"));
      navigator.mediaSession.setActionHandler("nexttrack", () => handleSkip("next"));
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
    let title = ytId ? `YouTube (${ytId})` : safeUrl.split("/").pop()?.split("?")[0] || "Audio Stream";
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
        // Fallback gracefully to video ID when oEmbed is blocked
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
    playTrackItem(item, 0, true);
    sendQueueSnapshot(nextQueue, item, true, 0);

    // Start local playback and publish raw stereo track via LiveKit if connected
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

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#09090b] text-zinc-100">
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

      {/* Static blurred ambient thumbnail glow (opacity cross-fade only) */}
      {currentTrack?.thumbnailUrl && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ transform: "translateZ(0)" }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={currentTrack.thumbnailUrl}
            alt=""
            className="h-full w-full scale-110 object-cover opacity-25 blur-3xl transition-opacity duration-500"
          />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(9,9,11,0.55)_0%,rgba(9,9,11,0.92)_72%,#09090b_100%)]" />
        </div>
      )}

      {/* Top Header Strip */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#121317]/85 px-3 py-2 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <Headphones className="h-4 w-4 text-rose-400" />
          <span className="font-heading text-xs font-semibold text-white">
            Listen Together
          </span>
          {(isPublishingLocalAudio || isReceivingLocalAudio) && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              Stereo Live
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isVerifiedHost ? (
            <button
              type="button"
              onClick={handleToggleGuestControl}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-medium transition ${
                allowGuestsControl
                  ? "border-white/10 bg-[#1A1B21] text-zinc-200 hover:bg-zinc-800"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-200"
              }`}
            >
              <Lock className="h-3 w-3" />
              <span>
                {allowGuestsControl
                  ? "Guests can control"
                  : "Host only control"}
              </span>
            </button>
          ) : !allowGuestsControl ? (
            <span className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-medium text-rose-200">
              <Lock className="h-3 w-3" />
              Host controls music
            </span>
          ) : null}

          <button
            type="button"
            onClick={onCopyCode}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1A1B21] px-2 py-1 text-[10px] font-medium text-zinc-300 transition hover:bg-zinc-800"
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
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1A1B21] px-2 py-1 text-[10px] font-medium text-zinc-300 transition hover:bg-zinc-800"
          >
            {copiedLink ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Link2 className="h-3 w-3" />
            )}
            <span>{copiedLink ? "Copied" : "Copy Link"}</span>
          </button>
        </div>
      </div>

      {/* Main Content Grid: Player + Up Next Queue */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {/* Left: Player & Controls */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4">
          {/* Source Bar: Paste Link + Local Audio */}
          <div className="space-y-1.5">
            <form onSubmit={(e) => void handleAddLink(e)} className="flex gap-1.5">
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
                  placeholder="Paste YouTube, YouTube Music, or .mp3/.m4a/.flac URL..."
                  className={`w-full rounded-xl border bg-[#16161B] py-2 pl-3 pr-16 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition disabled:opacity-50 ${
                    urlInput.trim().length === 0
                      ? "border-white/10 focus:border-rose-500/60"
                      : validateRemoteMediaUrl(urlInput.trim())
                      ? "border-emerald-500/50"
                      : "border-rose-500/50"
                  }`}
                />
                <button
                  type="button"
                  disabled={!canControl}
                  onClick={() => void handlePasteClipboard()}
                  title="Paste from clipboard"
                  className="absolute right-1.5 inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#22232A] px-2 py-1 text-[10px] font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
                >
                  <ClipboardPaste className="h-3 w-3" />
                  <span>Paste</span>
                </button>
              </div>
              <button
                type="submit"
                disabled={!canControl || isLoadingMeta || !urlInput.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-rose-500 px-3 py-2 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Add</span>
              </button>
              <button
                type="button"
                disabled={!canControl}
                onClick={() => fileInputRef.current?.click()}
                title="Stream local audio file (raw stereo)"
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/10 bg-[#1A1B21] px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
              >
                <Upload className="h-3.5 w-3.5 text-rose-400" />
                <span className="hidden sm:inline">File</span>
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <div className="text-zinc-400">
                {pasteHint ? (
                  <span className="text-amber-300">{pasteHint}</span>
                ) : localError ? (
                  <span className="text-rose-300">{localError}</span>
                ) : urlInput.trim().length > 0 &&
                  !validateRemoteMediaUrl(urlInput.trim()) ? (
                  <span className="text-rose-300">
                    Only http:// and https:// links are allowed.
                  </span>
                ) : !isSupabaseConfigured() ? (
                  <span className="text-amber-300">
                    Supabase env missing — local playback only.
                  </span>
                ) : null}
              </div>

              {canControl && (
                <div className="flex items-center gap-2 text-zinc-400">
                  <button
                    type="button"
                    onClick={() =>
                      setAudioBitrate((b) =>
                        b === 128_000 ? 192_000 : 128_000
                      )
                    }
                    className="rounded border border-white/10 bg-[#18191F] px-1.5 py-0.5 font-mono text-[9px] text-zinc-300 hover:bg-zinc-800"
                    title="Stereo audio bitrate for Local Audio files"
                  >
                    {audioBitrate === 192_000 ? "192k" : "128k"} Stereo
                  </button>
                  <button
                    type="button"
                    onClick={() => setRedEnabled((r) => !r)}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] transition ${
                      redEnabled
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border-white/10 bg-[#18191F] text-zinc-400"
                    }`}
                    title="Packet-loss protection (RED)"
                  >
                    RED {redEnabled ? "ON" : "OFF"}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Center Stage: Album Art Song Mode or Video Mode */}
          <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-white/[0.08] bg-[#121317]/60 p-4 backdrop-blur-md">
            {currentTrack ? (
              <>
                {currentTrack.kind === "youtube" && (
                  <div className="flex items-center rounded-lg border border-white/10 bg-black/40 p-0.5">
                    {(["song", "video"] as ViewMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setViewMode(m)}
                        className={`rounded-md px-3 py-1 text-[11px] font-semibold capitalize transition ${
                          viewMode === m
                            ? "bg-white text-zinc-950"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}

                {currentTrack.kind === "youtube" && viewMode === "video" ? (
                  <div
                    ref={ytContainerRef}
                    className="aspect-video w-full max-w-xl overflow-hidden rounded-xl border border-white/10 bg-black"
                  />
                ) : (
                  <div className="flex w-full max-w-md flex-col items-center gap-3 text-center">
                    <div className="relative h-40 w-40 overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl sm:h-48 sm:w-48">
                      {currentTrack.thumbnailUrl ? (
                        <>
                          {!artworkLoaded && (
                            <div className="huss-skeleton absolute inset-0" />
                          )}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={currentTrack.thumbnailUrl}
                            alt={currentTrack.title}
                            onLoad={() => setArtworkLoaded(true)}
                            className={`h-full w-full object-cover transition-opacity duration-200 ${
                              artworkLoaded ? "opacity-100" : "opacity-0"
                            }`}
                          />
                        </>
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-rose-500/20 to-zinc-900">
                          <Music className="h-12 w-12 text-rose-400" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 max-w-full px-2">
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
                        <h3 className="truncate font-heading text-sm font-bold text-white sm:text-base">
                          {currentTrack.title}
                        </h3>
                      </div>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        Added by {currentTrack.addedBy}
                      </p>
                    </div>

                    {/* Small visible docked YouTube mini-frame for compliance & playback */}
                    {currentTrack.kind === "youtube" && (
                      <div
                        ref={ytContainerRef}
                        className="aspect-video w-[220px] overflow-hidden rounded-xl border border-white/10 bg-black shadow-lg"
                      />
                    )}
                  </div>
                )}

                {/* Scrubber + Controls */}
                <div className="w-full max-w-md space-y-2 pt-1">
                  <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums text-zinc-400">
                    <span>{formatTime(currentTime)}</span>
                    <input
                      type="range"
                      min={0}
                      max={duration || 0}
                      step={0.5}
                      disabled={!canControl || !duration}
                      value={Math.min(currentTime, duration || 0)}
                      onChange={(e) => handleSeek(Number(e.target.value))}
                      className="huss-seekbar flex-1 cursor-pointer disabled:cursor-default disabled:opacity-40"
                    />
                    <span>{formatTime(duration)}</span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={handleToggleShuffle}
                        aria-label="Toggle shuffle"
                        className={`rounded-lg p-1.5 transition disabled:opacity-40 ${
                          shuffle
                            ? "bg-rose-500/20 text-rose-300"
                            : "text-zinc-400 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <Shuffle className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={handleCycleRepeat}
                        aria-label="Cycle repeat mode"
                        className={`rounded-lg p-1.5 transition disabled:opacity-40 ${
                          repeatMode !== "off"
                            ? "bg-rose-500/20 text-rose-300"
                            : "text-zinc-400 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {repeatMode === "one" ? (
                          <Repeat1 className="h-3.5 w-3.5" />
                        ) : (
                          <Repeat className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={() => handleSkip("prev")}
                        aria-label="Previous track"
                        className="rounded-full p-2 text-zinc-200 transition hover:bg-white/10 disabled:opacity-40"
                      >
                        <SkipBack className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={handlePlayPause}
                        aria-label={playing ? "Pause" : "Play"}
                        className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-500 text-white shadow-lg transition hover:bg-rose-400 disabled:opacity-40"
                      >
                        {playing ? (
                          <Pause className="h-4 w-4 fill-current" />
                        ) : (
                          <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={!canControl}
                        onClick={() => handleSkip("next")}
                        aria-label="Next track"
                        className="rounded-full p-2 text-zinc-200 transition hover:bg-white/10 disabled:opacity-40"
                      >
                        <SkipForward className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Independent local Music Volume slider */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setMusicMuted((m) => !m)}
                        aria-label={musicMuted ? "Unmute music" : "Mute music"}
                        className="rounded-lg p-1.5 text-zinc-300 transition hover:bg-white/10"
                      >
                        {musicMuted || musicVolume === 0 ? (
                          <VolumeX className="h-3.5 w-3.5 text-zinc-500" />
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
                        className="h-1 w-14 cursor-pointer accent-rose-500"
                      />
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="huss-empty-enter flex flex-col items-center py-6 text-center">
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-[#18191F] text-rose-400">
                  <Headphones className="h-6 w-6" />
                </div>
                <h3 className="font-heading text-sm font-semibold text-white">
                  Queue a song to listen together
                </h3>
                <p className="mt-1 max-w-xs text-xs text-zinc-400">
                  Paste a YouTube / YouTube Music link, direct audio URL, or
                  pick a local audio file above.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Right: Shared Up Next Queue */}
        <div className="flex max-h-56 shrink-0 flex-col border-t border-white/[0.08] bg-[#121317]/75 lg:max-h-none lg:w-72 lg:border-l lg:border-t-0">
          <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-3 py-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
              <ListMusic className="h-3.5 w-3.5 text-rose-400" />
              <span>Up Next ({queue.length})</span>
            </div>
            {canControl && queue.length > 0 && (
              <HoldToConfirmButton
                holdDuration={1200}
                holdingLabel="Hold..."
                onConfirm={handleClearQueue}
                title="Hold 1.2s to clear queue"
                ariaLabel="Hold to clear queue"
                fillClassName="bg-rose-500/40"
                className="rounded-lg border border-white/10 bg-[#1A1B21] px-2 py-0.5 text-[10px] font-medium text-zinc-300 hover:border-rose-500/40 hover:text-rose-200"
              >
                Clear
              </HoldToConfirmButton>
            )}
          </div>

          <div
            ref={queueScrollRef}
            className="min-h-0 flex-1 overflow-y-auto p-2"
            style={{ overscrollBehaviorY: "contain" }}
          >
            <div ref={queueContentRef} className="space-y-1.5">
              {queue.length === 0 ? (
                <div className="huss-empty-enter py-8 text-center text-[11px] text-zinc-500">
                  Queue is empty
                </div>
              ) : (
                queue.map((item) => {
                  const isCurrent = currentTrack?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (canControl) playTrackItem(item, 0, true);
                      }}
                      className={`group flex cursor-pointer items-center gap-2 rounded-xl border p-2 transition ${
                        isCurrent
                          ? "border-rose-500/40 bg-rose-500/10"
                          : "border-white/[0.06] bg-[#18191F]/80 hover:bg-[#1E2028]"
                      }`}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-900">
                        {item.thumbnailUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={item.thumbnailUrl}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Music className="h-3.5 w-3.5 text-rose-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11px] font-medium text-zinc-100">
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
                          className="rounded p-1 text-zinc-500 opacity-70 transition hover:bg-white/10 hover:text-rose-300 group-hover:opacity-100"
                        >
                          {isCurrent ? (
                            <X className="h-3 w-3" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
