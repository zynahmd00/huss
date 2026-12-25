"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Headphones, Music } from "lucide-react";

const VIEWBOX_SIZE = 320;
const CENTER = VIEWBOX_SIZE / 2;
const LOBES = 8;

function buildScallopedPath(
  baseRadius: number,
  amplitude: number,
  lobes = LOBES,
  samples = 64,
  normalized = false
): string {
  const scale = normalized ? VIEWBOX_SIZE : 1;
  const digits = normalized ? 5 : 2;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < samples; i++) {
    // Start at -90deg (12 o'clock) so progress advances clockwise from the top
    const angle = (i / samples) * Math.PI * 2 - Math.PI / 2;
    const r = baseRadius + amplitude * Math.cos(lobes * (angle + Math.PI / 2));
    pts.push({
      x: (CENTER + r * Math.cos(angle)) / scale,
      y: (CENTER + r * Math.sin(angle)) / scale,
    });
  }

  // Closed Catmull-Rom to cubic Bezier spline for organic smooth curves
  let d = `M ${pts[0].x.toFixed(digits)} ${pts[0].y.toFixed(digits)}`;
  for (let i = 0; i < samples; i++) {
    const p0 = pts[(i - 1 + samples) % samples];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % samples];
    const p3 = pts[(i + 2) % samples];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(digits)} ${cp1y.toFixed(digits)}, ${cp2x.toFixed(digits)} ${cp2y.toFixed(digits)}, ${p2.x.toFixed(digits)} ${p2.y.toFixed(digits)}`;
  }
  return d + " Z";
}

function getFallbackPoint(percent: number, baseRadius: number, amplitude: number) {
  const fraction = Math.max(0, Math.min(1, percent / 100));
  const angle = fraction * Math.PI * 2 - Math.PI / 2;
  const r = baseRadius + amplitude * Math.cos(LOBES * (angle + Math.PI / 2));
  return {
    x: CENTER + r * Math.cos(angle),
    y: CENTER + r * Math.sin(angle),
  };
}

function useSafeClipId(prefix: string): string {
  const rawId = useId();
  return `${prefix}-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

const ART_PATH = buildScallopedPath(124, 6.5);
const ART_PATH_NORM = buildScallopedPath(124, 6.5, LOBES, 64, true);
const TRACK_PATH = buildScallopedPath(138, 7);
const PLAY_BADGE_PATH = buildScallopedPath(136, 12);

/** Chunky 8-lobe scalloped white Play/Pause badge matching the Huss music identity. */
export function ScallopedPlayButton({
  playing,
  disabled,
  onClick,
  ariaLabel,
  className = "h-16 w-16",
}: {
  playing: boolean;
  disabled?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={ariaLabel ?? (playing ? "Pause" : "Play")}
      className={`group relative flex shrink-0 items-center justify-center transition-transform duration-150 hover:scale-[1.04] active:scale-95 disabled:opacity-40 ${className}`}
    >
      <svg
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full drop-shadow-[0_10px_24px_rgba(255,255,255,0.14)]"
      >
        <path
          d={PLAY_BADGE_PATH}
          fill="#f4f4f5"
          className="transition-colors duration-150 group-hover:fill-white"
        />
      </svg>
      <span className="relative z-10 flex items-center justify-center text-[#0b0b10]">
        {playing ? (
          <svg
            viewBox="0 0 24 24"
            className="h-6 w-6 fill-current"
            aria-hidden="true"
          >
            <rect x="6" y="4.5" width="4.5" height="15" rx="1.4" />
            <rect x="13.5" y="4.5" width="4.5" height="15" rx="1.4" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 24 24"
            className="h-6 w-6 translate-x-[1.5px] fill-current"
            aria-hidden="true"
          >
            <path d="M7.5 4.8c0-.9 1-1.45 1.78-1l11.2 7.2c.7.45.7 1.55 0 2l-11.2 7.2c-.78.5-1.78-.05-1.78-1V4.8z" />
          </svg>
        )}
      </span>
    </button>
  );
}

export function ScallopedThumb({
  src,
  alt = "",
  active = false,
  className = "h-10 w-10",
}: {
  src?: string;
  alt?: string;
  active?: boolean;
  className?: string;
}) {
  const clipId = useSafeClipId("huss-thumb-clip");
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [errorSrc, setErrorSrc] = useState<string | null>(null);
  const showImage = Boolean(src && errorSrc !== src);

  return (
    <div className={`relative shrink-0 ${className}`}>
      {/* Non-display:none SVG defs for CSS objectBoundingBox clip-path */}
      <svg
        aria-hidden="true"
        width="0"
        height="0"
        className="pointer-events-none absolute h-0 w-0 overflow-hidden"
      >
        <defs>
          <clipPath id={clipId} clipPathUnits="objectBoundingBox">
            <path d={ART_PATH_NORM} />
          </clipPath>
        </defs>
      </svg>

      {/* Base scalloped fill + border */}
      <svg
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={!alt}
        className="pointer-events-none absolute inset-0 z-0 h-full w-full"
      >
        <path
          d={ART_PATH}
          fill={showImage ? "#181920" : "rgba(244,63,94,0.14)"}
          stroke={active ? "rgba(251,113,133,0.75)" : "rgba(255,255,255,0.12)"}
          strokeWidth={active ? 10 : 6}
        />
      </svg>

      {/* HTML <img> clipped reliably to the exact scalloped shape */}
      {showImage ? (
        <div
          className="absolute inset-0 z-10 overflow-hidden"
          style={{
            clipPath: `url(#${clipId})`,
            WebkitClipPath: `url(#${clipId})`,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            onError={() => setErrorSrc(src ?? null)}
            className="h-full w-full object-cover object-center"
          />
        </div>
      ) : (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <Music className="h-4 w-4 text-rose-300" />
        </div>
      )}

      {/* Outer crisp ring stroke above artwork edge */}
      <svg
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
      >
        <path
          d={ART_PATH}
          fill="none"
          stroke={active ? "rgba(251,113,133,0.85)" : "rgba(255,255,255,0.14)"}
          strokeWidth={active ? 9 : 5}
        />
      </svg>

      {active && (
        <span className="pointer-events-none absolute bottom-0 right-0 z-30 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[#0d0d11] bg-rose-500 text-white">
          <Check className="h-2 w-2" strokeWidth={3} />
        </span>
      )}
    </div>
  );
}

interface ScallopedArtworkPlayerProps {
  artworkUrl?: string;
  title: string;
  currentTime: number;
  duration: number;
  playing: boolean;
  canSeek: boolean;
  artworkLoaded?: boolean;
  onArtworkLoad?: () => void;
  onSeek: (seconds: number) => void;
  className?: string;
}

export default function ScallopedArtworkPlayer({
  artworkUrl,
  title,
  currentTime,
  duration,
  playing,
  canSeek,
  onArtworkLoad,
  onSeek,
  className = "",
}: ScallopedArtworkPlayerProps) {
  const clipId = useSafeClipId("huss-artwork-clip");
  const svgRef = useRef<SVGSVGElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const trackPathRef = useRef<SVGPathElement | null>(null);
  const draggingRef = useRef(false);

  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [errorSrc, setErrorSrc] = useState<string | null>(null);

  const hasValidArtwork = Boolean(artworkUrl && errorSrc !== artworkUrl);
  const isArtworkReady = Boolean(hasValidArtwork && loadedSrc === artworkUrl);

  // Immediately reveal cached/already-complete thumbnails on mount or track change
  useEffect(() => {
    if (!artworkUrl) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      queueMicrotask(() => {
        setLoadedSrc(artworkUrl);
        onArtworkLoad?.();
      });
    }
  }, [artworkUrl, onArtworkLoad]);

  const progressPercent =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

  const [thumbPoint, setThumbPoint] = useState<{ x: number; y: number }>(() =>
    getFallbackPoint(progressPercent, 138, 7)
  );

  useEffect(() => {
    const pathEl = trackPathRef.current;
    if (!pathEl || typeof pathEl.getTotalLength !== "function") {
      setThumbPoint(getFallbackPoint(progressPercent, 138, 7));
      return;
    }
    const total = pathEl.getTotalLength();
    if (!Number.isFinite(total) || total <= 0) {
      setThumbPoint(getFallbackPoint(progressPercent, 138, 7));
      return;
    }
    const pt = pathEl.getPointAtLength((progressPercent / 100) * total);
    setThumbPoint({ x: pt.x, y: pt.y });
  }, [progressPercent]);

  const seekFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      if (!canSeek || duration <= 0 || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      // Angle clockwise starting from 12 o'clock (-PI/2)
      let angle = Math.atan2(clientY - cy, clientX - cx) + Math.PI / 2;
      if (angle < 0) angle += Math.PI * 2;
      const fraction = Math.max(0, Math.min(1, angle / (Math.PI * 2)));
      onSeek(fraction * duration);
    },
    [canSeek, duration, onSeek]
  );

  const fallbackHaloStyle = useMemo(
    () => ({
      opacity: playing ? 0.52 : 0.28,
    }),
    [playing]
  );

  return (
    <div
      className={`relative aspect-square select-none ${
        canSeek && duration > 0 ? "cursor-pointer" : "cursor-default"
      } ${className}`}
    >
      {/* Non-display:none SVG defs for CSS objectBoundingBox clip-path */}
      <svg
        aria-hidden="true"
        width="0"
        height="0"
        className="pointer-events-none absolute h-0 w-0 overflow-hidden"
      >
        <defs>
          <clipPath id={clipId} clipPathUnits="objectBoundingBox">
            <path d={ART_PATH_NORM} />
          </clipPath>
        </defs>
      </svg>

      {/* Hidden accessible range input synced to the same seek handler */}
      <input
        type="range"
        min={0}
        max={duration || 0}
        step={0.5}
        disabled={!canSeek || !duration}
        value={Math.min(currentTime, duration || 0)}
        onChange={(e) => onSeek(Number(e.target.value))}
        aria-label={`Seek ${title}`}
        className="sr-only"
      />

      {/* Soft ambient ring halo behind the scalloped disc */}
      <div
        aria-hidden="true"
        style={fallbackHaloStyle}
        className={`pointer-events-none absolute inset-[8%] rounded-full bg-[radial-gradient(circle,rgba(244,63,94,0.22)_0%,transparent_70%)] transition-opacity duration-500 ${
          playing ? "huss-halo-breathe" : ""
        }`}
      />

      {/* Layer 0: Scalloped dark fallback fill */}
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        className="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible"
      >
        <path
          d={ART_PATH}
          fill="#15151b"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth="1"
        />
      </svg>

      {/* Layer 1: HTML <img> clipped reliably via sanitized objectBoundingBox clipPath */}
      <div
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
        style={{
          clipPath: `url(#${clipId})`,
          WebkitClipPath: `url(#${clipId})`,
        }}
      >
        {hasValidArtwork ? (
          <>
            {!isArtworkReady && <div className="huss-skeleton absolute inset-0" />}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imgRef}
              key={artworkUrl}
              src={artworkUrl}
              alt={title}
              onLoad={() => {
                setLoadedSrc(artworkUrl ?? null);
                onArtworkLoad?.();
              }}
              onError={() => setErrorSrc(artworkUrl ?? null)}
              className="relative z-10 h-full w-full object-cover object-center transition-opacity duration-200"
              style={{ opacity: isArtworkReady ? 1 : 0 }}
            />
          </>
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[#15151b]">
            <Headphones className="h-12 w-12 text-rose-300/75" />
          </div>
        )}
      </div>

      {/* Layer 2: Scalloped hairline border, outer wavy progress ring, thumb dot & scrub capture */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        onPointerDown={(e) => {
          if (!canSeek || duration <= 0) return;
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          seekFromPointer(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          seekFromPointer(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // Ignore
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        className="relative z-20 h-full w-full touch-none overflow-visible"
      >
        {/* Subtle edge stroke framing the clipped artwork */}
        <path
          d={ART_PATH}
          fill="none"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth="1"
        />

        {/* Outer concentric wavy base track */}
        <path
          ref={trackPathRef}
          d={TRACK_PATH}
          fill="none"
          stroke="rgba(255,255,255,0.14)"
          strokeWidth="1.25"
        />

        {/* Active wavy progress arc */}
        <path
          d={TRACK_PATH}
          fill="none"
          stroke="#fb7185"
          strokeWidth="2.25"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={100}
          strokeDashoffset={100 - progressPercent}
          style={{ transition: "stroke-dashoffset 200ms linear" }}
        />

        {/* Progress thumb dot + subtle halo */}
        <circle
          cx={thumbPoint.x}
          cy={thumbPoint.y}
          r={8.5}
          fill="rgba(251,113,133,0.22)"
        />
        <circle
          cx={thumbPoint.x}
          cy={thumbPoint.y}
          r={4.2}
          fill="#ffffff"
          stroke="#fb7185"
          strokeWidth="1.5"
        />
      </svg>
    </div>
  );
}
