import type {
  AudioTrackInfo,
  ProbedMediaTracks,
  SubtitleCue,
  SubtitleTrackInfo,
} from "@/lib/mediaTracks";

const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_CODEC_ID = 0x86;
const ID_LANGUAGE = 0x22b59c;
const ID_LANGUAGE_BCP47 = 0x22b59d;
const ID_NAME = 0x536e;

const ID_CLUSTER = 0x1f43b675;
const ID_CLUSTER_TIMESTAMP = 0xe7;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_BLOCK_DURATION = 0x9b;
const ID_SIMPLE_BLOCK = 0xa3;

const PROBE_BYTES = 8 * 1024 * 1024; // 8 MB
const TAIL_PROBE_BYTES = 4 * 1024 * 1024; // 4 MB
const CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB
const YIELD_EVERY_BYTES = 128 * 1024 * 1024; // 128 MB

const MKV_CODEC_MAP: Record<string, string> = {
  A_AAC: "aac",
  "A_AAC/MPEG2/LC": "aac",
  "A_AAC/MPEG4/LC": "aac",
  "A_AAC/MPEG4/LC/SBR": "aac",
  A_AC3: "ac3",
  A_EAC3: "eac3",
  A_DTS: "dts",
  "A_DTS/EXPRESS": "dts",
  "A_DTS/LOSSLESS": "dts",
  A_OPUS: "opus",
  A_VORBIS: "vorbis",
  "A_MPEG/L3": "mp3",
  "A_MPEG/L2": "mp2",
  A_FLAC: "flac",
  A_TRUEHD: "truehd",
  A_MLP: "mlp",
  "S_TEXT/UTF8": "subrip",
  "S_TEXT/ASCII": "subrip",
  "S_TEXT/ASS": "ass",
  "S_TEXT/SSA": "ssa",
  "S_TEXT/WEBVTT": "webvtt",
  "S_HDMV/PGS": "hdmv_pgs_subtitle",
  S_VOBSUB: "dvd_subtitle",
};

const TEXT_SUBTITLE_CODECS = new Set([
  "subrip",
  "ass",
  "ssa",
  "webvtt",
  "mov_text",
  "text",
]);

function mapMkvCodec(codecId: string): string {
  const upper = codecId.toUpperCase();
  if (MKV_CODEC_MAP[upper]) return MKV_CODEC_MAP[upper];
  if (upper.startsWith("A_AAC")) return "aac";
  if (upper.startsWith("A_DTS")) return "dts";
  if (upper.startsWith("A_PCM")) return "pcm_s16le";
  return codecId.toLowerCase();
}

function readElementId(
  buf: Uint8Array,
  pos: number
): { id: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 4 || pos + length > buf.length) return null;

  let id = 0;
  for (let i = 0; i < length; i++) {
    id = id * 256 + buf[pos + i];
  }
  return { id: id >>> 0, length };
}

function readVintValue(
  buf: Uint8Array,
  pos: number
): { value: number; length: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || pos + length > buf.length) return null;

  const firstVal = first & (mask - 1);
  let value = firstVal;
  let allOnes = firstVal === mask - 1;

  for (let i = 1; i < length; i++) {
    const b = buf[pos + i];
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }

  return { value: allOnes ? -1 : value, length };
}

function readUint(buf: Uint8Array, pos: number, size: number): number {
  let val = 0;
  for (let i = 0; i < size; i++) {
    val = val * 256 + buf[pos + i];
  }
  return val;
}

const utf8Decoder = new TextDecoder("utf-8");

function readString(buf: Uint8Array, pos: number, size: number): string {
  return utf8Decoder
    .decode(buf.subarray(pos, pos + size))
    .replace(/\0+$/g, "")
    .trim();
}

export async function probeMkvTracks(
  file: File
): Promise<(ProbedMediaTracks & { timestampScale: number }) | null> {
  const isNamedMkv = /\.(mkv|webm)$/i.test(file.name);
  const headLen = Math.min(file.size, PROBE_BYTES);
  if (headLen < 4) return null;

  const buf = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
  if (
    buf[0] !== 0x1a ||
    buf[1] !== 0x45 ||
    buf[2] !== 0xdf ||
    buf[3] !== 0xa3
  ) {
    if (!isNamedMkv) return null;
    return null;
  }

  let timestampScale = 1_000_000;
  const audioTracks: AudioTrackInfo[] = [];
  const subtitleTracks: SubtitleTrackInfo[] = [];
  let audioCounter = 0;
  let subCounter = 0;

  let pos = 0;
  let foundTracks = false;

  while (pos < buf.length) {
    const idRes = readElementId(buf, pos);
    if (!idRes) break;
    const sizeRes = readVintValue(buf, pos + idRes.length);
    if (!sizeRes) break;

    const dataStart = pos + idRes.length + sizeRes.length;
    const dataEnd =
      sizeRes.value === -1
        ? buf.length
        : Math.min(buf.length, dataStart + sizeRes.value);

    if (idRes.id === ID_SEGMENT) {
      let segPos = dataStart;
      while (segPos < dataEnd) {
        const segId = readElementId(buf, segPos);
        if (!segId) break;
        const segSize = readVintValue(buf, segPos + segId.length);
        if (!segSize) break;

        const childStart = segPos + segId.length + segSize.length;
        const childEnd =
          segSize.value === -1
            ? dataEnd
            : Math.min(dataEnd, childStart + segSize.value);

        if (segId.id === ID_INFO) {
          let infoPos = childStart;
          while (infoPos < childEnd) {
            const iId = readElementId(buf, infoPos);
            if (!iId) break;
            const iSize = readVintValue(buf, infoPos + iId.length);
            if (!iSize || iSize.value < 0) break;
            const iStart = infoPos + iId.length + iSize.length;
            const iEnd = Math.min(childEnd, iStart + iSize.value);
            if (iId.id === ID_TIMESTAMP_SCALE && iSize.value <= 8) {
              timestampScale = readUint(buf, iStart, iEnd - iStart) || 1_000_000;
            }
            infoPos = iEnd;
          }
        } else if (segId.id === ID_TRACKS) {
          foundTracks = true;
          let trkPos = childStart;
          while (trkPos < childEnd) {
            const tId = readElementId(buf, trkPos);
            if (!tId) break;
            const tSize = readVintValue(buf, trkPos + tId.length);
            if (!tSize || tSize.value < 0) break;
            const tStart = trkPos + tId.length + tSize.length;
            const tEnd = Math.min(childEnd, tStart + tSize.value);

            if (tId.id === ID_TRACK_ENTRY) {
              let entryPos = tStart;
              let trackNumber = 0;
              let trackType = 0;
              let codecId = "";
              let lang = "und";
              let title: string | undefined;

              while (entryPos < tEnd) {
                const eId = readElementId(buf, entryPos);
                if (!eId) break;
                const eSize = readVintValue(buf, entryPos + eId.length);
                if (!eSize || eSize.value < 0) break;
                const eStart = entryPos + eId.length + eSize.length;
                const eEnd = Math.min(tEnd, eStart + eSize.value);
                const len = eEnd - eStart;

                if (eId.id === ID_TRACK_NUMBER && len <= 4) {
                  trackNumber = readUint(buf, eStart, len);
                } else if (eId.id === ID_TRACK_TYPE && len <= 4) {
                  trackType = readUint(buf, eStart, len);
                } else if (eId.id === ID_CODEC_ID) {
                  codecId = readString(buf, eStart, len);
                } else if (
                  (eId.id === ID_LANGUAGE || eId.id === ID_LANGUAGE_BCP47) &&
                  len > 0
                ) {
                  const parsedLang = readString(buf, eStart, len).toLowerCase();
                  if (parsedLang) lang = parsedLang;
                } else if (eId.id === ID_NAME && len > 0) {
                  title = readString(buf, eStart, len) || undefined;
                }
                entryPos = eEnd;
              }

              const codec = mapMkvCodec(codecId);
              if (trackType === 2 && trackNumber > 0) {
                audioTracks.push({
                  audioIndex: audioCounter++,
                  lang,
                  codec,
                  ...(title ? { title } : {}),
                });
              } else if (trackType === 17 && trackNumber > 0) {
                subtitleTracks.push({
                  subIndex: subCounter++,
                  lang,
                  codec,
                  isTextSubtitle: TEXT_SUBTITLE_CODECS.has(codec),
                  mkvTrackNumber: trackNumber,
                  ...(title ? { title } : {}),
                });
              }
            }

            trkPos = tEnd;
          }
        } else if (segId.id === ID_CLUSTER && foundTracks) {
          break;
        }

        if (segSize.value === -1) break;
        segPos = segStartPosAdvance(segStartPosSafe(childStart, segSize.value), dataEnd);
      }
      break;
    }

    if (sizeRes.value === -1) break;
    pos = dataEnd;
  }

  if (!foundTracks && file.size > PROBE_BYTES) {
    const tailStart = Math.max(PROBE_BYTES, file.size - TAIL_PROBE_BYTES);
    const tailBuf = new Uint8Array(
      await file.slice(tailStart, file.size).arrayBuffer()
    );
    // Scan tail buffer for Top-Level Info (0x1549A966) or Tracks (0x1654AE6B)
    for (let i = 0; i + 6 < tailBuf.length; i++) {
      if (
        tailBuf[i] === 0x15 &&
        tailBuf[i + 1] === 0x49 &&
        tailBuf[i + 2] === 0xa9 &&
        tailBuf[i + 3] === 0x66
      ) {
        const iSize = readVintValue(tailBuf, i + 4);
        if (iSize && iSize.value > 0 && iSize.value < 1024 * 1024) {
          let infoPos = i + 4 + iSize.length;
          const infoEnd = Math.min(tailBuf.length, infoPos + iSize.value);
          while (infoPos < infoEnd) {
            const subId = readElementId(tailBuf, infoPos);
            if (!subId) break;
            const subSize = readVintValue(tailBuf, infoPos + subId.length);
            if (!subSize || subSize.value < 0) break;
            const sStart = infoPos + subId.length + subSize.length;
            const sEnd = Math.min(infoEnd, sStart + subSize.value);
            if (subId.id === ID_TIMESTAMP_SCALE && subSize.value <= 8) {
              timestampScale =
                readUint(tailBuf, sStart, sEnd - sStart) || 1_000_000;
            }
            infoPos = sEnd;
          }
        }
      } else if (
        tailBuf[i] === 0x16 &&
        tailBuf[i + 1] === 0x54 &&
        tailBuf[i + 2] === 0xae &&
        tailBuf[i + 3] === 0x6b
      ) {
        const tSize = readVintValue(tailBuf, i + 4);
        if (tSize && tSize.value > 0 && tSize.value < TAIL_PROBE_BYTES) {
          let trkPos = i + 4 + tSize.length;
          const trkEnd = Math.min(tailBuf.length, trkPos + tSize.value);
          while (trkPos < trkEnd) {
            const tId = readElementId(tailBuf, trkPos);
            if (!tId) break;
            const entrySize = readVintValue(tailBuf, trkPos + tId.length);
            if (!entrySize || entrySize.value < 0) break;
            const tStart = trkPos + tId.length + entrySize.length;
            const tEnd = Math.min(trkEnd, tStart + entrySize.value);
            if (tId.id === ID_TRACK_ENTRY) {
              let entryPos = tStart;
              let trackNumber = 0;
              let trackType = 0;
              let codecId = "";
              let lang = "und";
              let title: string | undefined;

              while (entryPos < tEnd) {
                const eId = readElementId(tailBuf, entryPos);
                if (!eId) break;
                const eSize = readVintValue(tailBuf, entryPos + eId.length);
                if (!eSize || eSize.value < 0) break;
                const eStart = entryPos + eId.length + eSize.length;
                const eEnd = Math.min(tEnd, eStart + eSize.value);
                const len = eEnd - eStart;

                if (eId.id === ID_TRACK_NUMBER && len <= 4) {
                  trackNumber = readUint(tailBuf, eStart, len);
                } else if (eId.id === ID_TRACK_TYPE && len <= 4) {
                  trackType = readUint(tailBuf, eStart, len);
                } else if (eId.id === ID_CODEC_ID) {
                  codecId = readString(tailBuf, eStart, len);
                } else if (
                  (eId.id === ID_LANGUAGE || eId.id === ID_LANGUAGE_BCP47) &&
                  len > 0
                ) {
                  const parsedLang = readString(
                    tailBuf,
                    eStart,
                    len
                  ).toLowerCase();
                  if (parsedLang) lang = parsedLang;
                } else if (eId.id === ID_NAME && len > 0) {
                  title = readString(tailBuf, eStart, len) || undefined;
                }
                entryPos = eEnd;
              }

              const codec = mapMkvCodec(codecId);
              if (trackType === 2 && trackNumber > 0) {
                audioTracks.push({
                  audioIndex: audioCounter++,
                  lang,
                  codec,
                  ...(title ? { title } : {}),
                });
              } else if (trackType === 17 && trackNumber > 0) {
                subtitleTracks.push({
                  subIndex: subCounter++,
                  lang,
                  codec,
                  isTextSubtitle: TEXT_SUBTITLE_CODECS.has(codec),
                  mkvTrackNumber: trackNumber,
                  ...(title ? { title } : {}),
                });
              }
            }
            trkPos = tEnd;
          }
          if (audioTracks.length > 0 || subtitleTracks.length > 0) {
            foundTracks = true;
            break;
          }
        }
      }
    }
  }

  if (!foundTracks && audioTracks.length === 0 && subtitleTracks.length === 0) {
    return null;
  }

  return {
    audioTracks,
    subtitleTracks,
    timestampScale,
  };
}

function segStartPosSafe(childStart: number, size: number): number {
  return childStart + size;
}

function segStartPosAdvance(nextPos: number, limit: number): number {
  return Math.min(limit, nextPos);
}

function cleanMkvSubtitleText(raw: string, codec: string): string {
  let text = raw;
  if (codec === "ass" || codec === "ssa") {
    // MKV ASS/SSA block: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
    let commaCount = 0;
    let idx = 0;
    for (; idx < text.length; idx++) {
      if (text.charCodeAt(idx) === 44) {
        commaCount += 1;
        if (commaCount === 8) {
          idx += 1;
          break;
        }
      }
    }
    if (commaCount >= 8) {
      text = text.slice(idx);
    }
  }

  return text
    .replace(/\\N/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<[^>]+>/g, "")
    .trim();
}

export async function extractMkvSubtitles(
  file: File,
  targetTrackNumber: number,
  codec: string,
  timestampScale = 1_000_000,
  signal?: AbortSignal
): Promise<SubtitleCue[]> {
  const cues: SubtitleCue[] = [];
  let buf = new Uint8Array(0);
  let bufStart = 0;
  let pos = 0;
  let lastYieldAt = 0;

  const absolutePos = () => bufStart + pos;

  const ensureBytes = async (needed: number): Promise<boolean> => {
    if (signal?.aborted) {
      throw new DOMException("Subtitle extraction aborted", "AbortError");
    }
    if (pos + needed <= buf.length) return true;
    const abs = bufStart + pos;
    if (abs >= file.size) return false;
    if (abs - lastYieldAt >= YIELD_EVERY_BYTES) {
      lastYieldAt = abs;
      await new Promise((r) => setTimeout(r, 0));
      if (signal?.aborted) {
        throw new DOMException("Subtitle extraction aborted", "AbortError");
      }
    }
    const end = Math.min(file.size, abs + Math.max(CHUNK_BYTES, needed));
    buf = new Uint8Array(await file.slice(abs, end).arrayBuffer());
    bufStart = abs;
    pos = 0;
    return buf.length >= needed;
  };

  const skipToAbsolute = (targetAbs: number) => {
    if (targetAbs >= bufStart && targetAbs <= bufStart + buf.length) {
      pos = targetAbs - bufStart;
    } else {
      buf = new Uint8Array(0);
      bufStart = targetAbs;
      pos = 0;
    }
  };

  const readHeader = async (): Promise<{
    id: number;
    size: number;
    dataAbs: number;
  } | null> => {
    if (!(await ensureBytes(1))) return null;
    if (buf.length - pos < 16 && bufStart + buf.length < file.size) {
      await ensureBytes(16);
    }
    const idRes = readElementId(buf, pos);
    if (!idRes) return null;
    const sizeRes = readVintValue(buf, pos + idRes.length);
    if (!sizeRes) return null;
    const headerLen = idRes.length + sizeRes.length;
    const dataAbs = bufStart + pos + headerLen;
    pos += headerLen;
    return { id: idRes.id, size: sizeRes.value, dataAbs };
  };

  // Locate Segment
  let segmentEnd = file.size;
  while (absolutePos() < file.size) {
    const hdr = await readHeader();
    if (!hdr) break;
    if (hdr.id === ID_EBML) {
      if (hdr.size < 0) break;
      skipToAbsolute(hdr.dataAbs + hdr.size);
      continue;
    }
    if (hdr.id === ID_SEGMENT) {
      segmentEnd = hdr.size < 0 ? file.size : Math.min(file.size, hdr.dataAbs + hdr.size);
      break;
    }
    if (hdr.size < 0) break;
    skipToAbsolute(hdr.dataAbs + hdr.size);
  }

  // Scan Segment children for Clusters
  while (absolutePos() < segmentEnd) {
    const hdr = await readHeader();
    if (!hdr) break;

    if (hdr.id !== ID_CLUSTER) {
      if (hdr.size < 0) break;
      skipToAbsolute(hdr.dataAbs + hdr.size);
      continue;
    }

    const clusterEnd =
      hdr.size < 0 ? segmentEnd : Math.min(segmentEnd, hdr.dataAbs + hdr.size);
    let clusterTimestamp = 0;

    while (absolutePos() < clusterEnd) {
      const cHdr = await readHeader();
      if (!cHdr) break;

      // Stop if we hit a new top-level Cluster inside an unknown-size Cluster
      if (hdr.size < 0 && cHdr.id === ID_CLUSTER) {
        skipToAbsolute(cHdr.dataAbs - 4);
        break;
      }

      if (cHdr.id === ID_CLUSTER_TIMESTAMP && cHdr.size >= 0 && cHdr.size <= 8) {
        if (await ensureBytes(cHdr.size)) {
          clusterTimestamp = readUint(buf, pos, cHdr.size);
        }
        skipToAbsolute(cHdr.dataAbs + cHdr.size);
        continue;
      }

      if (cHdr.id === ID_SIMPLE_BLOCK && cHdr.size > 4) {
        // Peek only first 16 bytes for trackNumber + 2-byte relTime + 1-byte flags
        const peekLen = Math.min(16, cHdr.size);
        if (await ensureBytes(peekLen)) {
          const trk = readVintValue(buf, pos);
          if (trk && trk.value === targetTrackNumber && cHdr.size > trk.length + 3) {
            if (await ensureBytes(cHdr.size)) {
              const relPos = pos + trk.length;
              const rawRel = (buf[relPos] << 8) | buf[relPos + 1];
              const relTime = (rawRel << 16) >> 16;
              const textStart = relPos + 3;
              const rawText = utf8Decoder.decode(
                buf.subarray(textStart, pos + cHdr.size)
              );
              const text = cleanMkvSubtitleText(rawText, codec);
              if (text) {
                const start = ((clusterTimestamp + relTime) * timestampScale) / 1e9;
                if (start >= 0) {
                  cues.push({ start, end: start + 3.0, text });
                }
              }
            }
          }
        }
        skipToAbsolute(cHdr.dataAbs + cHdr.size);
        continue;
      }

      if (cHdr.id === ID_BLOCK_GROUP && cHdr.size > 0) {
        const bgEnd = Math.min(clusterEnd, cHdr.dataAbs + cHdr.size);
        let matchedText = "";
        let matchedRelTime = 0;
        let hasMatchedBlock = false;
        let durationUnits = 0;

        while (absolutePos() < bgEnd) {
          const bHdr = await readHeader();
          if (!bHdr || bHdr.size < 0) break;

          if (bHdr.id === ID_BLOCK && bHdr.size > 4) {
            const peekLen = Math.min(16, bHdr.size);
            if (await ensureBytes(peekLen)) {
              const trk = readVintValue(buf, pos);
              if (!trk || trk.value !== targetTrackNumber) {
                // Skip entire BlockGroup immediately without copying payload
                break;
              }
              if (bHdr.size > trk.length + 3 && (await ensureBytes(bHdr.size))) {
                const relPos = pos + trk.length;
                const rawRel = (buf[relPos] << 8) | buf[relPos + 1];
                matchedRelTime = (rawRel << 16) >> 16;
                const textStart = relPos + 3;
                const rawText = utf8Decoder.decode(
                  buf.subarray(textStart, pos + bHdr.size)
                );
                matchedText = cleanMkvSubtitleText(rawText, codec);
                hasMatchedBlock = true;
              }
            }
          } else if (
            bHdr.id === ID_BLOCK_DURATION &&
            hasMatchedBlock &&
            bHdr.size <= 8
          ) {
            if (await ensureBytes(bHdr.size)) {
              durationUnits = readUint(buf, pos, bHdr.size);
            }
          }

          skipToAbsolute(bHdr.dataAbs + bHdr.size);
        }

        if (hasMatchedBlock && matchedText) {
          const start =
            ((clusterTimestamp + matchedRelTime) * timestampScale) / 1e9;
          const durSec =
            durationUnits > 0 ? (durationUnits * timestampScale) / 1e9 : 3.0;
          if (start >= 0) {
            cues.push({
              start,
              end: start + Math.max(0.2, durSec),
              text: matchedText,
            });
          }
        }

        skipToAbsolute(bgEnd);
        continue;
      }

      if (cHdr.size < 0) break;
      skipToAbsolute(cHdr.dataAbs + cHdr.size);
    }

    if (hdr.size >= 0) {
      skipToAbsolute(clusterEnd);
    }
  }

  return cues.sort((a, b) => a.start - b.start);
}
