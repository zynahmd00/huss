import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

const MAX_REQUESTS_PER_MINUTE = 12;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_IP_LOG_ENTRIES = 5_000;
const MAX_ROOM_PARTICIPANTS = 5;

const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 5 * 60_000;

const HOST_COOKIE_NAME = "huss_host_session";
const HOST_COOKIE_MAX_AGE_SEC = 24 * 60 * 60;
const MAX_COOKIE_ROOMS = 12;

const ROOM_NAME_REGEX = /^[A-Z0-9_-]{4,16}$/;
const PIN_REGEX = /^[A-Za-z0-9]{4,8}$/;
const USER_ID_REGEX = /^[A-Za-z0-9_.:-]{1,128}$/;
const AVATAR_PRESET_REGEX = /^preset:[a-z0-9-]+$/i;
const AVATAR_DATA_URL_REGEX = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

const ipRequestLog = new Map<string, number[]>();

interface HostCookieRoomEntry {
  hostIdentity: string;
  exp: number;
}

interface HostCookiePayload {
  rooms: Record<string, HostCookieRoomEntry>;
}

interface RoomMetadata {
  pinHash: string | null;
  hostIdentity: string | null;
  failedPinAttempts: number;
  pinLockedUntil: number;
}

function getClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercelIp) return vercelIp;
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return "unknown";
}

function pruneIpLog(cutoff: number) {
  for (const [key, timestamps] of ipRequestLog.entries()) {
    const filtered = timestamps.filter((ts) => ts > cutoff);
    if (filtered.length === 0) {
      ipRequestLog.delete(key);
    } else if (filtered.length !== timestamps.length) {
      ipRequestLog.set(key, filtered);
    }
  }
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;

  if (ipRequestLog.size > MAX_IP_LOG_ENTRIES / 2) {
    pruneIpLog(cutoff);
  }

  const recent = (ipRequestLog.get(ip) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
    ipRequestLog.set(ip, recent);
    return true;
  }

  if (!ipRequestLog.has(ip) && ipRequestLog.size >= MAX_IP_LOG_ENTRIES) {
    pruneIpLog(cutoff);
    if (ipRequestLog.size >= MAX_IP_LOG_ENTRIES) {
      const oldestKey = ipRequestLog.keys().next().value;
      if (oldestKey !== undefined) {
        ipRequestLog.delete(oldestKey);
      }
    }
  }

  recent.push(now);
  ipRequestLog.set(ip, recent);
  return false;
}

function isAllowedOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  if (parsedOrigin.origin === req.nextUrl.origin) {
    return true;
  }

  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configuredSiteUrl) {
    try {
      if (parsedOrigin.origin === new URL(configuredSiteUrl).origin) {
        return true;
      }
    } catch {
      // Ignore malformed env URL
    }
  }

  if (
    process.env.NODE_ENV !== "production" &&
    parsedOrigin.protocol === "http:" &&
    (parsedOrigin.hostname === "localhost" ||
      parsedOrigin.hostname === "127.0.0.1")
  ) {
    return true;
  }

  return false;
}

function hashPin(pin: string, roomName: string, secret: string): string {
  return crypto
    .createHash("sha256")
    .update(`${roomName}:${secret}:${pin}`)
    .digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) {
    return false;
  }
  try {
    const bufA = Buffer.from(a, "hex");
    const bufB = Buffer.from(b, "hex");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function signCookieValue(payloadB64: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`huss-host-v1:${payloadB64}`)
    .digest("base64url");
}

function readHostSessionRooms(
  req: NextRequest,
  secret: string
): Record<string, HostCookieRoomEntry> {
  const rawCookie = req.cookies.get(HOST_COOKIE_NAME)?.value;
  if (!rawCookie) return {};

  const parts = rawCookie.split(".");
  if (parts.length !== 2) return {};
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return {};

  const expectedSig = signCookieValue(payloadB64, secret);
  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return {};
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return {};

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Partial<HostCookiePayload>;
    if (!parsed?.rooms || typeof parsed.rooms !== "object") return {};

    const now = Date.now();
    const valid: Record<string, HostCookieRoomEntry> = {};
    for (const [room, entry] of Object.entries(parsed.rooms)) {
      if (
        ROOM_NAME_REGEX.test(room) &&
        entry &&
        typeof entry.hostIdentity === "string" &&
        entry.hostIdentity.length > 0 &&
        typeof entry.exp === "number" &&
        entry.exp > now
      ) {
        valid[room] = {
          hostIdentity: entry.hostIdentity,
          exp: entry.exp,
        };
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function attachHostSessionCookie(
  res: NextResponse,
  existingRooms: Record<string, HostCookieRoomEntry>,
  roomName: string,
  hostIdentity: string,
  secret: string
) {
  const now = Date.now();
  const merged: Record<string, HostCookieRoomEntry> = {
    ...existingRooms,
    [roomName]: {
      hostIdentity,
      exp: now + HOST_COOKIE_MAX_AGE_SEC * 1000,
    },
  };

  // Cap cookie size to the most recent MAX_COOKIE_ROOMS rooms
  const sortedEntries = Object.entries(merged)
    .filter(([, entry]) => entry.exp > now)
    .sort(([, a], [, b]) => b.exp - a.exp)
    .slice(0, MAX_COOKIE_ROOMS);

  const payload: HostCookiePayload = {
    rooms: Object.fromEntries(sortedEntries),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sigB64 = signCookieValue(payloadB64, secret);

  res.cookies.set(HOST_COOKIE_NAME, `${payloadB64}.${sigB64}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: HOST_COOKIE_MAX_AGE_SEC,
  });
}

function sanitizeAvatar(raw: unknown): string {
  if (typeof raw !== "string") return "preset:cinema-cat";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16_000) return "preset:cinema-cat";
  if (trimmed === "monogram" || AVATAR_PRESET_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (AVATAR_DATA_URL_REGEX.test(trimmed)) {
    return trimmed;
  }
  return "preset:cinema-cat";
}

function toLiveKitHttpHost(wsUrl: string): string {
  if (wsUrl.startsWith("wss://")) return `https://${wsUrl.slice(6)}`;
  if (wsUrl.startsWith("ws://")) return `http://${wsUrl.slice(5)}`;
  return wsUrl;
}

function parseRoomMetadata(metadata: string | undefined): {
  meta: RoomMetadata;
  rawMeta: Record<string, unknown>;
} {
  const empty: RoomMetadata = {
    pinHash: null,
    hostIdentity: null,
    failedPinAttempts: 0,
    pinLockedUntil: 0,
  };
  if (!metadata) return { meta: empty, rawMeta: {} };
  try {
    const parsed = JSON.parse(metadata) as Record<string, unknown>;
    return {
      rawMeta: parsed && typeof parsed === "object" ? parsed : {},
      meta: {
        pinHash:
          typeof parsed?.pinHash === "string" && parsed.pinHash.length > 0
            ? parsed.pinHash
            : null,
        hostIdentity:
          typeof parsed?.hostIdentity === "string" &&
          parsed.hostIdentity.length > 0
            ? parsed.hostIdentity
            : null,
        failedPinAttempts:
          typeof parsed?.failedPinAttempts === "number" &&
          Number.isFinite(parsed.failedPinAttempts) &&
          parsed.failedPinAttempts > 0
            ? Math.floor(parsed.failedPinAttempts)
            : 0,
        pinLockedUntil:
          typeof parsed?.pinLockedUntil === "number" &&
          Number.isFinite(parsed.pinLockedUntil) &&
          parsed.pinLockedUntil > 0
            ? parsed.pinLockedUntil
            : 0,
      },
    };
  } catch {
    return { meta: empty, rawMeta: {} };
  }
}

function getLiveKitEnv() {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const rawLivekitUrl =
    process.env.LIVEKIT_URL || process.env.NEXT_PUBLIC_LIVEKIT_URL;

  if (
    !apiKey ||
    !apiSecret ||
    !rawLivekitUrl ||
    apiKey === "your_livekit_api_key" ||
    apiSecret === "your_livekit_api_secret"
  ) {
    console.error(
      "LiveKit configuration missing or still using placeholder credentials."
    );
    return null;
  }
  return { apiKey, apiSecret, rawLivekitUrl };
}

export async function GET(req: NextRequest) {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return NextResponse.json(
      {
        error: "Too many requests. Please wait a minute and try again.",
        code: "RATE_LIMITED",
      },
      { status: 429 }
    );
  }

  const roomName = (req.nextUrl.searchParams.get("room") ?? "")
    .trim()
    .toUpperCase();
  if (!ROOM_NAME_REGEX.test(roomName)) {
    return NextResponse.json(
      { error: "Invalid room code." },
      { status: 400 }
    );
  }

  const env = getLiveKitEnv();
  if (!env) {
    return NextResponse.json(
      { exists: false, isLocked: false, isFull: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const livekitHost = toLiveKitHttpHost(env.rawLivekitUrl);
    const roomService = new RoomServiceClient(
      livekitHost,
      env.apiKey,
      env.apiSecret
    );
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length === 0) {
      return NextResponse.json(
        { exists: false, isLocked: false, isFull: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const room = existingRooms[0];
    const { meta } = parseRoomMetadata(room.metadata);
    return NextResponse.json(
      {
        exists: true,
        isLocked: Boolean(meta.pinHash),
        isFull: room.numParticipants >= MAX_ROOM_PARTICIPANTS,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Failed to check LiveKit room status:", err);
    return NextResponse.json(
      { error: "Failed to check room status" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req)) {
    return NextResponse.json(
      { error: "Forbidden origin." },
      { status: 403 }
    );
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return NextResponse.json(
      {
        error: "Too many requests. Please wait a minute and try again.",
        code: "RATE_LIMITED",
      },
      { status: 429 }
    );
  }

  let body: {
    room?: unknown;
    username?: unknown;
    avatar?: unknown;
    pin?: unknown;
    userId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const roomName = String(body.room || "")
    .trim()
    .toUpperCase();
  const username =
    typeof body.username === "string" ? body.username.trim() : "";
  const avatar = sanitizeAvatar(body.avatar);
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  const rawUserId =
    typeof body.userId === "string" ? body.userId.trim() : "";

  if (!ROOM_NAME_REGEX.test(roomName)) {
    return NextResponse.json(
      { error: "Invalid room code (4-16 letters, numbers, - or _)." },
      { status: 400 }
    );
  }

  if (!username || username.length > 32) {
    return NextResponse.json(
      { error: "Username is required and must be 32 characters or fewer." },
      { status: 400 }
    );
  }

  if (rawUserId && !USER_ID_REGEX.test(rawUserId)) {
    return NextResponse.json(
      { error: "Invalid user identifier." },
      { status: 400 }
    );
  }

  if (pin && !PIN_REGEX.test(pin)) {
    return NextResponse.json(
      {
        error: "PIN must be 4-8 letters or digits.",
        code: "INVALID_PIN",
      },
      { status: 400 }
    );
  }

  const env = getLiveKitEnv();
  if (!env) {
    return NextResponse.json(
      { error: "LiveKit is not configured." },
      { status: 500 }
    );
  }

  const hostRooms = readHostSessionRooms(req, env.apiSecret);
  const cookieHostIdentity = hostRooms[roomName]?.hostIdentity ?? null;

  try {
    const livekitHost = toLiveKitHttpHost(env.rawLivekitUrl);
    const roomService = new RoomServiceClient(
      livekitHost,
      env.apiKey,
      env.apiSecret
    );

    const validateExistingRoom = async (existingRoom: {
      numParticipants: number;
      metadata?: string;
    }): Promise<{
      errorResponse?: NextResponse;
      hasPin: boolean;
      isHost: boolean;
      hostIdentity: string | null;
    }> => {
      const { meta, rawMeta } = parseRoomMetadata(existingRoom.metadata);
      const isVerifiedHost = Boolean(
        meta.hostIdentity &&
          cookieHostIdentity &&
          cookieHostIdentity === meta.hostIdentity
      );

      if (
        !isVerifiedHost &&
        existingRoom.numParticipants >= MAX_ROOM_PARTICIPANTS
      ) {
        return {
          hasPin: Boolean(meta.pinHash),
          isHost: false,
          hostIdentity: meta.hostIdentity,
          errorResponse: NextResponse.json(
            {
              error: "This room is full (max 5 people).",
              code: "ROOM_FULL",
            },
            { status: 403 }
          ),
        };
      }

      // Skip PIN prompt for verified host re-entry via signed HttpOnly cookie
      if (meta.pinHash && !isVerifiedHost) {
        const now = Date.now();
        if (meta.pinLockedUntil > now) {
          const retrySec = Math.max(
            1,
            Math.ceil((meta.pinLockedUntil - now) / 1000)
          );
          return {
            hasPin: true,
            isHost: false,
            hostIdentity: meta.hostIdentity,
            errorResponse: NextResponse.json(
              {
                error: `Too many wrong PIN attempts. Try again in ${retrySec}s.`,
                code: "PIN_LOCKED",
              },
              { status: 429 }
            ),
          };
        }

        const candidateHash = pin
          ? hashPin(pin, roomName, env.apiSecret)
          : "";
        if (!pin || !timingSafeHexEqual(candidateHash, meta.pinHash)) {
          if (pin) {
            const nextAttempts = meta.failedPinAttempts + 1;
            const lockedUntil =
              nextAttempts >= MAX_FAILED_PIN_ATTEMPTS
                ? now + PIN_LOCKOUT_MS
                : 0;
            try {
              await roomService.updateRoomMetadata(
                roomName,
                JSON.stringify({
                  ...rawMeta,
                  failedPinAttempts:
                    nextAttempts >= MAX_FAILED_PIN_ATTEMPTS
                      ? 0
                      : nextAttempts,
                  pinLockedUntil: lockedUntil,
                })
              );
            } catch (err) {
              console.warn("Failed to update PIN attempt counter:", err);
            }
          }
          return {
            hasPin: true,
            isHost: false,
            hostIdentity: meta.hostIdentity,
            errorResponse: NextResponse.json(
              {
                error: pin
                  ? "Incorrect room PIN."
                  : "This room requires a room PIN.",
                code: "PIN_REQUIRED",
              },
              { status: 401 }
            ),
          };
        }

        if (meta.failedPinAttempts > 0 || meta.pinLockedUntil > 0) {
          try {
            await roomService.updateRoomMetadata(
              roomName,
              JSON.stringify({
                ...rawMeta,
                failedPinAttempts: 0,
                pinLockedUntil: 0,
              })
            );
          } catch {
            // Non-fatal reset failure
          }
        }
      }

      return {
        hasPin: Boolean(meta.pinHash),
        isHost: isVerifiedHost,
        hostIdentity: meta.hostIdentity,
      };
    };

    let existingRoomHasPin = false;
    let isHost = false;
    let hostIdentity: string | null = null;
    let createdNewRoom = false;

    const generatedIdentity = `${username}-${crypto.randomUUID().slice(0, 6)}`;
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length > 0) {
      const check = await validateExistingRoom(existingRooms[0]);
      if (check.errorResponse) return check.errorResponse;
      existingRoomHasPin = check.hasPin;
      isHost = check.isHost;
      hostIdentity = check.hostIdentity;
    } else {
      const roomMetadata = JSON.stringify({
        pinHash: pin ? hashPin(pin, roomName, env.apiSecret) : "",
        hostIdentity: generatedIdentity,
        failedPinAttempts: 0,
        pinLockedUntil: 0,
      });

      try {
        await roomService.createRoom({
          name: roomName,
          maxParticipants: MAX_ROOM_PARTICIPANTS,
          emptyTimeout: 300,
          metadata: roomMetadata,
        });
        isHost = true;
        hostIdentity = generatedIdentity;
        createdNewRoom = true;
      } catch (createErr) {
        const retryRooms = await roomService.listRooms([roomName]);
        if (retryRooms.length > 0) {
          const check = await validateExistingRoom(retryRooms[0]);
          if (check.errorResponse) return check.errorResponse;
          existingRoomHasPin = check.hasPin;
          isHost = check.isHost;
          hostIdentity = check.hostIdentity;
        } else {
          throw createErr;
        }
      }
    }

    const tokenIdentity =
      isHost && hostIdentity ? hostIdentity : generatedIdentity;

    const at = new AccessToken(env.apiKey, env.apiSecret, {
      identity: tokenIdentity,
      name: username,
      metadata: JSON.stringify({ avatar, displayName: username }),
      ttl: "4h",
    });

    at.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    });

    const token = await at.toJwt();

    const response = NextResponse.json(
      {
        token,
        isLocked: Boolean(pin || existingRoomHasPin),
        isHost,
        hostIdentity,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );

    if (createdNewRoom && hostIdentity) {
      attachHostSessionCookie(
        response,
        hostRooms,
        roomName,
        hostIdentity,
        env.apiSecret
      );
    }

    return response;
  } catch (err) {
    console.error("Failed to generate LiveKit token:", err);
    return NextResponse.json(
      { error: "Failed to generate LiveKit token" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  if (!isAllowedOrigin(req)) {
    return NextResponse.json(
      { error: "Forbidden origin." },
      { status: 403 }
    );
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return NextResponse.json(
      {
        error: "Too many requests. Please wait a minute and try again.",
        code: "RATE_LIMITED",
      },
      { status: 429 }
    );
  }

  let body: {
    room?: unknown;
    pin?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const roomName = String(body.room || "")
    .trim()
    .toUpperCase();
  const rawPin =
    body.pin === null || body.pin === undefined ? "" : String(body.pin).trim();

  if (!ROOM_NAME_REGEX.test(roomName)) {
    return NextResponse.json(
      { error: "Invalid room code." },
      { status: 400 }
    );
  }

  if (rawPin && !PIN_REGEX.test(rawPin)) {
    return NextResponse.json(
      {
        error: "PIN must be 4-8 letters or digits.",
        code: "INVALID_PIN",
      },
      { status: 400 }
    );
  }

  const env = getLiveKitEnv();
  if (!env) {
    return NextResponse.json(
      { error: "LiveKit is not configured." },
      { status: 500 }
    );
  }

  const hostRooms = readHostSessionRooms(req, env.apiSecret);
  const cookieHostIdentity = hostRooms[roomName]?.hostIdentity ?? null;

  try {
    const livekitHost = toLiveKitHttpHost(env.rawLivekitUrl);
    const roomService = new RoomServiceClient(
      livekitHost,
      env.apiKey,
      env.apiSecret
    );
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length === 0) {
      return NextResponse.json({ error: "Room not found." }, { status: 404 });
    }

    const existingRoom = existingRooms[0];
    const { meta, rawMeta } = parseRoomMetadata(existingRoom.metadata);

    if (
      !meta.hostIdentity ||
      !cookieHostIdentity ||
      cookieHostIdentity !== meta.hostIdentity
    ) {
      return NextResponse.json(
        { error: "Only the host can change the room PIN." },
        { status: 403 }
      );
    }

    await roomService.updateRoomMetadata(
      roomName,
      JSON.stringify({
        ...rawMeta,
        pinHash: rawPin ? hashPin(rawPin, roomName, env.apiSecret) : "",
        failedPinAttempts: 0,
        pinLockedUntil: 0,
      })
    );

    return NextResponse.json(
      { ok: true, isLocked: Boolean(rawPin) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Failed to update room PIN:", err);
    return NextResponse.json(
      { error: "Failed to update room PIN." },
      { status: 500 }
    );
  }
}
