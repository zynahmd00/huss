export interface AudioTrackInfo {
  audioIndex: number;
  lang: string;
  codec: string;
  title?: string;
}

export interface SubtitleTrackInfo {
  subIndex: number;
  lang: string;
  codec: string;
  title?: string;
  isTextSubtitle: boolean;
  mkvTrackNumber?: number;
}

export interface ProbedMediaTracks {
  audioTracks: AudioTrackInfo[];
  subtitleTracks: SubtitleTrackInfo[];
  timestampScale?: number;
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

interface FFmpegFSInstance {
  on: {
    (event: "log", cb: (data: { type: string; message: string }) => void): void;
    (
      event: "progress",
      cb: (data: { progress: number; time: number }) => void
    ): void;
  };
  off: {
    (event: "log", cb: (data: { type: string; message: string }) => void): void;
    (
      event: "progress",
      cb: (data: { progress: number; time: number }) => void
    ): void;
  };
  load: (config: { coreURL: string; wasmURL: string }) => Promise<void>;
  createDir: (path: string) => Promise<void>;
  mount: (
    fsType: string,
    options: { files: File[] },
    mountPoint: string
  ) => Promise<void>;
  unmount: (mountPoint: string) => Promise<void>;
  exec: (args: string[]) => Promise<number>;
  readFile: (path: string) => Promise<Uint8Array | string>;
  deleteFile: (path: string) => Promise<void>;
  terminate: () => void;
}

interface FFmpegWASMGlobal {
  FFmpeg: new () => FFmpegFSInstance;
}

const MOUNT_DIR = "/workerfs";
const TEXT_SUBTITLE_CODECS = new Set([
  "subrip",
  "srt",
  "ass",
  "ssa",
  "webvtt",
  "mov_text",
  "text",
]);

const CHROME_NATIVE_AUDIO_CODECS = new Set([
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
]);

let singletonFFmpeg: FFmpegFSInstance | null = null;
let loadPromise: Promise<FFmpegFSInstance> | null = null;
let mountedFileKey: string | null = null;
let opQueue: Promise<unknown> = Promise.resolve();
let jobGeneration = 0;

export function cancelAndResetMediaTracks(): void {
  jobGeneration += 1;
  const instance = singletonFFmpeg;
  singletonFFmpeg = null;
  loadPromise = null;
  mountedFileKey = null;
  opQueue = Promise.resolve();

  if (instance) {
    try {
      instance.terminate();
    } catch {
      // Ignore terminate errors
    }
  }
}

function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = opQueue.then(fn, fn);
  opQueue = next.catch(() => {});
  return next;
}

async function loadFFmpegScript(): Promise<FFmpegWASMGlobal> {
  if (typeof window === "undefined") {
    throw new Error("Window unavailable");
  }
  const win = window as unknown as { FFmpegWASM?: FFmpegWASMGlobal };
  if (win.FFmpegWASM?.FFmpeg) {
    return win.FFmpegWASM;
  }

  return new Promise<FFmpegWASMGlobal>((resolve, reject) => {
    const existing = document.querySelector('script[src="/ffmpeg/ffmpeg.js"]');
    if (existing) {
      const check = () => {
        if (win.FFmpegWASM?.FFmpeg) resolve(win.FFmpegWASM);
        else setTimeout(check, 50);
      };
      check();
      return;
    }

    const script = document.createElement("script");
    script.src = "/ffmpeg/ffmpeg.js";
    script.async = true;
    script.onload = () => {
      if (win.FFmpegWASM?.FFmpeg) {
        resolve(win.FFmpegWASM);
      } else {
        reject(new Error("FFmpegWASM failed to initialize"));
      }
    };
    script.onerror = () => reject(new Error("Failed to load /ffmpeg/ffmpeg.js"));
    document.head.appendChild(script);
  });
}

async function getFFmpegSingleton(): Promise<FFmpegFSInstance> {
  if (singletonFFmpeg) return singletonFFmpeg;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
      loadFFmpegScript(),
      import("@ffmpeg/util"),
    ]);

    const ffmpeg = new FFmpeg();
    const baseURL = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd";
    await ffmpeg.load({
      coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, "application/wasm"),
    });

    singletonFFmpeg = ffmpeg;
    return ffmpeg;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw err;
  }
}

async function ensureMounted(file: File): Promise<{
  ffmpeg: FFmpegFSInstance;
  inputPath: string;
}> {
  const ffmpeg = await getFFmpegSingleton();
  const fileKey = `${file.name}:${file.size}:${file.lastModified}`;

  if (mountedFileKey !== fileKey) {
    try {
      await ffmpeg.unmount(MOUNT_DIR);
    } catch {
      // Not mounted yet
    }
    try {
      await ffmpeg.createDir(MOUNT_DIR);
    } catch {
      // Directory already exists
    }
    await ffmpeg.mount("WORKERFS", { files: [file] }, MOUNT_DIR);
    mountedFileKey = fileKey;
  }

  return { ffmpeg, inputPath: `${MOUNT_DIR}/${file.name}` };
}

export async function unmountMediaWorker(): Promise<void> {
  return enqueueOp(async () => {
    if (!singletonFFmpeg || !mountedFileKey) return;
    try {
      await singletonFFmpeg.unmount(MOUNT_DIR);
    } catch {
      // Ignore unmount errors
    } finally {
      mountedFileKey = null;
    }
  });
}

function parseFFmpegLogs(lines: string[]): ProbedMediaTracks {
  const audioTracks: AudioTrackInfo[] = [];
  const subtitleTracks: SubtitleTrackInfo[] = [];

  let lastStreamKind: "audio" | "subtitle" | null = null;
  let audioCounter = 0;
  let subCounter = 0;

  const streamRegex =
    /Stream #\d+:\d+(?:\(([^)]+)\))?.*?: (Audio|Subtitle): ([^,\s(]+)/i;
  const titleRegex = /^\s+title\s*:\s*(.+)$/i;

  for (const line of lines) {
    const streamMatch = line.match(streamRegex);
    if (streamMatch) {
      const lang = (streamMatch[1] || "und").toLowerCase();
      const kind = streamMatch[2].toLowerCase();
      const codec = streamMatch[3].toLowerCase();

      if (kind === "audio") {
        audioTracks.push({
          audioIndex: audioCounter++,
          lang,
          codec,
        });
        lastStreamKind = "audio";
      } else if (kind === "subtitle") {
        subtitleTracks.push({
          subIndex: subCounter++,
          lang,
          codec,
          isTextSubtitle: TEXT_SUBTITLE_CODECS.has(codec),
        });
        lastStreamKind = "subtitle";
      } else {
        lastStreamKind = null;
      }
      continue;
    }

    if (lastStreamKind) {
      const titleMatch = line.match(titleRegex);
      if (titleMatch) {
        const title = titleMatch[1].trim();
        if (lastStreamKind === "audio" && audioTracks.length > 0) {
          audioTracks[audioTracks.length - 1].title = title;
        } else if (lastStreamKind === "subtitle" && subtitleTracks.length > 0) {
          subtitleTracks[subtitleTracks.length - 1].title = title;
        }
        continue;
      }

      // Reset current stream context once we hit a non-indented line
      if (/^\S/.test(line)) {
        lastStreamKind = null;
      }
    }
  }

  return { audioTracks, subtitleTracks };
}

export async function probeMediaTracks(file: File): Promise<ProbedMediaTracks> {
  const currentGen = jobGeneration;

  // Fast pure-JS Matroska probe for .mkv / .webm (< 50ms, no FFmpeg boot)
  try {
    const { probeMkvTracks } = await import("@/lib/mkvParser");
    const mkvResult = await probeMkvTracks(file);
    if (currentGen !== jobGeneration) {
      throw new Error("Media probe cancelled");
    }
    if (
      mkvResult &&
      (mkvResult.audioTracks.length > 0 || mkvResult.subtitleTracks.length > 0)
    ) {
      return mkvResult;
    }
  } catch (err) {
    if (currentGen !== jobGeneration) throw err;
    // Fall back to FFmpeg probe
  }

  return enqueueOp(async () => {
    if (currentGen !== jobGeneration) {
      throw new Error("Media probe cancelled");
    }
    const { ffmpeg, inputPath } = await ensureMounted(file);
    if (currentGen !== jobGeneration) {
      throw new Error("Media probe cancelled");
    }
    const logs: string[] = [];
    const onLog = ({ message }: { type: string; message: string }) => {
      if (currentGen !== jobGeneration) return;
      logs.push(message);
    };

    ffmpeg.on("log", onLog);
    try {
      await ffmpeg.exec([
        "-analyzeduration",
        "2000000",
        "-probesize",
        "2000000",
        "-i",
        inputPath,
      ]);
    } catch {
      // Expected non-zero exit when no output file is provided
    } finally {
      try {
        ffmpeg.off("log", onLog);
      } catch {
        // Ignore if terminated
      }
    }

    if (currentGen !== jobGeneration) {
      throw new Error("Media probe cancelled");
    }
    return parseFFmpegLogs(logs);
  });
}

async function transcodeAudioToAac(
  ffmpeg: FFmpegFSInstance,
  inputPath: string,
  audioIndex: number,
  outName: string,
  currentGen: number
): Promise<void> {
  const recentLogs: string[] = [];
  const onLog = ({ message }: { type: string; message: string }) => {
    if (currentGen !== jobGeneration) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    recentLogs.push(trimmed);
    if (recentLogs.length > 8) {
      recentLogs.shift();
    }
  };

  ffmpeg.on("log", onLog);
  try {
    let code = await ffmpeg.exec([
      "-i",
      inputPath,
      "-vn",
      "-sn",
      "-map",
      `0:a:${audioIndex}`,
      "-ac",
      "2",
      "-ar",
      "44100",
      "-c:a",
      "aac",
      "-aac_coder",
      "fast",
      "-b:a",
      "128k",
      "-y",
      outName,
    ]);
    if (currentGen !== jobGeneration) {
      throw new Error("Audio conversion cancelled");
    }

    if (code !== 0) {
      // Retry with minimal baseline AAC command
      code = await ffmpeg.exec([
        "-i",
        inputPath,
        "-vn",
        "-sn",
        "-map",
        `0:a:${audioIndex}`,
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-y",
        outName,
      ]);
      if (currentGen !== jobGeneration) {
        throw new Error("Audio conversion cancelled");
      }
    }

    if (code !== 0) {
      const detail = recentLogs[recentLogs.length - 1];
      throw new Error(
        `FFmpeg audio conversion failed (code ${code})${
          detail ? `: ${detail}` : ""
        }`
      );
    }
  } finally {
    try {
      ffmpeg.off("log", onLog);
    } catch {
      // Ignore if terminated
    }
  }
}

export async function extractAudioTrack(
  file: File,
  audioIndex: number,
  codec: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  const currentGen = jobGeneration;
  return enqueueOp(async () => {
    if (currentGen !== jobGeneration) {
      throw new Error("Audio extraction cancelled");
    }
    const { ffmpeg, inputPath } = await ensureMounted(file);
    if (currentGen !== jobGeneration) {
      throw new Error("Audio extraction cancelled");
    }
    const normalizedCodec = codec.toLowerCase();
    const isNative = CHROME_NATIVE_AUDIO_CODECS.has(normalizedCodec);

    const copyExt =
      normalizedCodec === "opus" || normalizedCodec === "vorbis"
        ? "webm"
        : normalizedCodec === "mp3"
        ? "mp3"
        : normalizedCodec === "flac"
        ? "flac"
        : "m4a";
    const copyMime =
      copyExt === "webm"
        ? "audio/webm"
        : copyExt === "mp3"
        ? "audio/mpeg"
        : copyExt === "flac"
        ? "audio/flac"
        : "audio/mp4";

    const tryReadBlobUrl = async (outName: string, mime: string) => {
      if (currentGen !== jobGeneration) {
        throw new Error("Audio extraction cancelled");
      }
      const data = await ffmpeg.readFile(outName);
      try {
        await ffmpeg.deleteFile(outName);
      } catch {
        // Ignore cleanup error
      }
      if (currentGen !== jobGeneration) {
        throw new Error("Audio extraction cancelled");
      }
      const bytes =
        data instanceof Uint8Array
          ? new Uint8Array(data)
          : new TextEncoder().encode(String(data));
      if (bytes.byteLength === 0) {
        throw new Error("Extracted audio was empty");
      }
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    };

    const handleProgress = ({ progress }: { progress: number }) => {
      if (currentGen !== jobGeneration) return;
      if (!onProgress || !Number.isFinite(progress)) return;
      const pct = Math.min(100, Math.max(0, Math.round(progress * 100)));
      onProgress(pct);
    };

    if (onProgress) {
      ffmpeg.on("progress", handleProgress);
    }

    try {
      if (isNative) {
        const copyOut = `track_${audioIndex}.${copyExt}`;
        try {
          const code = await ffmpeg.exec([
            "-i",
            inputPath,
            "-vn",
            "-sn",
            "-map",
            `0:a:${audioIndex}`,
            "-c:a",
            "copy",
            "-y",
            copyOut,
          ]);
          if (currentGen !== jobGeneration) {
            throw new Error("Audio extraction cancelled");
          }
          if (code === 0) {
            return await tryReadBlobUrl(copyOut, copyMime);
          }
        } catch (err) {
          if (currentGen !== jobGeneration) throw err;
          // Fall through to AAC transcode
        }
        try {
          await ffmpeg.deleteFile(copyOut);
        } catch {
          // Ignore
        }
      }

      if (currentGen !== jobGeneration) {
        throw new Error("Audio extraction cancelled");
      }
      const aacOut = `track_${audioIndex}.m4a`;
      await transcodeAudioToAac(
        ffmpeg,
        inputPath,
        audioIndex,
        aacOut,
        currentGen
      );
      return await tryReadBlobUrl(aacOut, "audio/mp4");
    } finally {
      if (onProgress) {
        try {
          ffmpeg.off("progress", handleProgress);
        } catch {
          // Ignore if terminated
        }
      }
    }
  });
}

export async function repairAudioTrack(
  file: File,
  audioIndex: number,
  onProgress?: (pct: number) => void
): Promise<string> {
  const currentGen = jobGeneration;
  return enqueueOp(async () => {
    if (currentGen !== jobGeneration) {
      throw new Error("Audio repair cancelled");
    }
    const { ffmpeg, inputPath } = await ensureMounted(file);
    if (currentGen !== jobGeneration) {
      throw new Error("Audio repair cancelled");
    }
    const outName = "repaired-audio.m4a";

    const handleProgress = ({ progress }: { progress: number }) => {
      if (currentGen !== jobGeneration) return;
      if (!onProgress || !Number.isFinite(progress)) return;
      const pct = Math.min(100, Math.max(0, Math.round(progress * 100)));
      onProgress(pct);
    };

    if (onProgress) {
      ffmpeg.on("progress", handleProgress);
    }

    try {
      await transcodeAudioToAac(
        ffmpeg,
        inputPath,
        audioIndex,
        outName,
        currentGen
      );

      const data = await ffmpeg.readFile(outName);
      if (currentGen !== jobGeneration) {
        throw new Error("Audio repair cancelled");
      }
      const bytes =
        data instanceof Uint8Array
          ? new Uint8Array(data)
          : new TextEncoder().encode(String(data));
      if (bytes.byteLength === 0) {
        throw new Error("Repaired audio was empty");
      }
      onProgress?.(100);
      return URL.createObjectURL(new Blob([bytes], { type: "audio/mp4" }));
    } finally {
      if (onProgress) {
        try {
          ffmpeg.off("progress", handleProgress);
        } catch {
          // Ignore if terminated
        }
      }
      try {
        await ffmpeg.deleteFile(outName);
      } catch {
        // Ignore cleanup error
      }
    }
  });
}

function parseTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    return (
      Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
    );
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number(cleaned) || 0;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, "") // ASS override tags like {\an8}
    .replace(/<[^>]+>/g, "") // HTML tags like <i>, <font>
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .trim();
}

export function parseSubtitles(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    // Skip WEBVTT / NOTE / STYLE headers
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0])) {
      continue;
    }

    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;

    const timeLine = lines[timeLineIdx];
    const [rawStart, rawEndRest] = timeLine.split("-->");
    if (!rawStart || !rawEndRest) continue;

    const rawEnd = rawEndRest.trim().split(/\s+/)[0];
    const start = parseTimestamp(rawStart);
    const end = parseTimestamp(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      continue;
    }

    const text = cleanCueText(lines.slice(timeLineIdx + 1).join("\n"));
    if (text) {
      cues.push({ start, end, text });
    }
  }

  return cues.sort((a, b) => a.start - b.start);
}

export async function extractSubtitleTrack(
  file: File,
  subTrack: SubtitleTrackInfo,
  timestampScale = 1_000_000,
  signal?: AbortSignal
): Promise<SubtitleCue[]> {
  if (!subTrack.isTextSubtitle) {
    throw new Error(
      "Image-based subtitle tracks (PGS / VobSub) are not supported."
    );
  }
  if (signal?.aborted) {
    throw new DOMException("Subtitle extraction aborted", "AbortError");
  }
  if (subTrack.mkvTrackNumber) {
    try {
      const { extractMkvSubtitles } = await import("@/lib/mkvParser");
      const cues = await extractMkvSubtitles(
        file,
        subTrack.mkvTrackNumber,
        subTrack.codec,
        timestampScale,
        signal
      );
      if (cues.length > 0) {
        return cues;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      // Fall back to FFmpeg subtitle extraction
    }
  }
  if (signal?.aborted) {
    throw new DOMException("Subtitle extraction aborted", "AbortError");
  }
  return extractEmbeddedSubtitle(file, subTrack.subIndex);
}

export async function extractEmbeddedSubtitle(
  file: File,
  subIndex: number
): Promise<SubtitleCue[]> {
  return enqueueOp(async () => {
    const { ffmpeg, inputPath } = await ensureMounted(file);
    const outName = `sub_${subIndex}.vtt`;
    const code = await ffmpeg.exec([
      "-i",
      inputPath,
      "-vn",
      "-an",
      "-map",
      `0:s:${subIndex}`,
      "-f",
      "webvtt",
      "-y",
      outName,
    ]);
    if (code !== 0) {
      throw new Error(`Subtitle extraction failed with code ${code}`);
    }

    const data = await ffmpeg.readFile(outName);
    try {
      await ffmpeg.deleteFile(outName);
    } catch {
      // Ignore cleanup error
    }

    const text =
      typeof data === "string"
        ? data
        : new TextDecoder("utf-8").decode(data);
    return parseSubtitles(text);
  });
}

const LANG_NAMES: Record<string, string> = {
  eng: "English",
  en: "English",
  hin: "Hindi",
  hi: "Hindi",
  jpn: "Japanese",
  ja: "Japanese",
  ben: "Bengali",
  bn: "Bengali",
  spa: "Spanish",
  es: "Spanish",
  fre: "French",
  fra: "French",
  fr: "French",
  ger: "German",
  deu: "German",
  de: "German",
  kor: "Korean",
  ko: "Korean",
  chi: "Chinese",
  zho: "Chinese",
  zh: "Chinese",
  ara: "Arabic",
  ar: "Arabic",
  und: "Default",
};

export function formatTrackLanguage(lang: string): string {
  const key = lang.toLowerCase();
  return LANG_NAMES[key] ?? lang.toUpperCase();
}
