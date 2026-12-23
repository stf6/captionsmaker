// Lightweight pure-JS video codec inspector (reads only small head/tail byte slices)
// Identifies H.264 (avc1), HEVC/H.265 (hvc1/hev1), AV1 (av01), VP9 (vp09), VP8 (vp08), MPEG-4 (mp4v)
// without loading the whole file into memory.

function findAsciiTag(bytes, tags) {
  const len = bytes.length;
  for (let i = 0; i < len - 4; i++) {
    const b0 = bytes[i];
    for (let t = 0; t < tags.length; t++) {
      const tag = tags[t];
      if (
        b0 === tag.codes[0] &&
        bytes[i + 1] === tag.codes[1] &&
        bytes[i + 2] === tag.codes[2] &&
        bytes[i + 3] === tag.codes[3]
      ) {
        return tag;
      }
    }
  }
  return null;
}

const CODEC_SIGNATURES = [
  { id: 'avc1', label: 'H.264', mime: 'video/mp4; codecs="avc1.42E01E"', codes: [0x61, 0x76, 0x63, 0x31] },
  { id: 'avc3', label: 'H.264', mime: 'video/mp4; codecs="avc1.42E01E"', codes: [0x61, 0x76, 0x63, 0x33] },
  { id: 'hvc1', label: 'HEVC/H.265', mime: 'video/mp4; codecs="hvc1.1.6.L93.B0"', codes: [0x68, 0x76, 0x63, 0x31] },
  { id: 'hev1', label: 'HEVC/H.265', mime: 'video/mp4; codecs="hev1.1.6.L93.B0"', codes: [0x68, 0x65, 0x76, 0x31] },
  { id: 'av01', label: 'AV1', mime: 'video/mp4; codecs="av01.0.04M.08"', codes: [0x61, 0x76, 0x30, 0x31] },
  { id: 'vp09', label: 'VP9', mime: 'video/webm; codecs="vp9"', codes: [0x76, 0x70, 0x30, 0x39] },
  { id: 'V_VP9', label: 'VP9', mime: 'video/webm; codecs="vp9"', codes: [0x56, 0x5f, 0x56, 0x50] },
  { id: 'mp4v', label: 'MPEG-4', mime: 'video/mp4; codecs="mp4v.20.8"', codes: [0x6d, 0x70, 0x34, 0x76] },
];

async function readSlice(file, start, end) {
  const s = Math.max(0, Math.min(file.size, start));
  const e = Math.max(s, Math.min(file.size, end));
  if (e <= s) return new Uint8Array(0);
  const buf = await file.slice(s, e).arrayBuffer();
  return new Uint8Array(buf);
}

export async function inspectVideoFile(file) {
  const sizeMB = Number((file.size / (1024 * 1024)).toFixed(1));
  const result = {
    sizeMB,
    codec: 'Unknown',
    codecId: '',
    browserSupport: 'unknown',
    isHdrLike: false,
  };

  try {
    // Check first 512KB (faststart MP4 / WebM) and last 512KB (non-faststart MP4 with moov at end)
    const sliceSize = 512 * 1024;
    const head = await readSlice(file, 0, Math.min(file.size, sliceSize));
    let match = findAsciiTag(head, CODEC_SIGNATURES);

    // Check for HDR markers (colr/nclx/dvcC/dvvC)
    const hdrTags = [
      { id: 'dvcC', codes: [0x64, 0x76, 0x63, 0x43] },
      { id: 'dvvC', codes: [0x64, 0x76, 0x76, 0x43] },
    ];
    if (findAsciiTag(head, hdrTags)) {
      result.isHdrLike = true;
    }

    if (!match && file.size > sliceSize) {
      const tail = await readSlice(file, file.size - sliceSize, file.size);
      match = findAsciiTag(tail, CODEC_SIGNATURES);
      if (!result.isHdrLike && findAsciiTag(tail, hdrTags)) {
        result.isHdrLike = true;
      }
    }

    if (match) {
      result.codec = match.label;
      result.codecId = match.id;
      const testVid = document.createElement('video');
      const canPlay = testVid.canPlayType(match.mime);
      result.browserSupport = canPlay || 'no';
    }
  } catch {
    // non-fatal diagnostic helper
  }

  return result;
}
