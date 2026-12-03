"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  getSupabaseClient,
  isPublishableKey,
  isSupabaseConfigured,
} from "@/lib/supabase";

export interface ReplyQuote {
  id: string;
  sender: string;
  text: string;
}

export interface IncomingChatToast {
  id: string;
  sender: string;
  senderAvatar?: string;
  text: string;
  hasImage: boolean;
}

export interface ChatMessage {
  id: string;
  sender: string;
  senderId: string;
  senderAvatar?: string;
  text: string;
  imageUrl?: string;
  timestamp: number;
  replyTo?: ReplyQuote;
  reactions?: Record<string, string[]>;
}

export interface ReactionPayload {
  messageId: string;
  emoji: string;
  user: string;
  senderId: string;
  action: "toggle" | "add" | "set" | "remove";
}

export interface SeenReceipt {
  id: string;
  name: string;
  avatar: string;
  lastSeenMessageId: string;
  seenAt: number;
}

export interface SeenPayload {
  readerId: string;
  readerName: string;
  readerAvatar: string;
  lastSeenMessageId: string;
  seenAt: number;
}

export type ChatStatus = "connected" | "connecting" | "error" | "unconfigured";

export interface UseRoomChatOptions {
  roomId: string;
  username: string;
  avatar?: string;
  isChatVisible?: boolean;
  onOnlineCountChange?: (count: number) => void;
  onIncomingMessage?: (msg: IncomingChatToast) => void;
}

export interface SendChatMessageInput {
  text: string;
  imageUrl?: string;
  replyTo?: ReplyQuote;
}

export interface UseRoomChatResult {
  clientId: string;
  messages: ChatMessage[];
  seenBy: Record<string, SeenReceipt>;
  status: ChatStatus;
  chatError: string | null;
  sendMessage: (input: SendChatMessageInput) => void;
  toggleReaction: (messageId: string, emoji: string) => void;
}

const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_MESSAGES = 200;

interface StoredChatPayload {
  updatedAt: number;
  messages: ChatMessage[];
  seenBy?: Record<string, SeenReceipt>;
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
        imageUrl: msg.imageUrl ?? prev.imageUrl,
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

export function normalizeSeenBy(
  seenInput: SeenReceipt[] | Record<string, SeenReceipt> | undefined,
  msgSenderId?: string,
  msgSenderName?: string
): SeenReceipt[] {
  if (!seenInput) return [];
  const entries = Array.isArray(seenInput)
    ? seenInput
    : Object.values(seenInput);

  const normalizedSenderName = msgSenderName?.trim().toLowerCase() ?? "";
  const byId = new Map<string, SeenReceipt>();
  const byName = new Map<string, SeenReceipt>();

  for (const raw of entries) {
    if (!raw?.id || !raw.lastSeenMessageId) continue;
    const normName = (raw.name || "Guest").trim().toLowerCase();

    if (msgSenderId && raw.id === msgSenderId) continue;
    if (normalizedSenderName && normName === normalizedSenderName) continue;

    const existing = byId.get(raw.id) ?? byName.get(normName);
    if (!existing) {
      const clean: SeenReceipt = {
        ...raw,
        name: raw.name?.trim() || "Guest",
      };
      byId.set(clean.id, clean);
      byName.set(normName, clean);
    } else {
      const isNewer = (raw.seenAt ?? 0) >= (existing.seenAt ?? 0);
      const merged: SeenReceipt = {
        ...(isNewer ? raw : existing),
        id: isNewer ? raw.id : existing.id,
        name: (isNewer ? raw.name : existing.name)?.trim() || "Guest",
        avatar:
          (isNewer ? raw.avatar : existing.avatar) ||
          existing.avatar ||
          raw.avatar,
        lastSeenMessageId: isNewer
          ? raw.lastSeenMessageId
          : existing.lastSeenMessageId,
        seenAt: Math.max(raw.seenAt ?? 0, existing.seenAt ?? 0),
      };
      byId.delete(existing.id);
      byId.set(merged.id, merged);
      byName.set(normName, merged);
    }
  }

  return Array.from(new Set(byId.values()));
}

function seenListToRecord(list: SeenReceipt[]): Record<string, SeenReceipt> {
  const record: Record<string, SeenReceipt> = {};
  for (const entry of list) {
    record[entry.id] = entry;
  }
  return record;
}

function mergeSeenBy(
  existing: Record<string, SeenReceipt>,
  incoming?: Record<string, SeenReceipt>
): Record<string, SeenReceipt> {
  const combined = [
    ...Object.values(existing),
    ...(incoming ? Object.values(incoming) : []),
  ];
  return seenListToRecord(normalizeSeenBy(combined));
}

function getPersistentUserId(fallbackName: string): string {
  if (typeof window !== "undefined") {
    try {
      const existing = localStorage.getItem("huss_user_id");
      if (existing && existing.trim().length > 0) {
        return existing.trim();
      }
      const created =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${fallbackName}-${Date.now()}`;
      localStorage.setItem("huss_user_id", created);
      return created;
    } catch {
      // Ignore storage errors
    }
  }
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${fallbackName}-${Date.now()}`;
}

export function applySingleUserReaction(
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

function persistChatSafely(
  roomId: string,
  messages: ChatMessage[],
  seenBy: Record<string, SeenReceipt>
) {
  const key = `huss_chat_${roomId}`;
  const trimmed = messages.slice(-MAX_STORED_MESSAGES);

  const trySave = (msgs: ChatMessage[]) => {
    const payload: StoredChatPayload = {
      updatedAt: Date.now(),
      messages: msgs,
      seenBy,
    };
    localStorage.setItem(key, JSON.stringify(payload));
  };

  try {
    trySave(trimmed);
  } catch {
    // On QuotaExceededError, strip imageUrl from older messages first, then all
    try {
      const strippedOlder = trimmed.map((m, idx) =>
        idx < trimmed.length - 5 && m.imageUrl
          ? { ...m, imageUrl: undefined }
          : m
      );
      trySave(strippedOlder);
    } catch {
      try {
        const strippedAll = trimmed.map((m) =>
          m.imageUrl ? { ...m, imageUrl: undefined } : m
        );
        trySave(strippedAll);
      } catch {
        // Ignore storage errors if completely full
      }
    }
  }
}

export function useRoomChat({
  roomId,
  username,
  avatar = "preset:cinema-cat",
  isChatVisible = true,
  onOnlineCountChange,
  onIncomingMessage,
}: UseRoomChatOptions): UseRoomChatResult {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [seenBy, setSeenBy] = useState<Record<string, SeenReceipt>>({});
  const [status, setStatus] = useState<ChatStatus>(() =>
    isSupabaseConfigured() ? "connecting" : "unconfigured"
  );
  const [chatError, setChatError] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const seenByRef = useRef<Record<string, SeenReceipt>>(seenBy);
  const statusRef = useRef<ChatStatus>(status);
  const hasHydratedRef = useRef(false);
  const lastSentSeenIdRef = useRef<string | null>(null);
  const seenDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onIncomingMessageRef = useRef(onIncomingMessage);
  const onOnlineCountChangeRef = useRef(onOnlineCountChange);

  useEffect(() => {
    onIncomingMessageRef.current = onIncomingMessage;
  }, [onIncomingMessage]);

  useEffect(() => {
    onOnlineCountChangeRef.current = onOnlineCountChange;
  }, [onOnlineCountChange]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const [clientId] = useState<string>(() => getPersistentUserId(username));

  // Persist messages + seenBy to localStorage after hydration
  useEffect(() => {
    messagesRef.current = messages;
    seenByRef.current = seenBy;
    if (!hasHydratedRef.current) return;
    persistChatSafely(roomId, messages, seenBy);
  }, [messages, seenBy, roomId]);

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
            if (parsed.seenBy) {
              setSeenBy((prev) => mergeSeenBy(parsed.seenBy!, prev));
            }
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

  // Broadcast debounced chat-seen receipt when visible (only for other participants' messages)
  useEffect(() => {
    const findLatestOtherMessage = () => {
      const normalizedSelf = username.trim().toLowerCase();
      for (let i = messagesRef.current.length - 1; i >= 0; i--) {
        const m = messagesRef.current[i];
        if (
          m.senderId !== clientId &&
          m.sender.trim().toLowerCase() !== normalizedSelf
        ) {
          return m;
        }
      }
      return undefined;
    };

    const sendSeenIfReady = () => {
      if (!isChatVisible || document.visibilityState !== "visible") return;
      if (status !== "connected" || !channelRef.current) return;
      const latestOther = findLatestOtherMessage();
      if (!latestOther || latestOther.id === lastSentSeenIdRef.current) return;

      if (seenDebounceRef.current) {
        clearTimeout(seenDebounceRef.current);
      }
      seenDebounceRef.current = setTimeout(() => {
        const currentLatestOther = findLatestOtherMessage();
        if (
          !currentLatestOther ||
          currentLatestOther.id === lastSentSeenIdRef.current ||
          !channelRef.current
        ) {
          return;
        }
        lastSentSeenIdRef.current = currentLatestOther.id;
        const payload: SeenPayload = {
          readerId: clientId,
          readerName: username,
          readerAvatar: avatar,
          lastSeenMessageId: currentLatestOther.id,
          seenAt: Date.now(),
        };
        void channelRef.current.send({
          type: "broadcast",
          event: "chat-seen",
          payload,
        });
      }, 400);
    };

    sendSeenIfReady();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        sendSeenIfReady();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      if (seenDebounceRef.current) {
        clearTimeout(seenDebounceRef.current);
      }
    };
  }, [isChatVisible, status, messages.length, clientId, username, avatar]);

  // Single Supabase Realtime chat channel per user
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      onOnlineCountChangeRef.current?.(1);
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
      onOnlineCountChangeRef.current?.(Math.max(1, count));
    };

    channel
      .on("broadcast", { event: "chat-message" }, ({ payload }) => {
        const msg = payload as ChatMessage;
        if (!msg?.id) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev, msg];
        });
        if (msg.senderId !== clientId) {
          onIncomingMessageRef.current?.({
            id: msg.id,
            sender: msg.sender,
            senderAvatar: msg.senderAvatar,
            text: msg.text,
            hasImage: Boolean(msg.imageUrl),
          });
        }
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
      .on("broadcast", { event: "chat-seen" }, ({ payload }) => {
        const data = payload as SeenPayload;
        if (!data?.readerId || !data.lastSeenMessageId) return;
        if (data.readerId === clientId) return;

        setSeenBy((prev) =>
          mergeSeenBy(prev, {
            [data.readerId]: {
              id: data.readerId,
              name: data.readerName || "Guest",
              avatar: data.readerAvatar || "preset:cinema-cat",
              lastSeenMessageId: data.lastSeenMessageId,
              seenAt: data.seenAt || Date.now(),
            },
          })
        );
      })
      .on("broadcast", { event: "chat-history-request" }, ({ payload }) => {
        const req = payload as { senderId?: string };
        if (!req?.senderId || req.senderId === clientId) return;

        if (messagesRef.current.length > 0) {
          const slice = messagesRef.current.slice(-50);
          // Keep imageUrl only on the latest 10 messages to stay well below Broadcast payload limits
          const lightweight = slice.map((m, idx) =>
            idx < slice.length - 10 && m.imageUrl
              ? { ...m, imageUrl: undefined }
              : m
          );
          void channel.send({
            type: "broadcast",
            event: "chat-history-sync",
            payload: {
              senderId: clientId,
              messages: lightweight,
              seenBy: seenByRef.current,
            },
          });
        }

        if (lastSentSeenIdRef.current) {
          void channel.send({
            type: "broadcast",
            event: "chat-seen",
            payload: {
              readerId: clientId,
              readerName: username,
              readerAvatar: avatar,
              lastSeenMessageId: lastSentSeenIdRef.current,
              seenAt: Date.now(),
            } satisfies SeenPayload,
          });
        }
      })
      .on("broadcast", { event: "chat-history-sync" }, ({ payload }) => {
        const data = payload as {
          senderId?: string;
          messages?: ChatMessage[];
          seenBy?: Record<string, SeenReceipt>;
        };
        if (!data?.senderId || data.senderId === clientId) return;

        if (Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages((prev) => mergeChatMessages(prev, data.messages!));
        }
        if (data.seenBy) {
          setSeenBy((prev) => mergeSeenBy(prev, data.seenBy));
        }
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
  }, [roomId, username, avatar, clientId]);

  const sendMessage = useCallback(
    ({ text, imageUrl, replyTo }: SendChatMessageInput) => {
      const msg: ChatMessage = {
        id:
          typeof crypto !== "undefined" &&
          typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random()}`,
        sender: username,
        senderId: clientId,
        senderAvatar: avatar,
        text,
        ...(imageUrl ? { imageUrl } : {}),
        timestamp: Date.now(),
        ...(replyTo ? { replyTo } : {}),
      };

      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });

      if (channelRef.current && statusRef.current === "connected") {
        void channelRef.current.send({
          type: "broadcast",
          event: "chat-message",
          payload: msg,
        });
      }
    },
    [username, clientId, avatar]
  );

  const toggleReaction = useCallback(
    (messageId: string, emoji: string) => {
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

      if (channelRef.current && statusRef.current === "connected") {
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
    },
    [username, clientId]
  );

  return {
    clientId,
    messages,
    seenBy,
    status,
    chatError,
    sendMessage,
    toggleReaction,
  };
}
