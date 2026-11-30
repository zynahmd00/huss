/**
 * Safely triggers playback on an HTMLMediaElement only when it is paused and
 * has a valid source attached, suppressing benign AbortError rejections caused
 * by concurrent load/pause requests.
 */
export function safePlay(media: HTMLMediaElement | null): void {
  if (!media) return;

  const hasSource = Boolean(media.currentSrc || media.src || media.srcObject);
  if (!hasSource || !media.paused) return;

  const playPromise = media.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch((err: unknown) => {
      if (
        typeof err === "object" &&
        err !== null &&
        "name" in err &&
        (err as { name?: unknown }).name === "AbortError"
      ) {
        return;
      }
      console.warn("Media play() error:", err);
    });
  }
}
