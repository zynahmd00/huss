"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  FileAudio,
  Headphones,
  Heart,
  Link2,
  ListMusic,
  Music2,
  Play,
  Plus,
  Radio,
  Search,
  Shield,
  Sliders,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { isSupabaseConfigured } from "@/lib/supabase";
import { validateRemoteMediaUrl } from "@/lib/mediaUrl";
import { type ScreenAudioBitrate } from "@/lib/screenShareConfig";
import HoldToConfirmButton from "@/components/HoldToConfirmButton";
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";
import type { MusicQueueItem } from "@/components/ListenTogetherPlayer";

export type LibraryTab = "queue" | "liked" | "recent" | "local";
export type HomeFilter = "all" | "youtube" | "direct" | "local";
export type AddSubTab = "all" | "direct" | "local";

export function getTrackStableKey(item: MusicQueueItem): string {
  if (item.kind === "youtube" && item.youtubeId) return `yt:${item.youtubeId}`;
  if (item.kind === "direct") return `url:${item.url}`;
  return `local:${item.title.toLowerCase()}`;
}

export function SquareArtwork({
  src,
  alt,
  className = "",
  iconClassName = "h-10 w-10",
  roundedClass = "rounded-2xl",
}: {
  src?: string;
  alt: string;
  className?: string;
  iconClassName?: string;
  roundedClass?: string;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [errorSrc, setErrorSrc] = useState<string | null>(null);
  const canShowImg = Boolean(src && errorSrc !== src);
  const isReady = Boolean(canShowImg && loadedSrc === src);

  useEffect(() => {
    if (!src) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      queueMicrotask(() => setLoadedSrc(src));
    }
  }, [src]);

  return (
    <div
      className={`relative overflow-hidden bg-[#15151e] ${roundedClass} ${className}`}
    >
      {canShowImg ? (
        <>
          {!isReady && <div className="huss-skeleton absolute inset-0" />}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            key={src}
            src={src}
            alt={alt}
            onLoad={() => setLoadedSrc(src ?? null)}
            onError={() => setErrorSrc(src ?? null)}
            className="h-full w-full object-cover object-center transition-opacity duration-200"
            style={{ opacity: isReady ? 1 : 0 }}
          />
        </>
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1d1c28] to-[#111118]">
          <Headphones className={`text-rose-300/65 ${iconClassName}`} />
        </div>
      )}
    </div>
  );
}

export function AudioQualityControls({
  audioBitrate,
  redEnabled,
  onChangeBitrate,
  onChangeRed,
}: {
  audioBitrate: ScreenAudioBitrate;
  redEnabled: boolean;
  onChangeBitrate: (b: ScreenAudioBitrate) => void;
  onChangeRed: (enabled: boolean) => void;
}) {
  return (
    <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-300">
          Stereo Bitrate
        </span>
        <div className="flex gap-1">
          {([128_000, 192_000] as ScreenAudioBitrate[]).map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => onChangeBitrate(b)}
              className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] font-semibold transition ${
                audioBitrate === b
                  ? "border-rose-400/70 bg-rose-500/20 text-rose-200"
                  : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {b === 192_000 ? "192k" : "128k"}
            </button>
          ))}
        </div>
      </div>
      <label className="flex cursor-pointer items-center justify-between text-[11px] text-zinc-300">
        <span>Packet-loss protection (RED)</span>
        <input
          type="checkbox"
          checked={redEnabled}
          onChange={(e) => onChangeRed(e.target.checked)}
          className="h-3.5 w-3.5 accent-rose-500"
        />
      </label>
    </div>
  );
}

export function TrackRow({
  item,
  isActive = false,
  liked = false,
  canControl = false,
  showLike = false,
  onPlay,
  onQueue,
  onRemove,
  onToggleLike,
}: {
  item: MusicQueueItem;
  isActive?: boolean;
  liked?: boolean;
  canControl?: boolean;
  showLike?: boolean;
  onPlay: () => void;
  onQueue?: () => void;
  onRemove?: () => void;
  onToggleLike: () => void;
}) {
  return (
    <div
      onClick={onPlay}
      className={`group flex cursor-pointer items-center gap-2.5 rounded-2xl border p-2 transition ${
        isActive
          ? "border-rose-400/35 bg-rose-500/[0.08]"
          : "border-white/[0.06] bg-white/[0.025] hover:bg-white/[0.06]"
      }`}
    >
      <SquareArtwork
        src={item.thumbnailUrl}
        alt={item.title}
        roundedClass="rounded-xl"
        className="h-11 w-11 shrink-0"
        iconClassName="h-4 w-4"
      />
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-xs font-medium ${
            isActive ? "text-rose-200" : "text-zinc-100"
          }`}
        >
          {item.title}
        </p>
        <p className="truncate text-[10px] text-zinc-500">
          {item.kind === "youtube"
            ? "YouTube"
            : item.kind === "local"
            ? "Local"
            : "Direct"}{" "}
          · {item.addedBy}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {showLike && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleLike();
            }}
            aria-label={liked ? "Unlike" : "Like"}
            className={`rounded-full p-1.5 transition ${
              liked ? "text-rose-400" : "text-zinc-500 hover:text-zinc-200"
            }`}
          >
            <Heart className={`h-3.5 w-3.5 ${liked ? "fill-current" : ""}`} />
          </button>
        )}
        {onQueue && canControl && item.kind !== "local" && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onQueue();
            }}
            aria-label={`Queue ${item.title}`}
            className="rounded-full p-1.5 text-zinc-500 hover:bg-white/10 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
        {onRemove && canControl && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            aria-label={`Remove ${item.title}`}
            className="rounded-full p-1.5 text-zinc-500 hover:bg-white/10 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

const HAIRLINE_BTN =
  "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] text-zinc-200 transition hover:bg-white/[0.1] active:scale-95 disabled:opacity-35";

export function LibraryView({
  isDesktopCompact = false,
  isVerifiedHost,
  allowGuestsControl,
  canControl,
  libraryTab,
  upcomingQueue,
  likedTracks,
  recentTracks,
  localSavedTracks,
  currentTrackKey,
  audioBitrate,
  redEnabled,
  localError,
  onChangeTab,
  onToggleGuestControl,
  onOpenAudioQuality,
  onOpenAdd,
  onPickLocalFile,
  onChangeBitrate,
  onChangeRed,
  onPlayQueueItem,
  onPlaySavedTrack,
  onRemoveQueueItem,
  onClearQueue,
  onToggleLike,
}: {
  isDesktopCompact?: boolean;
  isVerifiedHost: boolean;
  allowGuestsControl: boolean;
  canControl: boolean;
  libraryTab: LibraryTab;
  upcomingQueue: MusicQueueItem[];
  likedTracks: MusicQueueItem[];
  recentTracks: MusicQueueItem[];
  localSavedTracks: MusicQueueItem[];
  currentTrackKey: string;
  audioBitrate: ScreenAudioBitrate;
  redEnabled: boolean;
  localError: string | null;
  onChangeTab: (tab: LibraryTab) => void;
  onToggleGuestControl: () => void;
  onOpenAudioQuality: () => void;
  onOpenAdd: () => void;
  onPickLocalFile: () => void;
  onChangeBitrate: (b: ScreenAudioBitrate) => void;
  onChangeRed: (enabled: boolean) => void;
  onPlayQueueItem: (item: MusicQueueItem) => void;
  onPlaySavedTrack: (item: MusicQueueItem, playNow: boolean) => void;
  onRemoveQueueItem: (id: string) => void;
  onClearQueue: () => void;
  onToggleLike: (item: MusicQueueItem) => void;
}) {
  const { scrollRef, contentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const upcomingCount = upcomingQueue.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!isDesktopCompact && (
        <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
          <h2 className="font-heading text-xl font-bold tracking-tight text-white">
            Library
          </h2>
          <div className="flex items-center gap-1.5">
            {isVerifiedHost && (
              <button
                type="button"
                onClick={onToggleGuestControl}
                aria-label="Toggle guest controls"
                className={HAIRLINE_BTN}
              >
                {allowGuestsControl ? (
                  <Users className="h-4 w-4 text-zinc-300" />
                ) : (
                  <Shield className="h-4 w-4 text-rose-400" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAudioQuality}
              aria-label="Audio quality settings"
              className={HAIRLINE_BTN}
            >
              <Sliders className="h-4 w-4" />
            </button>
            {canControl && (
              <button
                type="button"
                onClick={onOpenAdd}
                aria-label="Add track"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-rose-500 text-white hover:bg-rose-400"
              >
                <Plus className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex shrink-0 gap-1.5 overflow-x-auto px-3.5 pb-2 pt-1">
        {(
          [
            { id: "queue", label: "Queue" },
            { id: "liked", label: "Liked" },
            { id: "recent", label: "Recent" },
            { id: "local", label: "Local" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onChangeTab(t.id)}
            className={`shrink-0 rounded-full border px-3 py-1 text-[11px] font-medium transition ${
              libraryTab === t.id
                ? "border-rose-400/50 bg-rose-500/20 text-rose-200"
                : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        ref={scrollRef}
        className={`min-h-0 flex-1 overflow-y-auto px-3.5 py-2 ${
          isDesktopCompact ? "pb-4" : "pb-32"
        }`}
        style={{ overscrollBehaviorY: "contain" }}
      >
        <div ref={contentRef} className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: "liked" as LibraryTab,
                  label: "Liked Music",
                  count: likedTracks.length,
                  Icon: Heart,
                },
                {
                  id: "queue" as LibraryTab,
                  label: "Up Next",
                  count: upcomingCount,
                  Icon: ListMusic,
                },
                {
                  id: "recent" as LibraryTab,
                  label: "Recently Played",
                  count: recentTracks.length,
                  Icon: Clock,
                },
                {
                  id: "local" as LibraryTab,
                  label: "Local Files",
                  count: localSavedTracks.length,
                  Icon: FileAudio,
                },
              ] as const
            ).map(({ id, label, count, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onChangeTab(id)}
                className={`flex items-center gap-2.5 rounded-2xl border p-2.5 text-left transition ${
                  libraryTab === id
                    ? "border-rose-400/40 bg-rose-500/[0.1]"
                    : "border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.06]"
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-rose-300">
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-semibold text-zinc-100">
                    {label}
                  </p>
                  <p className="font-mono text-[10px] text-zinc-500">{count}</p>
                </div>
              </button>
            ))}
          </div>

          {libraryTab === "queue" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Up Next ({upcomingCount})
                </span>
                {canControl && upcomingCount > 0 && (
                  <HoldToConfirmButton
                    holdDuration={1200}
                    holdingLabel="Hold..."
                    onConfirm={onClearQueue}
                    title="Hold 1.2s to clear queue"
                    ariaLabel="Hold to clear queue"
                    fillClassName="bg-rose-500/40"
                    className="rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                  >
                    Clear Queue
                  </HoldToConfirmButton>
                )}
              </div>
              {upcomingQueue.length === 0 ? (
                <div className="huss-empty-enter rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center">
                  <p className="text-xs font-medium text-zinc-300">
                    No upcoming tracks
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Add songs from Paste / Search to line them up.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {upcomingQueue.map((item) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      canControl={canControl}
                      showLike
                      liked={likedTracks.some(
                        (x) => getTrackStableKey(x) === getTrackStableKey(item)
                      )}
                      onToggleLike={() => onToggleLike(item)}
                      onPlay={() => onPlayQueueItem(item)}
                      onRemove={() => onRemoveQueueItem(item.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {libraryTab === "liked" && (
            <div className="space-y-2">
              {likedTracks.length === 0 ? (
                <div className="huss-empty-enter rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center">
                  <Heart className="mx-auto mb-2 h-6 w-6 text-zinc-600" />
                  <p className="text-xs font-medium text-zinc-300">
                    No liked tracks yet
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Tap the heart on any song to save it here.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {likedTracks.map((item) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      isActive={currentTrackKey === getTrackStableKey(item)}
                      canControl={canControl}
                      showLike
                      liked
                      onToggleLike={() => onToggleLike(item)}
                      onPlay={() => onPlaySavedTrack(item, true)}
                      onQueue={() => onPlaySavedTrack(item, false)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {libraryTab === "recent" && (
            <div className="space-y-2">
              {recentTracks.length === 0 ? (
                <div className="huss-empty-enter rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center">
                  <Clock className="mx-auto mb-2 h-6 w-6 text-zinc-600" />
                  <p className="text-xs font-medium text-zinc-300">
                    No recent history yet
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {recentTracks.map((item) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      isActive={currentTrackKey === getTrackStableKey(item)}
                      canControl={canControl}
                      showLike
                      liked={likedTracks.some(
                        (x) => getTrackStableKey(x) === getTrackStableKey(item)
                      )}
                      onToggleLike={() => onToggleLike(item)}
                      onPlay={() => onPlaySavedTrack(item, true)}
                      onQueue={() => onPlaySavedTrack(item, false)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {libraryTab === "local" && (
            <div className="space-y-3">
              <button
                type="button"
                disabled={!canControl}
                onClick={onPickLocalFile}
                className="flex w-full flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 bg-white/[0.025] px-4 py-6 text-center transition hover:border-rose-400/45 hover:bg-white/[0.05] disabled:opacity-40"
              >
                <Upload className="mb-2 h-6 w-6 text-rose-400" />
                <span className="text-xs font-semibold text-white">
                  Choose local audio file
                </span>
                <span className="mt-1 text-[10px] text-zinc-500">
                  .mp3, .m4a, .flac, .wav, .ogg · raw stereo via LiveKit
                </span>
              </button>
              <AudioQualityControls
                audioBitrate={audioBitrate}
                redEnabled={redEnabled}
                onChangeBitrate={onChangeBitrate}
                onChangeRed={onChangeRed}
              />
              {localError && (
                <p className="text-[11px] text-rose-300">{localError}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function HomeView({
  isDesktopCompact = false,
  roomId,
  isVerifiedHost,
  allowGuestsControl,
  isPublishingLocalAudio,
  isReceivingLocalAudio,
  homeFilter,
  quickPicks,
  likedTracks,
  liveMembers,
  participantCount,
  copiedCode,
  copiedLink,
  onChangeFilter,
  onToggleGuestControl,
  onCopyCode,
  onCopyLink,
  onOpenAdd,
  onOpenLiked,
  onPlaySavedTrack,
}: {
  isDesktopCompact?: boolean;
  roomId: string;
  isVerifiedHost: boolean;
  allowGuestsControl: boolean;
  isPublishingLocalAudio: boolean;
  isReceivingLocalAudio: boolean;
  homeFilter: HomeFilter;
  quickPicks: MusicQueueItem[];
  likedTracks: MusicQueueItem[];
  liveMembers: Array<{ identity: string; name: string; isLocal: boolean }>;
  participantCount?: number;
  copiedCode: boolean;
  copiedLink: boolean;
  onChangeFilter: (f: HomeFilter) => void;
  onToggleGuestControl: () => void;
  onCopyCode: () => void;
  onCopyLink: () => void;
  onOpenAdd: () => void;
  onOpenLiked: () => void;
  onPlaySavedTrack: (item: MusicQueueItem, playNow: boolean) => void;
}) {
  const { scrollRef, contentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!isDesktopCompact && (
        <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
          <div>
            <div className="flex items-center gap-1.5 font-heading text-base font-extrabold tracking-tight text-white">
              <span className="h-2 w-2 rounded-full bg-rose-400 shadow-[0_0_8px_#fb7185]" />
              <span>
                huss<span className="text-rose-400">.</span>
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">Listen Together</p>
          </div>
          <div className="flex items-center gap-1.5">
            {isVerifiedHost && (
              <button
                type="button"
                onClick={onToggleGuestControl}
                aria-label="Toggle guest controls"
                title={
                  allowGuestsControl
                    ? "Guests can control music"
                    : "Host controls music"
                }
                className={HAIRLINE_BTN}
              >
                {allowGuestsControl ? (
                  <Users className="h-4 w-4 text-zinc-200" />
                ) : (
                  <Shield className="h-4 w-4 text-rose-400" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onCopyCode}
              aria-label="Copy room code"
              className={HAIRLINE_BTN}
            >
              {copiedCode ? (
                <Check className="h-4 w-4 text-emerald-400" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onCopyLink}
              aria-label="Copy room link"
              className={HAIRLINE_BTN}
            >
              {copiedLink ? (
                <Check className="h-4 w-4 text-emerald-400" />
              ) : (
                <Link2 className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      )}

      <div className="flex shrink-0 gap-1.5 overflow-x-auto px-3.5 pb-2 pt-1">
        {(
          [
            { id: "all", label: "All" },
            { id: "youtube", label: "YouTube" },
            { id: "direct", label: "Direct" },
            { id: "local", label: "Local" },
          ] as const
        ).map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onChangeFilter(c.id)}
            className={`shrink-0 rounded-full border px-3 py-1 text-[11px] font-medium transition ${
              homeFilter === c.id
                ? "border-white/20 bg-white text-[#0b0b10]"
                : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div
        ref={scrollRef}
        className={`min-h-0 flex-1 overflow-y-auto px-3.5 py-2 ${
          isDesktopCompact ? "pb-4" : "pb-32"
        }`}
        style={{ overscrollBehaviorY: "contain" }}
      >
        <div ref={contentRef} className="space-y-4">
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-heading text-sm font-semibold text-white">
                Quick Picks
              </h3>
              <button
                type="button"
                onClick={onOpenAdd}
                className="text-[11px] font-medium text-rose-300 hover:text-rose-200"
              >
                + Paste
              </button>
            </div>
            {quickPicks.length === 0 ? (
              <button
                type="button"
                onClick={onOpenAdd}
                className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-white/12 bg-white/[0.025] p-4 text-left transition hover:border-rose-400/40"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-300">
                  <Music2 className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-xs font-semibold text-zinc-100">
                    Paste a song to start your picks
                  </p>
                  <p className="text-[10px] text-zinc-500">
                    YouTube, YouTube Music, direct URL, or local audio
                  </p>
                </div>
              </button>
            ) : (
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {quickPicks.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onPlaySavedTrack(item, true)}
                    className="group w-28 shrink-0 text-left"
                  >
                    <SquareArtwork
                      src={item.thumbnailUrl}
                      alt={item.title}
                      roundedClass="rounded-2xl"
                      className="aspect-square w-full ring-1 ring-white/10 transition group-hover:ring-rose-400/50"
                      iconClassName="h-7 w-7"
                    />
                    <p className="mt-1.5 line-clamp-1 text-[11px] font-medium text-zinc-100">
                      {item.title}
                    </p>
                    <p className="truncate text-[10px] text-zinc-500">
                      {item.addedBy}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-white/[0.08] bg-white/[0.035] p-3.5 backdrop-blur-xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/15 text-rose-300">
                  <Radio className="h-4 w-4" />
                </span>
                <div>
                  <p className="font-mono text-xs font-bold tracking-wider text-white">
                    {roomId}
                  </p>
                  <p className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isPublishingLocalAudio || isReceivingLocalAudio
                          ? "bg-emerald-400"
                          : isSupabaseConfigured()
                          ? "bg-emerald-400/80"
                          : "bg-zinc-500"
                      }`}
                    />
                    {isPublishingLocalAudio || isReceivingLocalAudio
                      ? "Stereo Live"
                      : allowGuestsControl
                      ? "Synced live"
                      : "Host controls music"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={onCopyCode}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-zinc-200 hover:bg-white/10"
                >
                  {copiedCode ? "Copied" : "Code"}
                </button>
                <button
                  type="button"
                  onClick={onCopyLink}
                  className="rounded-lg bg-rose-500/90 px-2 py-1 text-[10px] font-semibold text-white hover:bg-rose-400"
                >
                  {copiedLink ? "Copied" : "Link"}
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] text-zinc-300">
                <Users className="h-3 w-3 text-rose-300" />
                {participantCount ?? liveMembers.length} in room
              </span>
              {liveMembers.slice(0, 6).map((m) => (
                <span
                  key={m.identity}
                  className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-zinc-300"
                >
                  {m.name}
                  {m.isLocal ? " (you)" : ""}
                </span>
              ))}
            </div>
          </section>

          {likedTracks.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-heading text-sm font-semibold text-white">
                  Liked Music
                </h3>
                <button
                  type="button"
                  onClick={onOpenLiked}
                  className="text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  See all
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {likedTracks.slice(0, 6).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onPlaySavedTrack(item, true)}
                    className="group text-left"
                  >
                    <SquareArtwork
                      src={item.thumbnailUrl}
                      alt={item.title}
                      roundedClass="rounded-xl"
                      className="aspect-square w-full ring-1 ring-white/10 transition group-hover:ring-rose-400/50"
                      iconClassName="h-6 w-6"
                    />
                    <p className="mt-1 line-clamp-1 text-[10px] font-medium text-zinc-200">
                      {item.title}
                    </p>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function AddView({
  isDesktopCompact = false,
  canControl,
  urlInput,
  urlInputRef,
  isLoadingMeta,
  pasteHint,
  localError,
  addSubTab,
  historyMatches,
  likedTracks,
  currentTrackKey,
  audioBitrate,
  redEnabled,
  onChangeUrl,
  onPaste,
  onAddLink,
  onChangeSubTab,
  onPickLocalFile,
  onChangeBitrate,
  onChangeRed,
  onPlaySavedTrack,
  onToggleLike,
}: {
  isDesktopCompact?: boolean;
  canControl: boolean;
  urlInput: string;
  urlInputRef: React.RefObject<HTMLInputElement | null>;
  isLoadingMeta: boolean;
  pasteHint: string | null;
  localError: string | null;
  addSubTab: AddSubTab;
  historyMatches: MusicQueueItem[];
  likedTracks: MusicQueueItem[];
  currentTrackKey: string;
  audioBitrate: ScreenAudioBitrate;
  redEnabled: boolean;
  onChangeUrl: (v: string) => void;
  onPaste: () => void;
  onAddLink: (mode: "play" | "queue") => void;
  onChangeSubTab: (t: AddSubTab) => void;
  onPickLocalFile: () => void;
  onChangeBitrate: (b: ScreenAudioBitrate) => void;
  onChangeRed: (enabled: boolean) => void;
  onPlaySavedTrack: (item: MusicQueueItem, playNow: boolean) => void;
  onToggleLike: (item: MusicQueueItem) => void;
}) {
  const { scrollRef, contentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const trimmed = urlInput.trim();
  const isValidUrl = trimmed.length > 0 && Boolean(validateRemoteMediaUrl(trimmed));
  const looksLikeUrl = /^https?:\/\//i.test(trimmed);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!isDesktopCompact && (
        <div className="shrink-0 px-4 pb-1 pt-3">
          <h2 className="font-heading text-xl font-bold tracking-tight text-white">
            Add &amp; Search
          </h2>
        </div>
      )}

      <div className="shrink-0 space-y-2 px-3.5 pb-2 pt-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-zinc-500" />
          <input
            ref={urlInputRef}
            type="text"
            disabled={!canControl}
            value={urlInput}
            onChange={(e) => onChangeUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && looksLikeUrl) {
                e.preventDefault();
                onAddLink("play");
              }
            }}
            placeholder="Paste YouTube, audio URL, or filter saved..."
            className={`w-full rounded-full border bg-white/[0.045] py-2.5 pl-9 pr-20 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition disabled:opacity-40 ${
              trimmed.length === 0 || !looksLikeUrl
                ? "border-white/12 focus:border-rose-400/60"
                : isValidUrl
                ? "border-emerald-500/55"
                : "border-rose-500/55"
            }`}
          />
          <button
            type="button"
            disabled={!canControl}
            onClick={onPaste}
            className="absolute right-1.5 inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#1c1c26] px-2.5 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
          >
            <ClipboardPaste className="h-3 w-3" />
            <span>Paste</span>
          </button>
        </div>

        {looksLikeUrl && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canControl || isLoadingMeta || !isValidUrl}
              onClick={() => onAddLink("play")}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-rose-500 py-2 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-40"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>{isLoadingMeta ? "Loading..." : "Play Now"}</span>
            </button>
            <button
              type="button"
              disabled={!canControl || isLoadingMeta || !isValidUrl}
              onClick={() => onAddLink("queue")}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] py-2 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.1] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add to Queue</span>
            </button>
          </div>
        )}

        {(pasteHint || localError) && (
          <p className="px-1 text-[11px] text-rose-300">
            {pasteHint ?? localError}
          </p>
        )}

        <div className="flex gap-1.5">
          {(
            [
              { id: "all", label: "All" },
              { id: "direct", label: "Direct URL" },
              { id: "local", label: "Local File" },
            ] as const
          ).map((sub) => (
            <button
              key={sub.id}
              type="button"
              onClick={() => onChangeSubTab(sub.id)}
              className={`rounded-full border px-3 py-1 text-[11px] font-medium transition ${
                addSubTab === sub.id
                  ? "border-rose-400/50 bg-rose-500/20 text-rose-200"
                  : "border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {sub.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={scrollRef}
        className={`min-h-0 flex-1 overflow-y-auto px-3.5 py-2 ${
          isDesktopCompact ? "pb-4" : "pb-32"
        }`}
        style={{ overscrollBehaviorY: "contain" }}
      >
        <div ref={contentRef} className="space-y-3">
          {(addSubTab === "all" || addSubTab === "local") && (
            <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
              <button
                type="button"
                disabled={!canControl}
                onClick={onPickLocalFile}
                className="flex w-full items-center gap-3 rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-3 text-left transition hover:border-rose-400/45 hover:bg-white/[0.05] disabled:opacity-40"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-300">
                  <Upload className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">
                    Upload local audio
                  </p>
                  <p className="text-[10px] text-zinc-500">
                    .mp3, .m4a, .flac, .wav, .ogg · raw stereo
                  </p>
                </div>
              </button>
              <AudioQualityControls
                audioBitrate={audioBitrate}
                redEnabled={redEnabled}
                onChangeBitrate={onChangeBitrate}
                onChangeRed={onChangeRed}
              />
            </div>
          )}

          <div className="space-y-2">
            <p className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              From your history &amp; queue
            </p>
            {historyMatches.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center text-[11px] text-zinc-500">
                No matching saved tracks yet. Paste a link above to play.
              </div>
            ) : (
              <div className="space-y-1.5">
                {historyMatches.map((item) => (
                  <TrackRow
                    key={item.id}
                    item={item}
                    isActive={currentTrackKey === getTrackStableKey(item)}
                    canControl={canControl}
                    showLike
                    liked={likedTracks.some(
                      (x) => getTrackStableKey(x) === getTrackStableKey(item)
                    )}
                    onToggleLike={() => onToggleLike(item)}
                    onPlay={() => onPlaySavedTrack(item, true)}
                    onQueue={() => onPlaySavedTrack(item, false)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
