"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  getSupabaseClient,
  isPublishableKey,
  isSupabaseConfigured,
} from "@/lib/supabase";
import { UserAvatar } from "@/lib/avatars";
import {
  AlertCircle,
  MessageSquare,
  Reply,
  Send,
  Smile,
  SmilePlus,
  X,
} from "lucide-react";

interface ReplyQuote {
  id: string;
  sender: string;
  text: string;
}

interface ChatMessage {
  id: string;
  sender: string;
  senderId: string;
  senderAvatar?: string;
  text: string;
  timestamp: number;
  replyTo?: ReplyQuote;
  reactions?: Record<string, string[]>;
}

interface ReactionPayload {
  messageId: string;
  emoji: string;
  user: string;
  senderId: string;
  action: "toggle" | "add" | "set" | "remove";
}

interface RoomChatProps {
  roomId: string;
  username: string;
  avatar?: string;
  onOnlineCountChange?: (count: number) => void;
}

const QUICK_REACTIONS = ["❤️", "😂", "😮", "🔥", "👏", "😢"] as const;
const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_MESSAGES = 200;

interface StoredChatPayload {
  updatedAt: number;
  messages: ChatMessage[];
}

function mergeChatMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[]
): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const msg of existing) {
    if (msg?.id) map.set(msg.id, msg);
  }
  for (const msg of incoming) {
    if (!msg?.id) continue;
    const prev = map.get(msg.id);
    if (!prev) {
      map.set(msg.id, msg);
    } else {
      map.set(msg.id, {
        ...prev,
        ...msg,
        reactions:
          msg.reactions && Object.keys(msg.reactions).length > 0
            ? msg.reactions
            : prev.reactions,
      });
    }
  }
  return Array.from(map.values())
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-MAX_STORED_MESSAGES);
}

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

function applySingleUserReaction(
  reactions: Record<string, string[]> | undefined,
  user: string,
  emoji: string,
  action: "toggle" | "add" | "set" | "remove" = "toggle"
): Record<string, string[]> {
  const hadEmoji = Boolean(reactions?.[emoji]?.includes(user));
  const next: Record<string, string[]> = {};

  for (const [key, users] of Object.entries(reactions ?? {})) {
    const filtered = users.filter((u) => u !== user);
    if (filtered.length > 0) {
      next[key] = filtered;
    }
  }

  const shouldAdd =
    action === "add" ||
    action === "set" ||
    (action === "toggle" && !hadEmoji);

  if (shouldAdd) {
    next[emoji] = [...(next[emoji] ?? []), user];
  }

  return next;
}

export default function RoomChat({
  roomId,
  username,
  avatar,
  onOnlineCountChange,
}: RoomChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<
    "connected" | "connecting" | "error" | "unconfigured"
  >(() => (isSupabaseConfigured() ? "connecting" : "unconfigured"));
  const [chatError, setChatError] = useState<string | null>(null);

  const [replyingTo, setReplyingTo] = useState<ReplyQuote | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [emojiCategory, setEmojiCategory] = useState(0);
  const [activeReactionMsgId, setActiveReactionMsgId] = useState<string | null>(
    null
  );
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pickerAreaRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const messagesRef = useRef<ChatMessage[]>(messages);
  const hasHydratedRef = useRef(false);

  const [clientId] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${username}-${Date.now()}`
  );

  useEffect(() => {
    messagesRef.current = messages;
    if (!hasHydratedRef.current) return;
    try {
      const payload: StoredChatPayload = {
        updatedAt: Date.now(),
        messages: messages.slice(-MAX_STORED_MESSAGES),
      };
      localStorage.setItem(`huss_chat_${roomId}`, JSON.stringify(payload));
    } catch {
      // Ignore storage quota/access errors
    }
  }, [messages, roomId]);

  // Load persisted per-room chat on mount (auto-expiring entries older than 24h)
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const raw = localStorage.getItem(`huss_chat_${roomId}`);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<StoredChatPayload>;
          if (
            typeof parsed.updatedAt === "number" &&
            Date.now() - parsed.updatedAt <= CHAT_TTL_MS &&
            Array.isArray(parsed.messages)
          ) {
            setMessages((prev) => mergeChatMessages(parsed.messages!, prev));
          } else {
            localStorage.removeItem(`huss_chat_${roomId}`);
          }
        }
      } catch {
        // Ignore corrupt/inaccessible storage
      } finally {
        hasHydratedRef.current = true;
      }
    });
  }, [roomId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        showEmojiPicker &&
        pickerAreaRef.current &&
        target &&
        !pickerAreaRef.current.contains(target)
      ) {
        setShowEmojiPicker(false);
      }
      if (
        activeReactionMsgId &&
        target &&
        !target.closest("[data-reaction-popover]")
      ) {
        setActiveReactionMsgId(null);
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
    };
  }, [showEmojiPicker, activeReactionMsgId]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      onOnlineCountChange?.(1);
      return;
    }

    const channel = supabase.channel(`chat-${roomId}`, {
      config: {
        broadcast: { self: false },
        presence: { key: clientId },
      },
    });

    const updatePresenceCount = () => {
      const state = channel.presenceState();
      const count = Object.keys(state).length;
      onOnlineCountChange?.(Math.max(1, count));
    };

    channel
      .on("broadcast", { event: "chat-message" }, ({ payload }) => {
        const msg = payload as ChatMessage;
        if (!msg?.id) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, msg];
        });
      })
      .on("broadcast", { event: "chat-reaction" }, ({ payload }) => {
        const data = payload as ReactionPayload;
        if (!data?.messageId || !data.emoji || !data.user) return;
        if (data.senderId === clientId) return;

        setMessages((prev) =>
          prev.map((m) =>
            m.id === data.messageId
              ? {
                  ...m,
                  reactions: applySingleUserReaction(
                    m.reactions,
                    data.user,
                    data.emoji,
                    data.action ?? "toggle"
                  ),
                }
              : m
          )
        );
      })
      .on("broadcast", { event: "chat-history-request" }, ({ payload }) => {
        const req = payload as { senderId?: string };
        if (!req?.senderId || req.senderId === clientId) return;
        if (messagesRef.current.length === 0) return;

        void channel.send({
          type: "broadcast",
          event: "chat-history-sync",
          payload: {
            senderId: clientId,
            messages: messagesRef.current.slice(-50),
          },
        });
      })
      .on("broadcast", { event: "chat-history-sync" }, ({ payload }) => {
        const data = payload as {
          senderId?: string;
          messages?: ChatMessage[];
        };
        if (!data?.senderId || data.senderId === clientId) return;
        if (!Array.isArray(data.messages) || data.messages.length === 0) return;

        setMessages((prev) => mergeChatMessages(prev, data.messages!));
      })
      .on("presence", { event: "sync" }, updatePresenceCount)
      .on("presence", { event: "join" }, updatePresenceCount)
      .on("presence", { event: "leave" }, updatePresenceCount)
      .subscribe(async (subStatus, err) => {
        if (subStatus === "SUBSCRIBED") {
          setStatus("connected");
          setChatError(null);
          await channel.track({
            username,
            onlineAt: new Date().toISOString(),
          });
          updatePresenceCount();
          void channel.send({
            type: "broadcast",
            event: "chat-history-request",
            payload: { senderId: clientId },
          });
        } else if (
          subStatus === "CHANNEL_ERROR" ||
          subStatus === "TIMED_OUT"
        ) {
          setStatus("error");
          const hint = isPublishableKey()
            ? "Realtime rejected sb_publishable_ key. Use the Legacy anon JWT key from Supabase Settings → API."
            : err?.message || "Realtime chat connection failed.";
          setChatError(hint);
        }
      });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [roomId, username, clientId, onOnlineCountChange]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;

    const msg: ChatMessage = {
      id:
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`,
      sender: username,
      senderId: clientId,
      senderAvatar: avatar,
      text,
      timestamp: Date.now(),
      ...(replyingTo ? { replyTo: replyingTo } : {}),
    };

    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });

    if (channelRef.current && status === "connected") {
      void channelRef.current.send({
        type: "broadcast",
        event: "chat-message",
        payload: msg,
      });
    }

    setDraft("");
    setReplyingTo(null);
    setShowEmojiPicker(false);
  };

  const handleToggleReaction = (messageId: string, emoji: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              reactions: applySingleUserReaction(
                m.reactions,
                username,
                emoji,
                "toggle"
              ),
            }
          : m
      )
    );

    if (channelRef.current && status === "connected") {
      const payload: ReactionPayload = {
        messageId,
        emoji,
        user: username,
        senderId: clientId,
        action: "toggle",
      };
      void channelRef.current.send({
        type: "broadcast",
        event: "chat-reaction",
        payload,
      });
    }

    setActiveReactionMsgId(null);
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

  const handleInsertEmoji = (emoji: string) => {
    setDraft((prev) => `${prev}${emoji}`);
    inputRef.current?.focus();
  };

  const formatTime = (ts: number) =>
    new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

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
      <div className="flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-3 py-3">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
            <p>No messages yet.</p>
            <p className="mt-0.5 text-[11px] text-zinc-600">
              Say hello to the watch party.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isSelf = msg.senderId === clientId;
            const senderDisplay = isSelf ? username : msg.sender;
            const senderAvatar = isSelf ? (avatar ?? msg.senderAvatar) : msg.senderAvatar;
            const reactionEntries = Object.entries(msg.reactions ?? {});
            const isHighlighted = highlightedMsgId === msg.id;

            return (
              <div
                key={msg.id}
                ref={(el) => {
                  messageRefs.current[msg.id] = el;
                }}
                className={`group relative flex items-start gap-2.5 rounded-xl px-1 py-0.5 transition-colors duration-300 ${
                  isHighlighted ? "bg-amber-500/10" : ""
                }`}
              >
                {/* Left Avatar */}
                <UserAvatar
                  name={senderDisplay}
                  avatar={senderAvatar}
                  size="sm"
                  className="mt-0.5"
                />

                {/* Right Content Column */}
                <div className="min-w-0 flex-1">
                  {/* Sender Name + Timestamp */}
                  <div className="mb-1 flex items-baseline gap-2">
                    <span className="text-xs font-semibold text-zinc-200">
                      {isSelf ? `${username} (You)` : msg.sender}
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      {formatTime(msg.timestamp)}
                    </span>
                  </div>

                  {/* Bubble + Action Buttons Row */}
                  <div className="flex max-w-full items-center gap-1.5">
                    <div
                      className={`inline-block min-w-0 max-w-full break-words rounded-2xl px-3.5 py-2 text-sm leading-snug ${
                        isSelf
                          ? "border border-amber-500/40 bg-amber-500/15 text-zinc-50 shadow-[inset_0_1px_0_rgba(251,191,36,0.12)]"
                          : "border border-white/[0.08] bg-[#1B1C22] text-zinc-100"
                      }`}
                    >
                      {msg.replyTo && (
                        <button
                          type="button"
                          onClick={() => handleScrollToMessage(msg.replyTo!.id)}
                          className="mb-2 flex w-full cursor-pointer flex-col rounded-lg border-l-2 border-amber-400 bg-black/35 px-2.5 py-1.5 text-left transition-colors hover:bg-black/45"
                        >
                          <span className="text-xs font-semibold leading-tight text-amber-400">
                            {msg.replyTo.sender}
                          </span>
                          <span className="mt-0.5 line-clamp-2 text-xs text-zinc-300/90">
                            {msg.replyTo.text}
                          </span>
                        </button>
                      )}
                      <span>{msg.text}</span>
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
                            text: msg.text,
                          });
                          inputRef.current?.focus();
                        }}
                        title="Reply"
                        aria-label="Reply to message"
                        className="rounded-lg p-1 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-zinc-100"
                      >
                        <Reply className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveReactionMsgId((prev) =>
                            prev === msg.id ? null : msg.id
                          )
                        }
                        title="Add reaction"
                        aria-label="Add reaction"
                        className="rounded-lg p-1 text-zinc-400 transition hover:bg-[#1A1B21] hover:text-zinc-100"
                      >
                        <SmilePlus className="h-3.5 w-3.5" />
                      </button>

                      {/* Floating Quick Reaction Bar */}
                      {activeReactionMsgId === msg.id && (
                        <div className="absolute bottom-full right-0 z-30 mb-1 flex items-center gap-1 rounded-full border border-white/10 bg-[#1A1B21] px-2 py-1 shadow-xl">
                          {QUICK_REACTIONS.map((emoji) => {
                            const isActive = Boolean(
                              msg.reactions?.[emoji]?.includes(username)
                            );
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() =>
                                  handleToggleReaction(msg.id, emoji)
                                }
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
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Reaction Pills */}
                  {reactionEntries.length > 0 && (
                    <div className="mt-1.5 flex max-w-full flex-wrap gap-1">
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
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Bottom Input Area (Reply Preview + Emoji Picker + Form) */}
      <div ref={pickerAreaRef} className="relative shrink-0">
        {/* Emoji Picker Popover */}
        {showEmojiPicker && (
          <div className="absolute bottom-full left-2 right-2 z-30 mb-2 overflow-hidden rounded-xl border border-white/10 bg-[#1A1B21] shadow-2xl">
            {/* Category Tabs */}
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

            {/* Emoji Grid */}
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
              onClick={() => setReplyingTo(null)}
              aria-label="Cancel reply"
              className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Rounded Dark Pill Composer + Full-Brightness Amber Send */}
        <div className="border-t border-white/[0.08] p-2.5">
          <form onSubmit={handleSend} className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 rounded-xl border border-white/[0.08] bg-[#1A1B21] px-1.5 py-1">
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
              <input
                ref={inputRef}
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={500}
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
    </div>
  );
}
