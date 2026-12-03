import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

const MAX_REQUESTS_PER_MINUTE = 12;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_ROOM_PARTICIPANTS = 5;

const ipRequestLog = new Map<string, number[]>();

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (ipRequestLog.get(ip) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
    ipRequestLog.set(ip, recent);
    return true;
  }

  recent.push(now);
  ipRequestLog.set(ip, recent);
  return false;
}

function hashPin(pin: string, roomName: string, secret: string): string {
  return crypto
    .createHash("sha256")
    .update(`${roomName}:${secret}:${pin}`)
    .digest("hex");
}

function toLiveKitHttpHost(wsUrl: string): string {
  if (wsUrl.startsWith("wss://")) return `https://${wsUrl.slice(6)}`;
  if (wsUrl.startsWith("ws://")) return `http://${wsUrl.slice(5)}`;
  return wsUrl;
}

function parseRoomMetadata(metadata: string | undefined): {
  pinHash: string | null;
  hostUserId: string | null;
} {
  if (!metadata) return { pinHash: null, hostUserId: null };
  try {
    const parsed = JSON.parse(metadata) as {
      pinHash?: unknown;
      hostUserId?: unknown;
    };
    return {
      pinHash:
        typeof parsed?.pinHash === "string" && parsed.pinHash.length > 0
          ? parsed.pinHash
          : null,
      hostUserId:
        typeof parsed?.hostUserId === "string" && parsed.hostUserId.length > 0
          ? parsed.hostUserId
          : null,
    };
  } catch {
    return { pinHash: null, hostUserId: null };
  }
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
  if (!roomName) {
    return NextResponse.json(
      { error: 'Missing "room" query parameter' },
      { status: 400 }
    );
  }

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
    return NextResponse.json(
      { exists: false, isLocked: false, isFull: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const livekitHost = toLiveKitHttpHost(rawLivekitUrl);
    const roomService = new RoomServiceClient(livekitHost, apiKey, apiSecret);
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length === 0) {
      return NextResponse.json(
        { exists: false, isLocked: false, isFull: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const room = existingRooms[0];
    const meta = parseRoomMetadata(room.metadata);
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
    claimHost?: unknown;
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
  const rawAvatar =
    typeof body.avatar === "string" ? body.avatar.trim() : undefined;
  const avatar =
    rawAvatar && rawAvatar.length <= 16000 ? rawAvatar : "preset:cinema-cat";
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  const normalizedUserId = String(body.userId || "").trim();
  const claimHost = body.claimHost === true;

  if (!roomName) {
    return NextResponse.json(
      { error: 'Missing "room" parameter' },
      { status: 400 }
    );
  }

  if (!username) {
    return NextResponse.json(
      { error: 'Missing "username" parameter' },
      { status: 400 }
    );
  }

  if (pin && !/^\d{4}$/.test(pin)) {
    return NextResponse.json(
      { error: "PIN must be exactly 4 digits.", code: "INVALID_PIN" },
      { status: 400 }
    );
  }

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
    return NextResponse.json(
      {
        error:
          "LiveKit is not configured. Set LIVEKIT_API_KEY, LIVEKIT_API_SECRET, and NEXT_PUBLIC_LIVEKIT_URL in .env.local.",
      },
      { status: 500 }
    );
  }

  try {
    const livekitHost = toLiveKitHttpHost(rawLivekitUrl);
    const roomService = new RoomServiceClient(livekitHost, apiKey, apiSecret);

    const validateExistingRoom = async (existingRoom: {
      numParticipants: number;
      metadata?: string;
    }): Promise<{
      errorResponse?: NextResponse;
      hasPin: boolean;
      isHost: boolean;
    }> => {
      if (existingRoom.numParticipants >= MAX_ROOM_PARTICIPANTS) {
        return {
          hasPin: false,
          isHost: false,
          errorResponse: NextResponse.json(
            {
              error: "This room is full (max 5 people).",
              code: "ROOM_FULL",
            },
            { status: 403 }
          ),
        };
      }

      const meta = parseRoomMetadata(existingRoom.metadata);
      let rawMeta: Record<string, unknown> = {};
      if (existingRoom.metadata) {
        try {
          rawMeta = JSON.parse(existingRoom.metadata) as Record<
            string,
            unknown
          >;
        } catch {
          rawMeta = {};
        }
      }

      if (meta.pinHash) {
        if (!pin || hashPin(pin, roomName, apiSecret) !== meta.pinHash) {
          return {
            hasPin: true,
            isHost: false,
            errorResponse: NextResponse.json(
              {
                error: pin
                  ? "Incorrect 4-digit PIN."
                  : "This room requires a 4-digit PIN.",
                code: "PIN_REQUIRED",
              },
              { status: 401 }
            ),
          };
        }
      }

      let resolvedIsHost = false;
      if (!meta.hostUserId) {
        if (
          normalizedUserId &&
          (claimHost || existingRoom.numParticipants <= 1)
        ) {
          try {
            await roomService.updateRoomMetadata(
              roomName,
              JSON.stringify({ ...rawMeta, hostUserId: normalizedUserId })
            );
            resolvedIsHost = true;
          } catch (err) {
            console.warn("Failed to auto-heal hostUserId:", err);
          }
        }
      } else {
        resolvedIsHost = Boolean(
          normalizedUserId && meta.hostUserId === normalizedUserId
        );
      }

      return { hasPin: Boolean(meta.pinHash), isHost: resolvedIsHost };
    };

    let existingRoomHasPin = false;
    let isHost = false;
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length > 0) {
      const check = await validateExistingRoom(existingRooms[0]);
      if (check.errorResponse) return check.errorResponse;
      existingRoomHasPin = check.hasPin;
      isHost = check.isHost;
    } else {
      const roomMetadata = JSON.stringify({
        pinHash: pin ? hashPin(pin, roomName, apiSecret) : "",
        hostUserId: normalizedUserId,
      });

      try {
        await roomService.createRoom({
          name: roomName,
          maxParticipants: MAX_ROOM_PARTICIPANTS,
          emptyTimeout: 300,
          metadata: roomMetadata,
        });
        isHost = true;
      } catch (createErr) {
        const retryRooms = await roomService.listRooms([roomName]);
        if (retryRooms.length > 0) {
          const check = await validateExistingRoom(retryRooms[0]);
          if (check.errorResponse) return check.errorResponse;
          existingRoomHasPin = check.hasPin;
          isHost = check.isHost;
        } else {
          throw createErr;
        }
      }
    }

    const at = new AccessToken(apiKey, apiSecret, {
      identity: `${username}-${crypto.randomUUID().slice(0, 6)}`,
      name: username,
      metadata: JSON.stringify({ avatar, displayName: username, isHost }),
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

    return NextResponse.json(
      {
        token,
        isLocked: Boolean(pin || existingRoomHasPin),
        isHost,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (err) {
    console.error("Failed to generate LiveKit token:", err);
    return NextResponse.json(
      { error: "Failed to generate LiveKit token" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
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
    userId?: unknown;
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
  const normalizedUserId = String(body.userId || "").trim();
  const rawPin =
    body.pin === null || body.pin === undefined ? "" : String(body.pin).trim();

  if (!roomName) {
    return NextResponse.json(
      { error: 'Missing "room" parameter' },
      { status: 400 }
    );
  }

  if (rawPin && !/^\d{4}$/.test(rawPin)) {
    return NextResponse.json(
      { error: "PIN must be exactly 4 digits.", code: "INVALID_PIN" },
      { status: 400 }
    );
  }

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
    return NextResponse.json(
      { error: "LiveKit is not configured." },
      { status: 500 }
    );
  }

  try {
    const livekitHost = toLiveKitHttpHost(rawLivekitUrl);
    const roomService = new RoomServiceClient(livekitHost, apiKey, apiSecret);
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length === 0) {
      return NextResponse.json({ error: "Room not found." }, { status: 404 });
    }

    const existingRoom = existingRooms[0];
    const meta = parseRoomMetadata(existingRoom.metadata);
    let rawMeta: Record<string, unknown> = {};
    if (existingRoom.metadata) {
      try {
        rawMeta = JSON.parse(existingRoom.metadata) as Record<string, unknown>;
      } catch {
        rawMeta = {};
      }
    }

    if (
      !meta.hostUserId ||
      !normalizedUserId ||
      meta.hostUserId !== normalizedUserId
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
        pinHash: rawPin ? hashPin(rawPin, roomName, apiSecret) : "",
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
