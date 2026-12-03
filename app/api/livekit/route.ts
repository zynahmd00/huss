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

function parseRoomPinHash(metadata: string | undefined): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as { pinHash?: unknown };
    return typeof parsed?.pinHash === "string" && parsed.pinHash.length > 0
      ? parsed.pinHash
      : null;
  } catch {
    return null;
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
    return NextResponse.json(
      {
        exists: true,
        isLocked: Boolean(parseRoomPinHash(room.metadata)),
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

    const validateExistingRoom = (existingRoom: {
      numParticipants: number;
      metadata?: string;
    }): { errorResponse?: NextResponse; hasPin: boolean } => {
      if (existingRoom.numParticipants >= MAX_ROOM_PARTICIPANTS) {
        return {
          hasPin: false,
          errorResponse: NextResponse.json(
            {
              error: "This room is full (max 5 people).",
              code: "ROOM_FULL",
            },
            { status: 403 }
          ),
        };
      }

      const storedPinHash = parseRoomPinHash(existingRoom.metadata);
      if (storedPinHash) {
        if (!pin || hashPin(pin, roomName, apiSecret) !== storedPinHash) {
          return {
            hasPin: true,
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
        return { hasPin: true };
      }

      return { hasPin: false };
    };

    let existingRoomHasPin = false;
    const existingRooms = await roomService.listRooms([roomName]);

    if (existingRooms.length > 0) {
      const check = validateExistingRoom(existingRooms[0]);
      if (check.errorResponse) return check.errorResponse;
      existingRoomHasPin = check.hasPin;
    } else {
      try {
        await roomService.createRoom({
          name: roomName,
          maxParticipants: MAX_ROOM_PARTICIPANTS,
          emptyTimeout: 300,
          metadata: pin
            ? JSON.stringify({ pinHash: hashPin(pin, roomName, apiSecret) })
            : "",
        });
      } catch (createErr) {
        const retryRooms = await roomService.listRooms([roomName]);
        if (retryRooms.length > 0) {
          const check = validateExistingRoom(retryRooms[0]);
          if (check.errorResponse) return check.errorResponse;
          existingRoomHasPin = check.hasPin;
        } else {
          throw createErr;
        }
      }
    }

    const at = new AccessToken(apiKey, apiSecret, {
      identity: `${username}-${crypto.randomUUID().slice(0, 6)}`,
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

    return NextResponse.json(
      {
        token,
        isLocked: Boolean(pin || existingRoomHasPin),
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
