"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  normalizeSeenBy,
  type IncomingChatToast,
  type ReplyQuote,
  type UseRoomChatResult,
} from "@/hooks/useRoomChat";
import { useElasticOverscroll } from "@/hooks/useElasticOverscroll";
import { UserAvatar } from "@/lib/avatars";
import {
  AlertCircle,
  CheckCheck,
  ImagePlus,
  MessageSquare,
  Reply,
  Send,
  Smile,
  SmilePlus,
  X,
} from "lucide-react";

export type { IncomingChatToast };

interface RoomChatProps {
  username: string;
  avatar?: string;
  chat: UseRoomChatResult;
}

const QUICK_REACTIONS = ["❤️", "😂", "😮", "🔥", "👏", "😢"] as const;
const GROUP_WINDOW_MS = 2 * 60 * 1000;
const MAX_IMAGE_DATA_URL_BYTES = 120 * 1024;

const EMOJI_CATEGORIES = [
  {
    label: "Smileys",
    icon: "😀",
    emojis: [
      "😀", "😂", "🥹", "😍", "🤩", "😎", "🥳", "🤯",
      "😭", "😤", "😱", "🤔", "🤫", "🫡", "😴", "🫠",
    ],
  },
  {
    label: "Reactions",
    icon: "🔥",
    emojis: [
      "👍", "👎", "👏", "🙌", "🔥", "💯", "⚡", "✨",
      "👀", "💀", "🤡", "🫶", "🤝", "🙏", "💪", "🎉",
    ],
  },
  {
    label: "Cinema",
    icon: "🍿",
    emojis: [
      "🍿", "🎬", "🎥", "📽️", "🎞️", "📺", "🎧", "🎵",
      "🎭", "👻", "👽", "🤖", "🦸", "🧙", "🚀", "🏆",
    ],
  },
  {
    label: "Hearts",
    icon: "❤️",
    emojis: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍",
      "💖", "💘", "💝", "💓", "💞", "💕", "💔", "❤️‍🔥",
    ],
  },
] as const;

async function compressChatImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 720;
        const scale = Math.min(1, maxDim / img.width, maxDim / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error("Canvas unavailable"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        const qualities = [0.78, 0.62, 0.48];
        let best = "";
        for (const q of qualities) {
          const webp = canvas.toDataURL("image/webp", q);
          const candidate = webp.startsWith("data:image/webp")
            ? webp
            : canvas.toDataURL("image/jpeg", q);
          best = candidate;
          if (candidate.length <= MAX_IMAGE_DATA_URL_BYTES) {
            break;
          }
        }

        URL.revokeObjectURL(url);
        resolve(best);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image"));
    };
    img.src = url;
  });
}

interface ChatComposerProps {
  replyingTo: ReplyQuote | null;
  onCancelReply: () => void;
  onSend: (payload: { text: string; imageUrl?: string }) => void;
  onTypingChange: (value: string) => void;
  onStopTyping: () => void;
}

function formatTypingLabel(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more typing`;
}

/**
 * Isolated composer component so message list / video timer re-renders never
 * reset the Android IME composition buffer or caret position.
 */
const ChatComposer = memo(function ChatComposer({
  replyingTo,
  onCancelReply,
  onSend,
  onTypingChange,
  onStopTyping,
}: ChatComposerProps) {
  const [inputKey, setInputKey] = useState(0);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [emojiCategory, setEmojiCategory] = useState(0);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pickerAreaRef = useRef<HTMLDivElement | null>(null);
  const clearGuardUntilRef = useRef(0);

  useEffect(() => {
    if (replyingTo) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [replyingTo]);

  useEffect(() => {
    return () => {
      onStopTyping();
    };
  }, [onStopTyping]);

  useEffect(() => {
    if (!showEmojiPicker) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        pickerAreaRef.current &&
        target &&
        !pickerAreaRef.current.contains(target)
      ) {
        setShowEmojiPicker(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [showEmojiPicker]);

  const handleImageFile = async (file: File) => {
    setImageError(null);
    try {
      const compressed = await compressChatImage(file);
      setPendingImage(compressed);
    } catch {
      setImageError("Could not process image.");
    }
  };

  const handleSend = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const inputEl = inputRef.current;
      const rawText = inputEl?.value ?? "";
      const text = rawText.trim();

      if (!text && !pendingImage) return;

      clearGuardUntilRef.current = Date.now() + 180;

      if (inputEl) {
        inputEl.value = "";
        inputEl.blur();
      }

      onSend({
        text,
        ...(pendingImage ? { imageUrl: pendingImage } : {}),
      });

      setPendingImage(null);
      setImageError(null);
      setShowEmojiPicker(false);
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
    [pendingImage, onSend]
  );

  const handleInsertEmoji = (emoji: string) => {
    const inputEl = inputRef.current;
    if (!inputEl) return;

    const start = inputEl.selectionStart ?? inputEl.value.length;
    const end = inputEl.selectionEnd ?? start;
    if (typeof inputEl.setRangeText === "function") {
      inputEl.setRangeText(emoji, start, end, "end");
    } else {
      const val = inputEl.value;
      inputEl.value = `${val.slice(0, start)}${emoji}${val.slice(end)}`;
      const nextPos = start + emoji.length;
      inputEl.setSelectionRange(nextPos, nextPos);
    }
    inputEl.focus({ preventScroll: true });
    onTypingChange(inputEl.value);
  };

  return (
    <div ref={pickerAreaRef} className="relative shrink-0">
      {/* Emoji Picker Popover */}
      {showEmojiPicker && (
        <div className="absolute bottom-full left-2 right-2 z-30 mb-2 overflow-hidden rounded-xl border border-white/10 bg-[#1A1B21] shadow-2xl">
          <div className="flex border-b border-white/[0.08] bg-[#121317] p-1">
            {EMOJI_CATEGORIES.map((cat, idx) => (
              <button
                key={cat.label}
                type="button"
                onClick={() => setEmojiCategory(idx)}
                title={cat.label}
                className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-xs transition ${
                  emojiCategory === idx
                    ? "bg-white text-[#09090B]"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <span>{cat.icon}</span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-8 gap-1 p-2">
            {EMOJI_CATEGORIES[emojiCategory].emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleInsertEmoji(emoji)}
                className="flex h-8 w-full items-center justify-center rounded-lg text-base transition hover:bg-white/10 active:scale-95"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Reply Preview Strip */}
      {replyingTo && (
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#1A1B21] px-3 py-1.5 text-xs">
          <div className="min-w-0 flex-1 border-l-2 border-amber-500 pl-2">
            <span className="font-semibold text-amber-400">
              Replying to {replyingTo.sender}:{" "}
            </span>
            <span className="truncate text-zinc-400">{replyingTo.text}</span>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="Cancel reply"
            className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Pending Image Thumbnail Bar */}
      {pendingImage && (
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#1A1B21] px-3 py-1.5">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={pendingImage}
              alt="Pending attachment"
              className="h-11 w-11 rounded-lg border border-white/10 object-cover"
            />
            <span className="text-[11px] text-zinc-300">Ready to send</span>
          </div>
          <button
            type="button"
            onClick={() => setPendingImage(null)}
            aria-label="Remove image"
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {imageError && (
        <div className="border-t border-red-500/20 bg-red-950/50 px-3 py-1 text-[11px] text-red-300">
          {imageError}
        </div>
      )}

      {/* Uncontrolled Dark Pill Composer + Full-Brightness Amber Send */}
      <div className="border-t border-white/[0.08] p-2 sm:p-2.5">
        <form onSubmit={handleSend} className="flex items-center gap-2">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void handleImageFile(file);
            }}
            className="hidden"
          />

          <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#1A1B21] px-1.5 py-1">
            <button
              type="button"
              onClick={() => setShowEmojiPicker((prev) => !prev)}
              title="Insert emoji"
              aria-label="Insert emoji"
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
                showEmojiPicker
                  ? "bg-amber-500/20 text-amber-400"
                  : "text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
              }`}
            >
              <Smile className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              title="Share image"
              aria-label="Share image"
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
                pendingImage
                  ? "bg-amber-500/20 text-amber-400"
                  : "text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
              }`}
            >
              <ImagePlus className="h-4 w-4" />
            </button>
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
                  return;
                }
                onTypingChange(e.currentTarget.value);
              }}
              onCompositionEnd={(e) => {
                if (Date.now() < clearGuardUntilRef.current) {
                  e.currentTarget.value = "";
                  return;
                }
                onTypingChange(e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.nativeEvent.isComposing || e.keyCode === 229)
                ) {
                  e.preventDefault();
                }
              }}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                for (const item of Array.from(items)) {
                  if (item.type.startsWith("image/")) {
                    const file = item.getAsFile();
                    if (file) {
                      e.preventDefault();
                      void handleImageFile(file);
                      break;
                    }
                  }
                }
              }}
              placeholder="Send a message..."
              className="min-w-0 flex-1 bg-transparent px-1 py-1 text-xs text-zinc-100 placeholder-zinc-500 outline-none"
            />
          </div>
          <button
            type="submit"
            aria-label="Send message"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-zinc-950 transition hover:bg-amber-400 active:scale-95"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
});

const RoomChat = memo(function RoomChat({
  username,
  avatar = "preset:cinema-cat",
  chat,
}: RoomChatProps) {
  const {
    clientId,
    messages,
    seenBy,
    typingUsers,
    status,
    chatError,
    sendMessage,
    toggleReaction,
    notifyTyping,
    stopTyping,
  } = chat;

  const typingNames = Object.values(typingUsers);
  const typingLabel = formatTypingLabel(typingNames);

  const [replyingTo, setReplyingTo] = useState<ReplyQuote | null>(null);
  const [activeReactionPicker, setActiveReactionPicker] = useState<{
    msgId: string;
    top: number;
    left: number;
  } | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const { scrollRef: chatListRef, contentRef: chatContentRef } =
    useElasticOverscroll<HTMLDivElement, HTMLDivElement>();
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const replyingToRef = useRef<ReplyQuote | null>(replyingTo);

  useEffect(() => {
    replyingToRef.current = replyingTo;
  }, [replyingTo]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  useEffect(() => {
    if (!activeReactionPicker) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && !target.closest("[data-reaction-popover]")) {
        setActiveReactionPicker(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveReactionPicker(null);
      }
    };

    const handleScroll = () => {
      setActiveReactionPicker(null);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, { capture: true });
    };
  }, [activeReactionPicker]);

  const handleComposerSend = useCallback(
    ({ text, imageUrl }: { text: string; imageUrl?: string }) => {
      sendMessage({
        text,
        ...(imageUrl ? { imageUrl } : {}),
        ...(replyingToRef.current ? { replyTo: replyingToRef.current } : {}),
      });
      setReplyingTo(null);
    },
    [sendMessage]
  );

  const handleCancelReply = useCallback(() => {
    setReplyingTo(null);
  }, []);

  const handleToggleReaction = (messageId: string, emoji: string) => {
    toggleReaction(messageId, emoji);
    setActiveReactionPicker(null);
  };

  const handleScrollToMessage = (messageId: string) => {
    const el = messageRefs.current[messageId];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMsgId(messageId);
    setTimeout(() => {
      setHighlightedMsgId((prev) => (prev === messageId ? null : prev));
    }, 1500);
  };

  const formatTime = (ts: number) =>
    new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

  // Compute message index lookup & latest own message ID for Seen receipts
  const messageIndexById = new Map<string, number>();
  let latestOwnMessageId: string | null = null;
  for (let i = 0; i < messages.length; i++) {
    messageIndexById.set(messages[i].id, i);
    if (messages[i].senderId === clientId) {
      latestOwnMessageId = messages[i].id;
    }
  }

  const otherReaders = normalizeSeenBy(seenBy, clientId).filter((r) =>
    messageIndexById.has(r.lastSeenMessageId)
  );

  const ownLatestIndex = latestOwnMessageId
    ? messageIndexById.get(latestOwnMessageId) ?? -1
    : -1;
  const readersOfOwnLatest =
    ownLatestIndex >= 0
      ? normalizeSeenBy(
          otherReaders.filter(
            (r) =>
              (messageIndexById.get(r.lastSeenMessageId) ?? -1) >=
              ownLatestIndex
          ),
          clientId
        )
      : [];

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-transparent lg:rounded-2xl lg:border lg:border-white/[0.08] lg:bg-[#121317]">
      {/* Chat Header (hidden on mobile where the sheet tabs sit right above) */}
      <div className="hidden shrink-0 items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5 lg:flex">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <MessageSquare className="h-3.5 w-3.5 text-amber-500" />
          Room Chat
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`h-2 w-2 rounded-full ${
              status === "connected"
                ? "bg-emerald-500"
                : status === "connecting"
                ? "bg-amber-400 animate-pulse"
                : status === "error"
                ? "bg-red-400"
                : "bg-zinc-600"
            }`}
          />
          <span
            className={`text-[11px] font-medium ${
              status === "connected"
                ? "text-emerald-400"
                : status === "connecting"
                ? "text-amber-400"
                : status === "error"
                ? "text-red-400"
                : "text-zinc-500"
            }`}
          >
            {status === "connected"
              ? "Live"
              : status === "connecting"
              ? "Connecting"
              : status === "error"
              ? "Error"
              : "Offline"}
          </span>
        </div>
      </div>

      {chatError && (
        <div className="flex shrink-0 items-start gap-2 border-b border-red-500/20 bg-red-950/60 px-3 py-2 text-[11px] leading-snug text-red-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
          <span>{chatError}</span>
        </div>
      )}

      {/* Messages List */}
      <div
        ref={chatListRef}
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-2.5"
      >
        <div
          ref={chatContentRef}
          className={
            messages.length === 0
              ? "flex h-full flex-col items-center justify-center"
              : "huss-empty-enter space-y-1.5 sm:space-y-2"
          }
        >
        {messages.length === 0 ? (
          <div className="huss-empty-enter flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
            <p>No messages yet.</p>
            <p className="mt-0.5 text-[11px] text-zinc-600">
              Say hello to the watch party.
            </p>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const isGrouped = Boolean(
              prevMsg &&
                !msg.replyTo &&
                prevMsg.senderId === msg.senderId &&
                msg.timestamp - prevMsg.timestamp < GROUP_WINDOW_MS
            );

            const isSelf = msg.senderId === clientId;
            const senderDisplay = isSelf ? username : msg.sender;
            const senderAvatar = isSelf
              ? avatar ?? msg.senderAvatar
              : msg.senderAvatar;
            const reactionEntries = Object.entries(msg.reactions ?? {});
            const isHighlighted = highlightedMsgId === msg.id;

            const readersHere = normalizeSeenBy(
              otherReaders.filter((r) => r.lastSeenMessageId === msg.id),
              msg.senderId
            );
            const showOwnSeenText =
              isSelf &&
              msg.id === latestOwnMessageId &&
              readersOfOwnLatest.length > 0;

            return (
              <div
                key={msg.id}
                ref={(el) => {
                  messageRefs.current[msg.id] = el;
                }}
                className={`group relative flex items-start gap-2 rounded-xl px-1 transition-colors duration-300 ${
                  isGrouped ? "pt-0" : "pt-1"
                } ${isHighlighted ? "bg-amber-500/10" : ""}`}
              >
                {isGrouped ? (
                  <div className="w-7 shrink-0" />
                ) : (
                  <UserAvatar
                    name={senderDisplay}
                    avatar={senderAvatar}
                    size="sm"
                    className="mt-0.5"
                  />
                )}

                <div className="min-w-0 flex-1">
                  {!isGrouped && (
                    <div className="mb-0.5 flex items-baseline gap-2">
                      <span className="text-xs font-semibold text-zinc-200">
                        {isSelf ? `${username} (You)` : msg.sender}
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {formatTime(msg.timestamp)}
                      </span>
                    </div>
                  )}

                  {/* Bubble + Action Buttons Row */}
                  <div className="flex max-w-full items-center gap-1.5">
                    <div
                      dir="ltr"
                      className={`inline-block min-w-0 max-w-full break-words rounded-2xl px-3 py-1.5 text-sm leading-snug [unicode-bidi:plaintext] ${
                        isSelf
                          ? "border border-amber-500/40 bg-amber-500/15 text-zinc-50 shadow-[inset_0_1px_0_rgba(251,191,36,0.12)]"
                          : "border border-white/[0.08] bg-[#1B1C22] text-zinc-100"
                      }`}
                    >
                      {msg.replyTo && (
                        <button
                          type="button"
                          onClick={() => handleScrollToMessage(msg.replyTo!.id)}
                          className="mb-1.5 flex w-full cursor-pointer flex-col rounded-lg border-l-2 border-amber-400 bg-black/35 px-2.5 py-1.5 text-left transition-colors hover:bg-black/45"
                        >
                          <span className="text-xs font-semibold leading-tight text-amber-400">
                            {msg.replyTo.sender}
                          </span>
                          <span className="mt-0.5 line-clamp-2 text-xs text-zinc-300/90">
                            {msg.replyTo.text}
                          </span>
                        </button>
                      )}
                      {msg.imageUrl && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={msg.imageUrl}
                          alt="Shared chat image"
                          onClick={() => setLightboxImage(msg.imageUrl!)}
                          className={`max-h-[240px] max-w-[220px] cursor-pointer rounded-xl border border-white/10 object-cover transition hover:opacity-90 sm:max-w-[260px] ${
                            msg.text ? "mb-1.5" : ""
                          }`}
                        />
                      )}
                      {msg.text && <span>{msg.text}</span>}
                    </div>

                    {/* Reply & React Action Buttons */}
                    <div
                      data-reaction-popover
                      className="relative flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setReplyingTo({
                            id: msg.id,
                            sender: isSelf ? username : msg.sender,
                            text: msg.text || (msg.imageUrl ? "📷 Image" : ""),
                          });
                        }}
                        title="Reply"
                        aria-label="Reply to message"
                        className="rounded-lg p-1 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-zinc-100"
                      >
                        <Reply className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          if (activeReactionPicker?.msgId === msg.id) {
                            setActiveReactionPicker(null);
                            return;
                          }
                          const pickerWidth = 188;
                          const pickerHeight = 40;
                          const rect = e.currentTarget.getBoundingClientRect();
                          const listTop =
                            chatListRef.current?.getBoundingClientRect().top ??
                            0;
                          const roomAbove = rect.top - listTop;
                          const top =
                            roomAbove < 52
                              ? rect.bottom + 6
                              : rect.top - pickerHeight - 6;
                          const rawLeft =
                            rect.left + rect.width / 2 - pickerWidth / 2;
                          const maxLeft = Math.max(
                            12,
                            window.innerWidth - pickerWidth - 12
                          );
                          const left = Math.min(maxLeft, Math.max(12, rawLeft));
                          setActiveReactionPicker({
                            msgId: msg.id,
                            top,
                            left,
                          });
                        }}
                        title="Add reaction"
                        aria-label="Add reaction"
                        className="rounded-lg p-1 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-zinc-100"
                      >
                        <SmilePlus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Reaction Pills */}
                  {reactionEntries.length > 0 && (
                    <div className="mt-1 flex max-w-full flex-wrap gap-1">
                      {reactionEntries.map(([emoji, users]) => {
                        const hasReacted = users.includes(username);
                        return (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => handleToggleReaction(msg.id, emoji)}
                            title={users.join(", ")}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                              hasReacted
                                ? "border-amber-500/40 bg-amber-500/15 text-amber-100"
                                : "border-white/[0.08] bg-[#1B1C22] text-zinc-300 hover:bg-[#23252F]"
                            }`}
                          >
                            <span>{emoji}</span>
                            <span className="font-mono text-[10px]">
                              {users.length}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Messenger-style Seen Read Receipts */}
                  {(readersHere.length > 0 || showOwnSeenText) && (
                    <div className="mt-1 flex items-center gap-1.5">
                      {readersHere.length > 0 && (
                        <div
                          title={`Seen by ${readersHere
                            .map((r) => r.name)
                            .join(", ")}`}
                          className="flex items-center -space-x-1"
                        >
                          {readersHere.slice(0, 5).map((r) => (
                            <UserAvatar
                              key={r.id}
                              name={r.name}
                              avatar={r.avatar}
                              size="sm"
                              className="!h-4 !w-4 !text-[7px] ring-1 ring-[#121317]"
                            />
                          ))}
                        </div>
                      )}
                      {showOwnSeenText && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400">
                          <CheckCheck className="h-3 w-3 text-amber-400" />
                          <span>
                            Seen by{" "}
                            {readersOfOwnLatest.map((r) => r.name).join(", ")}
                          </span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
        </div>
      </div>

      {/* Isolated Uncontrolled Chat Composer */}
      <div
        aria-live="polite"
        className={`flex min-h-[20px] shrink-0 items-center gap-1.5 overflow-hidden px-3 transition-opacity duration-200 ${
          typingLabel ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        {typingLabel && (
          <>
            <span
              className="inline-flex shrink-0 items-center gap-0.5"
              aria-hidden="true"
            >
              <span className="h-1 w-1 animate-bounce rounded-full bg-[var(--huss-accent-light)] [animation-delay:0ms] motion-reduce:animate-none" />
              <span className="h-1 w-1 animate-bounce rounded-full bg-[var(--huss-accent-light)] [animation-delay:150ms] motion-reduce:animate-none" />
              <span className="h-1 w-1 animate-bounce rounded-full bg-[var(--huss-accent-light)] [animation-delay:300ms] motion-reduce:animate-none" />
            </span>
            <span className="truncate text-[11px] text-zinc-400">
              {typingLabel}
            </span>
          </>
        )}
      </div>

      <ChatComposer
        replyingTo={replyingTo}
        onCancelReply={handleCancelReply}
        onSend={handleComposerSend}
        onTypingChange={notifyTyping}
        onStopTyping={stopTyping}
      />

      {/* Viewport-Clamped Quick Reaction Portal */}
      {activeReactionPicker &&
        typeof document !== "undefined" &&
        (() => {
          const targetMsg = messages.find(
            (m) => m.id === activeReactionPicker.msgId
          );
          if (!targetMsg) return null;
          return createPortal(
            <div
              data-reaction-popover
              style={{
                top: activeReactionPicker.top,
                left: activeReactionPicker.left,
              }}
              className="fixed z-[70] flex items-center gap-1 rounded-full border border-white/15 bg-zinc-900/95 px-2 py-1.5 shadow-xl backdrop-blur-md"
            >
              {QUICK_REACTIONS.map((emoji) => {
                const isActive = Boolean(
                  targetMsg.reactions?.[emoji]?.includes(username)
                );
                return (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleToggleReaction(targetMsg.id, emoji)}
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-sm transition hover:scale-125 ${
                      isActive
                        ? "bg-amber-500/25 ring-1 ring-amber-500/60"
                        : "hover:bg-white/10"
                    }`}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>,
            document.body
          );
        })()}

      {/* Dark Glass Image Lightbox Modal */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 rounded-full border border-white/15 bg-zinc-900/80 p-2 text-zinc-200 transition hover:bg-zinc-800"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxImage}
            alt="Full size chat image"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[92vw] rounded-2xl border border-white/15 object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
});

export default RoomChat;
