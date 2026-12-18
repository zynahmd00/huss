import type { Metadata } from "next";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const code =
    decodeURIComponent(id)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 12) || "ROOM";

  const title = `Join Room ${code}`;
  const ogTitle = `${title} — Huss`;
  const description =
    "Join this Huss watch party for synced playback, voice chat, and live video.";

  return {
    title,
    description,
    openGraph: {
      title: ogTitle,
      description,
      url: `/room/${encodeURIComponent(id)}`,
      images: [
        {
          url: "/opengraph-image",
          width: 1200,
          height: 630,
          alt: "Huss — Watch Together in Sync",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: ogTitle,
      description,
      images: ["/opengraph-image"],
    },
  };
}

export default function RoomLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return children;
}
