import { NextRequest, NextResponse } from "next/server";
import { AccessToken } from "livekit-server-sdk";

export async function GET(req: NextRequest) {
  const room = req.nextUrl.searchParams.get("room")?.trim();
  const username = req.nextUrl.searchParams.get("username")?.trim();
  const rawAvatar = req.nextUrl.searchParams.get("avatar")?.trim();
  const avatar =
    rawAvatar && rawAvatar.length <= 16000 ? rawAvatar : "preset:cinema-cat";

  if (!room) {
    return NextResponse.json(
      { error: 'Missing "room" query parameter' },
      { status: 400 }
    );
  }

  if (!username) {
    return NextResponse.json(
      { error: 'Missing "username" query parameter' },
      { status: 400 }
    );
  }

  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const wsUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;

  if (
    !apiKey ||
    !apiSecret ||
    !wsUrl ||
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
    const at = new AccessToken(apiKey, apiSecret, {
      identity: `${username}-${crypto.randomUUID().slice(0, 6)}`,
      name: username,
      metadata: JSON.stringify({ avatar, displayName: username }),
      ttl: "6h",
    });

    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    });

    const token = await at.toJwt();

    return NextResponse.json(
      { token },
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
