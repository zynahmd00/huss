"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Music } from "lucide-react";

const VIEWBOX_SIZE = 320;
const CENTER = VIEWBOX_SIZE / 2;
const LOBES = 8;

function buildScallopedPath(
  baseRadius: number,
  amplitude: number,
  lobes = LOBES,
  samples = 64
): string {
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < samples; i++) {
    // Start at -90deg (12 o'clock) so progress advances clockwise from the top
    const angle = (i / samples) * Math.PI * 2 - Math.PI / 2;
    const r = baseRadius + amplitude * Math.cos(lobes * (angle + Math.PI / 2));
    pts.push({
      x: CENTER + r * Math.cos(angle),
      y: CENTER + r * Math.sin(angle),
    });
  }

  // Closed Catmull-Rom to cubic Bezier spline for organic smooth curves
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < samples; i++) {
    const p0 = pts[(i - 1 + samples) % samples];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % samples];
    const p3 = pts[(i + 2) % samples];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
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

const ART_PATH = buildScallopedPath(124, 6.5);
const TRACK_PATH = buildScallopedPath(138, 7);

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
  const clipId = useId();
  return (
    <div className={`relative shrink-0 ${className}`}>
      <svg
        viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={!alt}
        className="h-full w-full"
      >
        <defs>
          <clipPath id={clipId}>
            <path d={ART_PATH} />
          </clipPath>
        </defs>
        <path
          d={ART_PATH}
          fill="#181920"
          stroke={active ? "rgba(251,113,133,0.75)" : "rgba(255,255,255,0.12)"}
          strokeWidth={active ? 10 : 6}
        />
        {src ? (
          <image
            href={src}
            x={CENTER - 134}
            y={CENTER - 134}
            width={268}
            height={268}
            preserveAspectRatio="xMidYMid slice"
            clipPath={`url(#${clipId})`}
          />
        ) : (
          <g clipPath={`url(#${clipId})`}>
            <rect
              x={0}
              y={0}
              width={VIEWBOX_SIZE}
              height={VIEWBOX_SIZE}
              fill="rgba(244,63,94,0.16)"
            />
          </g>
        )}
      </svg>
      {!src && (
        <Music className="pointer-events-none absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-rose-300" />
      )}
      {active && (
        <span className="pointer-events-none absolute bottom-0 right-0 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[#0d0d11] bg-rose-500 text-white">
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
  artworkLoaded: boolean;
  onArtworkLoad: () => void;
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
  artworkLoaded,
  onArtworkLoad,
  onSeek,
  className = "",
}: ScallopedArtworkPlayerProps) {
  const clipId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const trackPathRef = useRef<SVGPathElement | null>(null);
  const draggingRef = useRef(false);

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
      opacity: playing ? 0.5 : 0.25,
    }),
    [playing]
  );

  return (
    <div
      className={`relative aspect-square select-none ${
        canSeek && duration > 0 ? "cursor-pointer" : "cursor-default"
      } ${className}`}
    >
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
        className="relative z-10 h-full w-full touch-none overflow-visible"
      >
        <defs>
          <clipPath id={clipId}>
            <path d={ART_PATH} />
          </clipPath>
        </defs>

        {/* Inner scalloped artwork background */}
        <path
          d={ART_PATH}
          fill="#15151b"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth="1"
        />

        {/* Artwork or fallback icon inside scalloped clipPath */}
        {artworkUrl ? (
          <>
            {!artworkLoaded && (
              <foreignObject
                x={CENTER - 134}
                y={CENTER - 134}
                width={268}
                height={268}
                clipPath={`url(#${clipId})`}
              >
                <div className="huss-skeleton h-full w-full" />
              </foreignObject>
            )}
            <image
              href={artworkUrl}
              x={CENTER - 134}
              y={CENTER - 134}
              width={268}
              height={268}
              preserveAspectRatio="xMidYMid slice"
              clipPath={`url(#${clipId})`}
              onLoad={onArtworkLoad}
              style={{
                opacity: artworkLoaded ? 1 : 0,
                transition: "opacity 240ms ease-out",
              }}
            />
          </>
        ) : null}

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

      {!artworkUrl && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <Music className="h-12 w-12 text-rose-400/80" />
        </div>
      )}
    </div>
  );
}
