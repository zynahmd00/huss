"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LocalAudioTrack, LocalVideoTrack } from "livekit-client";
import {
  AlertTriangle,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  SCREEN_RESOLUTION_PRESETS,
  formatQualityBadgeLabel,
  getResolutionPreset,
  type ScreenAudioBitrate,
  type ScreenCodec,
  type ScreenContentMode,
  type ScreenFps,
  type ScreenResolutionId,
  type ScreenShareSettings,
} from "@/lib/screenShareConfig";

export interface LiveStreamStats {
  width: number;
  height: number;
  fps: number;
  videoMbps: number;
  audioKbps: number;
  packetLoss: number;
  limitation: string;
}

interface ScreenShareQualityPopoverProps {
  popoverTitle?: string;
  warningText?: string;
  showSuppressLocalAudio?: boolean;
  restartButtonLabel?: string;
  settings: ScreenShareSettings;
  activeCodecWhileSharing: ScreenCodec | null;
  activeAudioBitrateWhileSharing: ScreenAudioBitrate | null;
  activeRedWhileSharing: boolean | null;
  activeSuppressLocalWhileSharing: boolean | null;
  isSharing: boolean;
  requiresRestartNotice: boolean;
  videoTrack: LocalVideoTrack | null;
  audioTrack: LocalAudioTrack | null;
  onChangeSettings: (next: ScreenShareSettings) => void;
  onRestartShare: () => void;
}

export default function ScreenShareQualityPopover({
  popoverTitle = "Screen Share Quality",
  warningText = "Needs strong upload speed & PC encoder",
  showSuppressLocalAudio = true,
  restartButtonLabel = "Apply (may re-prompt)",
  settings,
  activeCodecWhileSharing,
  activeAudioBitrateWhileSharing,
  activeRedWhileSharing,
  activeSuppressLocalWhileSharing,
  isSharing,
  requiresRestartNotice,
  videoTrack,
  audioTrack,
  onChangeSettings,
  onRestartShare,
}: ScreenShareQualityPopoverProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null
  );
  const [stats, setStats] = useState<LiveStreamStats | null>(null);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const prevSampleRef = useRef<{
    ts: number;
    videoBytes: number;
    audioBytes: number;
  } | null>(null);

  const preset = getResolutionPreset(settings.resolution);

  const needsRestart =
    isSharing &&
    (requiresRestartNotice ||
      (activeCodecWhileSharing !== null &&
        activeCodecWhileSharing !== settings.codec) ||
      (activeAudioBitrateWhileSharing !== null &&
        activeAudioBitrateWhileSharing !== settings.audioBitrate) ||
      (activeRedWhileSharing !== null &&
        activeRedWhileSharing !== settings.red) ||
      (showSuppressLocalAudio &&
        activeSuppressLocalWhileSharing !== null &&
        activeSuppressLocalWhileSharing !==
          settings.suppressLocalAudioPlayback));

  const updatePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popW = Math.min(340, window.innerWidth - 24);
    const left = Math.max(
      12,
      Math.min(
        window.innerWidth - popW - 12,
        rect.left + rect.width / 2 - popW / 2
      )
    );
    const estimatedH = 440;
    const topAbove = rect.top - estimatedH - 10;
    const top =
      topAbove >= 12
        ? topAbove
        : Math.max(12, Math.min(window.innerHeight - estimatedH - 12, rect.bottom + 8));
    setCoords({ top, left });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const handleResize = () => updatePosition();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current?.contains(target) ||
        buttonRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("keydown", handleKey);
    document.addEventListener("mousedown", handleOutside);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("keydown", handleKey);
      document.removeEventListener("mousedown", handleOutside);
    };
  }, [open, updatePosition]);

  // Poll RTCRtpSender.getStats() every 2s while popover is open & sharing
  useEffect(() => {
    if (!open || !isSharing || !videoTrack) {
      prevSampleRef.current = null;
      return;
    }

    let cancelled = false;

    const sample = async () => {
      const vSender = videoTrack.sender;
      if (!vSender || typeof vSender.getStats !== "function") return;
      try {
        const vReport = await vSender.getStats();
        let width = 0;
        let height = 0;
        let fps = 0;
        let videoBytes = 0;
        let limitation = "none";
        let packetLoss = 0;

        vReport.forEach((entry) => {
          if (entry.type === "outbound-rtp" && entry.kind === "video") {
            width = Number(entry.frameWidth || width);
            height = Number(entry.frameHeight || height);
            fps = Number(entry.framesPerSecond || fps);
            videoBytes += Number(entry.bytesSent || 0);
            if (typeof entry.qualityLimitationReason === "string") {
              limitation = entry.qualityLimitationReason;
            }
          }
          if (entry.type === "remote-inbound-rtp" && entry.kind === "video") {
            if (typeof entry.fractionLost === "number") {
              packetLoss = Math.round(entry.fractionLost * 1000) / 10;
            }
          }
        });

        let audioBytes = 0;
        const aSender = audioTrack?.sender;
        if (aSender && typeof aSender.getStats === "function") {
          const aReport = await aSender.getStats();
          aReport.forEach((entry) => {
            if (entry.type === "outbound-rtp" && entry.kind === "audio") {
              audioBytes += Number(entry.bytesSent || 0);
            }
          });
        }

        const now = performance.now();
        const prev = prevSampleRef.current;
        let videoMbps = 0;
        let audioKbps = 0;
        if (prev && now > prev.ts) {
          const dtSec = (now - prev.ts) / 1000;
          videoMbps =
            Math.max(0, ((videoBytes - prev.videoBytes) * 8) / dtSec) /
            1_000_000;
          audioKbps =
            Math.max(0, ((audioBytes - prev.audioBytes) * 8) / dtSec) / 1000;
        }
        prevSampleRef.current = { ts: now, videoBytes, audioBytes };

        if (!cancelled) {
          setStats({
            width,
            height,
            fps: Math.round(fps),
            videoMbps: Math.round(videoMbps * 100) / 100,
            audioKbps: Math.round(audioKbps),
            packetLoss,
            limitation,
          });
        }
      } catch {
        // Ignore transient getStats failures
      }
    };

    void sample();
    const timer = window.setInterval(() => {
      void sample();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, isSharing, videoTrack, audioTrack]);

  const update = <K extends keyof ScreenShareSettings>(
    key: K,
    value: ScreenShareSettings[K]
  ) => {
    onChangeSettings({ ...settings, [key]: value });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title="Stream Quality Settings"
        aria-label="Stream quality settings"
        className={`hidden h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition active:scale-[0.98] lg:inline-flex lg:h-auto lg:px-3 lg:py-2 ${
          open
            ? "border-[var(--huss-accent)]/50 bg-[var(--huss-accent)]/15 text-[var(--huss-accent-light)]"
            : "border-white/[0.08] bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--huss-accent-light)]" />
        <span className="tabular-nums">
          {formatQualityBadgeLabel(settings.resolution, settings.fps)}
        </span>
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            style={
              coords
                ? { top: coords.top, left: coords.left }
                : { bottom: 72, left: 16 }
            }
            className="fixed z-[80] w-[min(340px,calc(100vw-24px))] rounded-2xl border border-white/15 bg-[#0f0f13]/95 p-4 text-zinc-100 shadow-[0_24px_70px_rgba(0,0,0,0.85)] backdrop-blur-xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-[var(--huss-accent-light)]" />
                <span className="font-heading text-sm font-semibold text-white">
                  {popoverTitle}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close stream quality"
                className="rounded-lg p-1 text-zinc-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Resolution */}
            <div className="mb-3">
              <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Resolution
              </label>
              <div className="grid grid-cols-5 gap-1">
                {SCREEN_RESOLUTION_PRESETS.map((p) => {
                  const active = settings.resolution === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => update("resolution", p.id as ScreenResolutionId)}
                      className={`rounded-lg border px-1.5 py-1.5 text-[11px] font-semibold transition ${
                        active
                          ? "border-[var(--huss-accent)] bg-[var(--huss-accent)]/20 text-[var(--huss-accent-light)]"
                          : "border-white/10 bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {p.shortLabel}
                    </button>
                  );
                })}
              </div>
              {preset.highBandwidthWarning && (
                <div className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-200">
                  <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                  <span>{warningText}</span>
                </div>
              )}
            </div>

            {/* Frame Rate + Mode */}
            <div className="mb-3 grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Frame Rate
                </label>
                <div className="grid grid-cols-2 gap-1">
                  {([30, 60] as ScreenFps[]).map((fps) => {
                    const active = settings.fps === fps;
                    return (
                      <button
                        key={fps}
                        type="button"
                        onClick={() => update("fps", fps)}
                        className={`rounded-lg border py-1.5 text-[11px] font-semibold transition ${
                          active
                            ? "border-[var(--huss-accent)] bg-[var(--huss-accent)]/20 text-[var(--huss-accent-light)]"
                            : "border-white/10 bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
                        }`}
                      >
                        {fps} fps
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Content Mode
                </label>
                <div className="grid grid-cols-2 gap-1">
                  {(
                    [
                      { id: "movie", label: "Movie" },
                      { id: "text", label: "Text" },
                    ] as { id: ScreenContentMode; label: string }[]
                  ).map((m) => {
                    const active = settings.mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => update("mode", m.id)}
                        className={`rounded-lg border py-1.5 text-[11px] font-semibold transition ${
                          active
                            ? "border-[var(--huss-accent)] bg-[var(--huss-accent)]/20 text-[var(--huss-accent-light)]"
                            : "border-white/10 bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Codec */}
            <div className="mb-3">
              <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Video Codec
              </label>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: "h264", label: "H.264" },
                    { id: "vp8", label: "VP8" },
                    { id: "vp9", label: "VP9" },
                  ] as { id: ScreenCodec; label: string }[]
                ).map((c) => {
                  const active = settings.codec === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => update("codec", c.id)}
                      className={`rounded-lg border py-1.5 text-[11px] font-semibold transition ${
                        active
                          ? "border-[var(--huss-accent)] bg-[var(--huss-accent)]/20 text-[var(--huss-accent-light)]"
                          : "border-white/10 bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Stereo Audio */}
            <div className="mb-3 space-y-2 rounded-xl border border-white/[0.08] bg-[#141419] p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Stereo Audio
                </span>
                <div className="flex gap-1">
                  {(
                    [
                      { value: 128_000, label: "128k" },
                      { value: 192_000, label: "192k" },
                    ] as { value: ScreenAudioBitrate; label: string }[]
                  ).map((a) => (
                    <button
                      key={a.value}
                      type="button"
                      onClick={() => update("audioBitrate", a.value)}
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
                        settings.audioBitrate === a.value
                          ? "border-[var(--huss-accent)] bg-[var(--huss-accent)]/20 text-[var(--huss-accent-light)]"
                          : "border-white/10 bg-[#18191F] text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between text-[11px] text-zinc-300">
                <span>Packet-loss protection (RED)</span>
                <input
                  type="checkbox"
                  checked={settings.red}
                  onChange={(e) => update("red", e.target.checked)}
                  className="h-3.5 w-3.5 accent-amber-500"
                />
              </label>

              {showSuppressLocalAudio && (
                <label className="flex cursor-pointer items-center justify-between text-[11px] text-zinc-300">
                  <span>Mute local tab audio</span>
                  <input
                    type="checkbox"
                    checked={settings.suppressLocalAudioPlayback}
                    onChange={(e) =>
                      update("suppressLocalAudioPlayback", e.target.checked)
                    }
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                </label>
              )}
            </div>

            {/* Live Stats */}
            {isSharing && (
              <div className="mb-3 rounded-xl border border-emerald-500/20 bg-emerald-950/20 px-2.5 py-2 font-mono text-[10px] tabular-nums text-zinc-300">
                {stats && stats.width > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-emerald-300">
                      {stats.width}×{stats.height} @ {stats.fps}fps
                    </span>
                    <span>{stats.videoMbps.toFixed(2)} Mbps</span>
                    <span>Audio {stats.audioKbps} kbps</span>
                    <span>Loss {stats.packetLoss}%</span>
                    <span
                      className={
                        stats.limitation !== "none"
                          ? "text-amber-300"
                          : "text-zinc-400"
                      }
                    >
                      Limit: {stats.limitation}
                    </span>
                  </div>
                ) : (
                  <span className="text-zinc-400">
                    Collecting live stream stats...
                  </span>
                )}
              </div>
            )}

            {needsRestart && (
              <button
                type="button"
                onClick={() => {
                  onRestartShare();
                  setOpen(false);
                }}
                className="w-full rounded-xl bg-[var(--huss-accent)] px-3 py-2 text-xs font-semibold text-[var(--huss-accent-fg)] transition hover:opacity-90"
              >
                {restartButtonLabel}
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
