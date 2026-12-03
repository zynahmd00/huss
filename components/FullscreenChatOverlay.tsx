"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { ReplyQuote, UseRoomChatResult } from "@/hooks/useRoomChat";
import { UserAvatar } from "@/lib/avatars";
import { MessageCircle, Reply, Send, X } from "lucide-react";

const LIQUID_GLASS_SURFACE =
  "border border-white/25 bg-gradient-to-br from-zinc-900/75 via-black/70 to-zinc-950/65 shadow-[inset_0_1px_1px_rgba(255,255,255,0.4),inset_0_-1px_1px_rgba(255,255,255,0.12),0_12px_36px_rgba(0,0,0,0.6)] backdrop-blur-2xl backdrop-saturate-150";

interface MiniChatComposerProps {
  isOpen: boolean;
  replyingTo: ReplyQuote | null;
  onCancelReply: () => void;
  onSend: (text: string) => void;
}

/**
 * Isolated uncontrolled composer for fullscreen mini chat so message updates
 * never reset Android IME composition or caret position.
 */
const MiniChatComposer = memo(function MiniChatComposer({
  isOpen,
  replyingTo,
  onCancelReply,
  onSend,
}: MiniChatComposerProps) {
  const [inputKey, setInputKey] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const clearGuardUntilRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    if (
      typeof window !== "undefined" &&
      !window.matchMedia("(pointer: coarse)").matches
    ) {
      requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
    }
  }, [isOpen]);

  useEffect(() => {
    if (replyingTo) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [replyingTo]);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const inputEl = inputRef.current;
      const text = (inputEl?.value ?? "").trim();
      if (!text) return;

      clearGuardUntilRef.current = Date.now() + 180;

      if (inputEl) {
        inputEl.value = "";
        inputEl.blur();
      }

      onSend(text);
      setInputKey((k) => k + 1);

      if (
        typeof window !== "undefined" &&
        window.matchMedia("(pointer: fine)").matches
      ) {
        requestAnimationFrame(() => {
          inputRef.current?.focus({ preventScroll: true });
        });
      }
    },
    [onSend]
  );

  return (
    <div className="shrink-0 border-t border-white/15 p-2.5">
      {replyingTo && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1 text-[11px]">
          <div className="min-w-0 flex-1 border-l-2 border-amber-400 pl-2">
            <span className="font-semibold text-amber-300">
              Replying to {replyingTo.sender}:{" "}
            </span>
            <span className="truncate text-white/75">{replyingTo.text}</span>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="Cancel reply"
            className="shrink-0 rounded-full p-0.5 text-white/70 transition hover:bg-white/15 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <input
          key={inputKey}
          ref={inputRef}
          type="text"
          defaultValue=""
          dir="ltr"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="send"
          maxLength={500}
          onInput={(e) => {
            if (Date.now() < clearGuardUntilRef.current) {
              e.currentTarget.value = "";
            }
          }}
          onCompositionEnd={(e) => {
            if (Date.now() < clearGuardUntilRef.current) {
              e.currentTarget.value = "";
            }
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (
              e.key === "Enter" &&
              (e.nativeEvent.isComposing || e.keyCode === 229)
            ) {
              e.preventDefault();
            }
          }}
          placeholder="Message the room..."
          className="min-w-0 flex-1 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-xs text-white placeholder:text-white/50 outline-none transition focus:border-amber-400/60"
        />
        <button
          type="submit"
          aria-label="Send message"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-500 text-zinc-950 shadow-md transition hover:bg-amber-400 active:scale-95"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
});

interface FullscreenChatOverlayProps {
  isFullscreen: boolean;
  isOpen: boolean;
  showTogglePill?: boolean;
  unreadCount: number;
  username: string;
  avatar?: string;
  chat: UseRoomChatResult;
  onOpen: () => void;
  onClose: () => void;
  onPointerHoverChange?: (hovering: boolean) => void;
}

export default function FullscreenChatOverlay({
  isFullscreen,
  isOpen,
  showTogglePill = true,
  unreadCount,
  username,
  avatar = "preset:cinema-cat",
  chat,
  onOpen,
  onClose,
  onPointerHoverChange,
}: FullscreenChatOverlayProps) {
  const [replyingTo, setReplyingTo] = useState<ReplyQuote | null>(null);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const replyingToRef = useRef<ReplyQuote | null>(replyingTo);
  const lastTouchTimeRef = useRef<number>(0);

  const handleTouchMarker = (e: React.TouchEvent | React.PointerEvent) => {
    if ("pointerType" in e) {
      if (e.pointerType === "touch") lastTouchTimeRef.current = Date.now();
    } else {
      lastTouchTimeRef.current = Date.now();
    }
  };

  const handleMouseEnterUi = () => {
    if (
      Date.now() - lastTouchTimeRef.current < 800 ||
      (typeof window !== "undefined" &&
        window.matchMedia("(pointer: coarse)").matches)
    ) {
      return;
    }
    onPointerHoverChange?.(true);
  };

  useEffect(() => {
    replyingToRef.current = replyingTo;
  }, [replyingTo]);

  useEffect(() => {
    if (!isFullscreen || !isOpen) return;
    const id = requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [isFullscreen, isOpen, chat.messages.length]);

  const handleSend = useCallback(
    (text: string) => {
      chat.sendMessage({
        text,
        ...(replyingToRef.current ? { replyTo: replyingToRef.current } : {}),
      });
      setReplyingTo(null);
    },
    [chat]
  );

  const handleCancelReply = useCallback(() => {
    setReplyingTo(null);
  }, []);

  if (!isFullscreen) return null;

  const stopAll = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  if (!isOpen) {
    const isVisible = showTogglePill || unreadCount > 0;
    return (
      <button
        type="button"
        data-fullscreen-ui="true"
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
        onDoubleClick={stopAll}
        onMouseDown={stopAll}
        onPointerDown={(e) => {
          handleTouchMarker(e);
          stopAll(e);
        }}
        onTouchStart={(e) => {
          handleTouchMarker(e);
          stopAll(e);
        }}
        onKeyDown={stopAll}
        onKeyUp={stopAll}
        onMouseEnter={handleMouseEnterUi}
        onMouseLeave={() => onPointerHoverChange?.(false)}
        aria-label="Open fullscreen chat"
        className={`absolute right-4 top-4 z-50 flex cursor-auto touch-manipulation items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold text-white/95 transition-opacity duration-150 hover:scale-[1.03] active:scale-95 ${
          isVisible
            ? "opacity-100"
            : "pointer-events-none opacity-0"
        } ${LIQUID_GLASS_SURFACE}`}
      >
        <MessageCircle className="h-3.5 w-3.5 text-amber-400" />
        <span>Chat</span>
        {unreadCount > 0 && (
          <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-950">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>
    );
  }

  return (
    <>
      <div
        data-fullscreen-ui="true"
        onClick={stopAll}
        onDoubleClick={stopAll}
        onMouseDown={stopAll}
        onPointerDown={(e) => {
          handleTouchMarker(e);
          stopAll(e);
        }}
        onTouchStart={(e) => {
          handleTouchMarker(e);
          stopAll(e);
        }}
        onKeyDown={stopAll}
        onKeyUp={stopAll}
        onMouseEnter={handleMouseEnterUi}
        onMouseLeave={() => onPointerHoverChange?.(false)}
        className={`absolute bottom-3 right-3 top-3 z-50 flex w-[285px] max-w-[calc(100%-24px)] cursor-auto flex-col overflow-hidden rounded-3xl sm:w-[325px] ${LIQUID_GLASS_SURFACE}`}
      >
        {/* Compact Glass Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/15 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                chat.status === "connected"
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                  : chat.status === "connecting"
                  ? "animate-pulse bg-amber-400"
                  : "bg-zinc-500"
              }`}
            />
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-white/85">
              ROOM CHAT
            </span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Close mini chat"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white/85 transition hover:bg-white/20 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Scrollable Messages Area */}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overflow-x-hidden px-3 py-2.5">
          {chat.messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-xs text-white/55">
              <p>No messages yet.</p>
              <p className="mt-0.5 text-[11px] text-white/40">
                Say hello to the watch party.
              </p>
            </div>
          ) : (
            chat.messages.map((msg) => {
              const isSelf = msg.senderId === chat.clientId;
              const senderDisplay = isSelf ? username : msg.sender;
              const senderAvatar = isSelf
                ? avatar ?? msg.senderAvatar
                : msg.senderAvatar;

              return (
                <div
                  key={msg.id}
                  className="group flex items-start gap-2"
                >
                  <UserAvatar
                    name={senderDisplay}
                    avatar={senderAvatar}
                    size="sm"
                    className="mt-0.5 shrink-0 ring-1 ring-white/20"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-0.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] font-semibold text-white/90">
                        {isSelf ? `${username} (You)` : msg.sender}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setReplyingTo({
                            id: msg.id,
                            sender: isSelf ? username : msg.sender,
                            text:
                              msg.text || (msg.imageUrl ? "📷 Image" : ""),
                          })
                        }
                        title="Reply"
                        aria-label="Reply to message"
                        className="shrink-0 rounded-full p-1 text-white/55 opacity-80 transition hover:bg-white/15 hover:text-white sm:opacity-0 sm:group-hover:opacity-100"
                      >
                        <Reply className="h-3 w-3" />
                      </button>
                    </div>

                    <div
                      dir="ltr"
                      className={`inline-block max-w-full break-words rounded-2xl px-2.5 py-1.5 text-xs leading-snug [unicode-bidi:plaintext] ${
                        isSelf
                          ? "border border-amber-400/40 bg-amber-500/20 text-white"
                          : "border border-white/15 bg-white/10 text-white/95"
                      }`}
                    >
                      {msg.replyTo && (
                        <div className="mb-1 rounded-lg border-l-2 border-amber-400 bg-black/30 px-2 py-1 text-[11px]">
                          <p className="font-semibold text-amber-300">
                            {msg.replyTo.sender}
                          </p>
                          <p className="line-clamp-1 text-white/75">
                            {msg.replyTo.text}
                          </p>
                        </div>
                      )}
                      {msg.imageUrl && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={msg.imageUrl}
                          alt="Shared chat image"
                          onClick={() => setLightboxImage(msg.imageUrl!)}
                          className={`max-h-[140px] max-w-[180px] cursor-pointer rounded-xl border border-white/15 object-cover transition hover:opacity-90 ${
                            msg.text ? "mb-1" : ""
                          }`}
                        />
                      )}
                      {msg.text && <span>{msg.text}</span>}
                    </div>
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {/* Android-Safe Glass Reply Bar */}
        <MiniChatComposer
          isOpen={isOpen}
          replyingTo={replyingTo}
          onCancelReply={handleCancelReply}
          onSend={handleSend}
        />
      </div>

      {/* Fullscreen Image Lightbox */}
      {lightboxImage && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            setLightboxImage(null);
          }}
          onDoubleClick={stopAll}
          onMouseDown={stopAll}
          onPointerDown={stopAll}
          onTouchStart={stopAll}
          onKeyDown={stopAll}
          onKeyUp={stopAll}
          className="absolute inset-0 z-[60] flex cursor-auto items-center justify-center bg-black/85 p-4 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxImage(null);
            }}
            aria-label="Close image preview"
            className="absolute right-4 top-4 rounded-full border border-white/20 bg-zinc-900/80 p-2 text-white transition hover:bg-zinc-800"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxImage}
            alt="Full size chat image"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88%] max-w-[90%] rounded-2xl border border-white/15 object-contain shadow-2xl"
          />
        </div>
      )}
    </>
  );
}
