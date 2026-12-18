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

export interface TypingPayload {
  senderId: string;
  name: string;
  isTyping: boolean;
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
  typingUsers: Record<string, string>;
  status: ChatStatus;
  chatError: string | null;
  sendMessage: (input: SendChatMessageInput) => void;
  toggleReaction: (messageId: string, emoji: string) => void;
  notifyTyping: (value: string) => void;
  stopTyping: () => void;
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
  msgSenderId?: string
): SeenReceipt[] {
  if (!seenInput) return [];
  const entries = Array.isArray(seenInput)
    ? seenInput
    : Object.values(seenInput);

  const byId = new Map<string, SeenReceipt>();

  for (const raw of entries) {
    if (!raw?.id || !raw.lastSeenMessageId) continue;
    if (msgSenderId && raw.id === msgSenderId) continue;

    const existing = byId.get(raw.id);
    if (!existing) {
      byId.set(raw.id, {
        ...raw,
        name: raw.name?.trim() || "Guest",
      });
    } else {
      const isNewer = (raw.seenAt ?? 0) >= (existing.seenAt ?? 0);
      byId.set(raw.id, {
        ...(isNewer ? raw : existing),
        id: raw.id,
        name: (isNewer ? raw.name : existing.name)?.trim() || "Guest",
        avatar:
          (isNewer ? raw.avatar : existing.avatar) ||
          existing.avatar ||
          raw.avatar,
        lastSeenMessageId: isNewer
          ? raw.lastSeenMessageId
          : existing.lastSeenMessageId,
        seenAt: Math.max(raw.seenAt ?? 0, existing.seenAt ?? 0),
      });
    }
  }

  return Array.from(byId.values());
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
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<ChatStatus>(() =>
    isSupabaseConfigured() ? "connecting" : "unconfigured"
  );
  const [chatError, setChatError] = useState<string | null>(null);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const seenByRef = useRef<Record<string, SeenReceipt>>(seenBy);
  const statusRef = useRef<ChatStatus>(status);
  const usernameRef = useRef(username);
  const hasHydratedRef = useRef(false);
  const lastSentSeenIdRef = useRef<string | null>(null);
  const seenDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef<number>(0);
  const stopTypingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isCurrentlyTypingRef = useRef<boolean>(false);
  const typingExpiryTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const onIncomingMessageRef = useRef(onIncomingMessage);
  const onOnlineCountChangeRef = useRef(onOnlineCountChange);

  useEffect(() => {
    usernameRef.current = username;
  }, [username]);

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

  // Broadcast debounced chat-seen receipt when visible (strictly by senderId !== clientId)
  useEffect(() => {
    const findLatestOtherMessage = () => {
      for (let i = messagesRef.current.length - 1; i >= 0; i--) {
        const m = messagesRef.current[i];
        if (m.senderId && m.senderId !== clientId) {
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

    const clearSenderTyping = (senderId: string) => {
      const existingTimer = typingExpiryTimersRef.current.get(senderId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        typingExpiryTimersRef.current.delete(senderId);
      }
      setTypingUsers((prev) => {
        if (!(senderId in prev)) return prev;
        const next = { ...prev };
        delete next[senderId];
        return next;
      });
    };

    channel
      .on("broadcast", { event: "chat-message" }, ({ payload }) => {
        const msg = payload as ChatMessage;
        if (!msg?.id) return;
        if (msg.senderId && msg.senderId !== clientId) {
          clearSenderTyping(msg.senderId);
        }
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
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        const data = payload as Partial<TypingPayload> | undefined;
        if (
          !data ||
          typeof data.senderId !== "string" ||
          !data.senderId ||
          typeof data.isTyping !== "boolean"
        ) {
          return;
        }
        if (data.senderId === clientId) return;

        if (!data.isTyping) {
          clearSenderTyping(data.senderId);
          return;
        }

        const safeName =
          typeof data.name === "string" && data.name.trim().length > 0
            ? data.name.trim()
            : "Guest";

        const prevTimer = typingExpiryTimersRef.current.get(data.senderId);
        if (prevTimer) {
          clearTimeout(prevTimer);
        }
        const expiryTimer = setTimeout(() => {
          typingExpiryTimersRef.current.delete(data.senderId!);
          setTypingUsers((prev) => {
            if (!(data.senderId! in prev)) return prev;
            const next = { ...prev };
            delete next[data.senderId!];
            return next;
          });
        }, 5000);
        typingExpiryTimersRef.current.set(data.senderId, expiryTimer);

        setTypingUsers((prev) =>
          prev[data.senderId!] === safeName
            ? prev
            : { ...prev, [data.senderId!]: safeName }
        );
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
    const expiryTimers = typingExpiryTimersRef.current;

    return () => {
      if (stopTypingTimeoutRef.current) {
        clearTimeout(stopTypingTimeoutRef.current);
        stopTypingTimeoutRef.current = null;
      }
      if (isCurrentlyTypingRef.current && statusRef.current === "connected") {
        isCurrentlyTypingRef.current = false;
        try {
          void channel
            .send({
              type: "broadcast",
              event: "typing",
              payload: {
                senderId: clientId,
                name: usernameRef.current || "Guest",
                isTyping: false,
              } satisfies TypingPayload,
            })
            .catch(() => {});
        } catch {
          // Ignore send failures on teardown
        }
      } else {
        isCurrentlyTypingRef.current = false;
      }
      for (const timer of expiryTimers.values()) {
        clearTimeout(timer);
      }
      expiryTimers.clear();
      setTypingUsers({});
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [roomId, username, avatar, clientId]);

  const sendTypingBroadcast = useCallback(
    (isTyping: boolean) => {
      const ch = channelRef.current;
      if (!ch || statusRef.current !== "connected") return;
      try {
        void ch
          .send({
            type: "broadcast",
            event: "typing",
            payload: {
              senderId: clientId,
              name: usernameRef.current || "Guest",
              isTyping,
            } satisfies TypingPayload,
          })
          .catch(() => {});
      } catch {
        // Ignore typing broadcast failures silently
      }
    },
    [clientId]
  );

  const stopTyping = useCallback(() => {
    if (stopTypingTimeoutRef.current) {
      clearTimeout(stopTypingTimeoutRef.current);
      stopTypingTimeoutRef.current = null;
    }
    if (isCurrentlyTypingRef.current) {
      isCurrentlyTypingRef.current = false;
      sendTypingBroadcast(false);
    }
  }, [sendTypingBroadcast]);

  const notifyTyping = useCallback(
    (value: string) => {
      if (value.trim().length === 0) {
        stopTyping();
        return;
      }

      const now = Date.now();
      if (
        !isCurrentlyTypingRef.current ||
        now - lastTypingSentRef.current > 2000
      ) {
        sendTypingBroadcast(true);
        isCurrentlyTypingRef.current = true;
        lastTypingSentRef.current = now;
      }

      if (stopTypingTimeoutRef.current) {
        clearTimeout(stopTypingTimeoutRef.current);
      }
      stopTypingTimeoutRef.current = setTimeout(() => {
        stopTypingTimeoutRef.current = null;
        if (isCurrentlyTypingRef.current) {
          isCurrentlyTypingRef.current = false;
          sendTypingBroadcast(false);
        }
      }, 3500);
    },
    [sendTypingBroadcast, stopTyping]
  );

  const sendMessage = useCallback(
    ({ text, imageUrl, replyTo }: SendChatMessageInput) => {
      stopTyping();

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
    [username, clientId, avatar, stopTyping]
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
    typingUsers,
    status,
    chatError,
    sendMessage,
    toggleReaction,
    notifyTyping,
    stopTyping,
  };
}
