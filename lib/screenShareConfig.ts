import {
  AudioPresets,
  Track,
  type AudioCaptureOptions,
  type ScreenShareCaptureOptions,
  type TrackPublishOptions,
  type VideoCodec,
  type VideoEncoding,
} from "livekit-client";

export type ScreenResolutionId = "480p" | "720p" | "1080p" | "1440p" | "4k";
export type ScreenFps = 30 | 60;
export type ScreenContentMode = "movie" | "text";
export type ScreenCodec = "h264" | "vp8" | "vp9";
export type ScreenAudioBitrate = 128_000 | 192_000;
export type ScreenZoomMode = "fit" | "fill" | "cinema";

export interface ScreenResolutionPreset {
  id: ScreenResolutionId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  bitrate30: number;
  bitrate60: number;
  highBandwidthWarning?: boolean;
}

export const SCREEN_RESOLUTION_PRESETS: readonly ScreenResolutionPreset[] = [
  {
    id: "480p",
    label: "480p",
    shortLabel: "480p",
    width: 854,
    height: 480,
    bitrate30: 1_200_000,
    bitrate60: 2_000_000,
  },
  {
    id: "720p",
    label: "720p",
    shortLabel: "720p",
    width: 1280,
    height: 720,
    bitrate30: 2_500_000,
    bitrate60: 4_000_000,
  },
  {
    id: "1080p",
    label: "1080p",
    shortLabel: "1080p",
    width: 1920,
    height: 1080,
    bitrate30: 5_000_000,
    bitrate60: 8_000_000,
  },
  {
    id: "1440p",
    label: "1440p (2K)",
    shortLabel: "2K",
    width: 2560,
    height: 1440,
    bitrate30: 8_000_000,
    bitrate60: 12_000_000,
    highBandwidthWarning: true,
  },
  {
    id: "4k",
    label: "4K",
    shortLabel: "4K",
    width: 3840,
    height: 2160,
    bitrate30: 15_000_000,
    bitrate60: 22_000_000,
    highBandwidthWarning: true,
  },
] as const;

export interface ScreenShareSettings {
  resolution: ScreenResolutionId;
  fps: ScreenFps;
  mode: ScreenContentMode;
  codec: ScreenCodec;
  audioBitrate: ScreenAudioBitrate;
  red: boolean;
  suppressLocalAudioPlayback: boolean;
}

export const DEFAULT_SCREEN_SHARE_SETTINGS: ScreenShareSettings = {
  resolution: "1080p",
  fps: 30,
  mode: "movie",
  codec: "h264",
  audioBitrate: 128_000,
  red: true,
  suppressLocalAudioPlayback: false,
};

export const SCREEN_SHARE_STREAM_NAME = "huss-screen-share";
export const SCREEN_SHARE_SETTINGS_STORAGE_KEY = "huss_screen_share_settings";
export const LOCAL_FILE_STREAM_NAME = "huss-local-file-stream";
export const LOCAL_FILE_SETTINGS_STORAGE_KEY = "huss_local_file_stream_settings";
export const LOCAL_FILE_VIDEO_NAME = "local-file-video";
export const LOCAL_FILE_AUDIO_NAME = "local-file-audio";

export function getResolutionPreset(
  id: ScreenResolutionId
): ScreenResolutionPreset {
  return (
    SCREEN_RESOLUTION_PRESETS.find((p) => p.id === id) ??
    SCREEN_RESOLUTION_PRESETS[2]
  );
}

export function getPresetEncoding(settings: ScreenShareSettings): VideoEncoding {
  const preset = getResolutionPreset(settings.resolution);
  return {
    maxBitrate: settings.fps === 60 ? preset.bitrate60 : preset.bitrate30,
    maxFramerate: settings.fps,
    priority: "high",
  };
}

export function getContentHint(settings: ScreenShareSettings): "motion" | "detail" {
  return settings.mode === "movie" ? "motion" : "detail";
}

export function getDegradationPreference(
  settings: ScreenShareSettings
): RTCDegradationPreference {
  return settings.mode === "movie"
    ? "maintain-framerate"
    : "maintain-resolution";
}

export function loadScreenShareSettings(): ScreenShareSettings {
  if (typeof window === "undefined") {
    return DEFAULT_SCREEN_SHARE_SETTINGS;
  }
  try {
    const raw = localStorage.getItem(SCREEN_SHARE_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SCREEN_SHARE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ScreenShareSettings>;
    const validRes = SCREEN_RESOLUTION_PRESETS.some(
      (p) => p.id === parsed.resolution
    )
      ? (parsed.resolution as ScreenResolutionId)
      : DEFAULT_SCREEN_SHARE_SETTINGS.resolution;
    const validFps: ScreenFps = parsed.fps === 60 ? 60 : 30;
    const validMode: ScreenContentMode =
      parsed.mode === "text" ? "text" : "movie";
    const validCodec: ScreenCodec =
      parsed.codec === "vp8" || parsed.codec === "vp9" ? parsed.codec : "h264";
    const validAudioBitrate: ScreenAudioBitrate =
      parsed.audioBitrate === 192_000 ? 192_000 : 128_000;

    return {
      resolution: validRes,
      fps: validFps,
      mode: validMode,
      codec: validCodec,
      audioBitrate: validAudioBitrate,
      red: typeof parsed.red === "boolean" ? parsed.red : true,
      suppressLocalAudioPlayback:
        typeof parsed.suppressLocalAudioPlayback === "boolean"
          ? parsed.suppressLocalAudioPlayback
          : false,
    };
  } catch {
    return DEFAULT_SCREEN_SHARE_SETTINGS;
  }
}

export function saveScreenShareSettings(settings: ScreenShareSettings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      SCREEN_SHARE_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function buildScreenShareAudioConstraints(
  simpleFallback = false
): AudioCaptureOptions {
  if (simpleFallback) {
    return {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
  }
  return {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    voiceIsolation: false,
    restrictOwnAudio: true,
    channelCount: 2,
    sampleRate: 48000,
  };
}

export function buildScreenShareCaptureOptions(
  settings: ScreenShareSettings,
  simpleAudioFallback = false
): ScreenShareCaptureOptions {
  const preset = getResolutionPreset(settings.resolution);
  return {
    video: true,
    audio: buildScreenShareAudioConstraints(simpleAudioFallback),
    resolution: {
      width: preset.width,
      height: preset.height,
      frameRate: settings.fps,
    },
    contentHint: getContentHint(settings),
    systemAudio: "include",
    suppressLocalAudioPlayback: settings.suppressLocalAudioPlayback,
  };
}

export function buildScreenShareVideoPublishOptions(
  settings: ScreenShareSettings
): TrackPublishOptions {
  const encoding = getPresetEncoding(settings);
  return {
    source: Track.Source.ScreenShare,
    stream: SCREEN_SHARE_STREAM_NAME,
    simulcast: false,
    videoCodec: settings.codec as VideoCodec,
    backupCodec: false,
    videoEncoding: encoding,
    screenShareEncoding: encoding,
    degradationPreference: getDegradationPreference(settings),
  };
}

export function buildScreenShareAudioPublishOptions(
  settings: ScreenShareSettings
): TrackPublishOptions {
  return {
    source: Track.Source.ScreenShareAudio,
    stream: SCREEN_SHARE_STREAM_NAME,
    audioPreset: {
      ...AudioPresets.musicHighQualityStereo,
      maxBitrate: settings.audioBitrate,
    },
    forceStereo: true,
    dtx: false,
    red: settings.red,
  };
}

export function formatQualityBadgeLabel(
  resolution: ScreenResolutionId,
  fps: ScreenFps
): string {
  const preset = getResolutionPreset(resolution);
  return `${preset.shortLabel} • ${fps}fps`;
}

export function loadLocalFileStreamSettings(): ScreenShareSettings {
  if (typeof window === "undefined") {
    return DEFAULT_SCREEN_SHARE_SETTINGS;
  }
  try {
    const raw = localStorage.getItem(LOCAL_FILE_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SCREEN_SHARE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ScreenShareSettings>;
    const validRes = SCREEN_RESOLUTION_PRESETS.some(
      (p) => p.id === parsed.resolution
    )
      ? (parsed.resolution as ScreenResolutionId)
      : DEFAULT_SCREEN_SHARE_SETTINGS.resolution;
    const validFps: ScreenFps = parsed.fps === 60 ? 60 : 30;
    const validMode: ScreenContentMode =
      parsed.mode === "text" ? "text" : "movie";
    const validCodec: ScreenCodec =
      parsed.codec === "vp8" || parsed.codec === "vp9" ? parsed.codec : "h264";
    const validAudioBitrate: ScreenAudioBitrate =
      parsed.audioBitrate === 192_000 ? 192_000 : 128_000;

    return {
      resolution: validRes,
      fps: validFps,
      mode: validMode,
      codec: validCodec,
      audioBitrate: validAudioBitrate,
      red: typeof parsed.red === "boolean" ? parsed.red : true,
      suppressLocalAudioPlayback: false,
    };
  } catch {
    return DEFAULT_SCREEN_SHARE_SETTINGS;
  }
}

export function saveLocalFileStreamSettings(
  settings: ScreenShareSettings
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      LOCAL_FILE_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function computeLocalFileCanvasSize(
  srcW: number,
  srcH: number,
  resolution: ScreenResolutionId
): { w: number; h: number } {
  const preset = getResolutionPreset(resolution);
  const safeW = srcW || preset.width;
  const safeH = srcH || preset.height;
  // Never upscale below-resolution source files
  const scale = Math.min(1, preset.width / safeW, preset.height / safeH);
  return {
    w: Math.max(2, Math.floor((safeW * scale) / 2) * 2),
    h: Math.max(2, Math.floor((safeH * scale) / 2) * 2),
  };
}

export function buildLocalFileVideoPublishOptions(
  settings: ScreenShareSettings
): TrackPublishOptions {
  const encoding = getPresetEncoding(settings);
  // Local File publishes as Track.Source.Unknown, so livekit-client reads videoEncoding
  return {
    name: LOCAL_FILE_VIDEO_NAME,
    source: Track.Source.Unknown,
    stream: LOCAL_FILE_STREAM_NAME,
    simulcast: false,
    videoCodec: settings.codec as VideoCodec,
    backupCodec: false,
    videoEncoding: encoding,
    degradationPreference: getDegradationPreference(settings),
  };
}

export function buildLocalFileAudioPublishOptions(
  settings: ScreenShareSettings
): TrackPublishOptions {
  return {
    name: LOCAL_FILE_AUDIO_NAME,
    source: Track.Source.Unknown,
    stream: LOCAL_FILE_STREAM_NAME,
    audioPreset: {
      ...AudioPresets.musicHighQualityStereo,
      maxBitrate: settings.audioBitrate,
    },
    forceStereo: true,
    dtx: false,
    red: settings.red,
  };
}
