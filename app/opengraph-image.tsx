import { ImageResponse } from "next/og";

export const alt = "Huss — Watch Together in Sync";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const FEATURES = ["Link Sync", "Local File", "Screen Share", "Voice & Video"];

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          backgroundColor: "#09090b",
          backgroundImage:
            "radial-gradient(circle at 82% 20%, rgba(244, 63, 94, 0.22) 0%, rgba(245, 158, 11, 0.10) 28%, rgba(9, 9, 11, 0) 60%)",
          color: "#ffffff",
          fontFamily: "sans-serif",
        }}
      >
        {/* Top Row: Brand Emblem + Wordmark */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "24px",
          }}
        >
          <div
            style={{
              width: "96px",
              height: "96px",
              borderRadius: "24px",
              backgroundColor: "#121215",
              border: "1px solid rgba(255, 255, 255, 0.12)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width="72"
              height="72"
              viewBox="0 0 512 512"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M137 128H201V194.5A119 119 0 0 1 375 300V384H311V300A55 55 0 0 0 201 300V384H137Z"
                fill="#FFFFFF"
              />
              <circle cx="266" cy="363" r="21" fill="#F43F5E" />
            </svg>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "12px",
              fontSize: "38px",
              fontWeight: 800,
              letterSpacing: "-0.03em",
              color: "#f4f4f5",
            }}
          >
            <span
              style={{
                width: "12px",
                height: "12px",
                borderRadius: "9999px",
                backgroundColor: "#f43f5e",
              }}
            />
            <span>huss.</span>
          </div>
        </div>

        {/* Center Headline */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "18px",
            maxWidth: "880px",
          }}
        >
          <div
            style={{
              fontSize: "66px",
              fontWeight: 800,
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              color: "#ffffff",
            }}
          >
            Watch together in real time.
          </div>
          <div
            style={{
              fontSize: "28px",
              fontWeight: 400,
              lineHeight: 1.35,
              color: "#a1a1aa",
            }}
          >
            Private watch rooms with synchronized playback, live voice, and
            video.
          </div>
        </div>

        {/* Bottom Feature Pills */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "14px",
          }}
        >
          {FEATURES.map((label) => (
            <div
              key={label}
              style={{
                display: "flex",
                alignItems: "center",
                padding: "12px 22px",
                borderRadius: "9999px",
                backgroundColor: "rgba(255, 255, 255, 0.05)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                fontSize: "20px",
                fontWeight: 600,
                color: "#e4e4e7",
              }}
            >
              {label}
            </div>
          ))}
        </div>
      </div>
    ),
    {
      ...size,
    }
  );
}
