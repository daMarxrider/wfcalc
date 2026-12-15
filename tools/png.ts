/**
 * A small PNG decoder (8-bit RGB / RGBA / grey / palette, non-interlaced), so tools and tests can read
 * images without a dependency. Returns ImageData-shaped RGBA: { width, height, data }.
 */
import { inflateSync } from 'node:zlib';

export interface Rgba { width: number; height: number; data: Uint8ClampedArray }

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PALETTE = 3;

function chunks(file: Buffer): { header: Buffer; idat: Buffer; palette: Buffer | null } {
  if (file.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let header: Buffer | null = null;
  let palette: Buffer | null = null;
  const idat: Buffer[] = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body;
    if (type === 'IDAT') idat.push(body);
    if (type === 'PLTE') palette = body;
    at += 12 + length;
  }
  if (!header) throw new Error('PNG without IHDR');
  return { header, idat: Buffer.concat(idat), palette };
}

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

/** The value a PNG row filter predicts from the left, upper and upper-left bytes. */
function predictor(filter: number, left: number, up: number, corner: number): number {
  switch (filter) {
    case 0: return 0;
    case 1: return left;
    case 2: return up;
    case 3: return (left + up) >> 1;
    case 4: return paeth(left, up, corner);
    default: throw new Error(`PNG filter ${String(filter)}`);
  }
}

/** Undoes the per-row filters; returns the raw pixel rows. */
function unfilter(raw: Buffer, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y ? out[(y - 1) * stride + x] : 0;
      const corner = y && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      out[y * stride + x] = (line[x] + predictor(filter, left, up, corner)) & 0xff;
    }
  }
  return out;
}

export function decodePng(file: Buffer): Rgba {
  const { header, idat, palette } = chunks(file);
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [depth, colour, , , interlace] = header.subarray(8, 13);
  const channels = CHANNELS[colour];
  if (depth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${String(depth)}, colour ${String(colour)}, interlace ${String(interlace)})`);
  if (colour === PALETTE && !palette) throw new Error('palette PNG without PLTE');
  const pixels = unfilter(inflateSync(idat), width, height, channels);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba(pixels.subarray(i * channels, (i + 1) * channels), palette), i * 4);
  return { width, height, data };
}

/** One pixel as [r, g, b, a], from its channels (or its palette entry). */
function rgba(p: Uint8Array, palette: Buffer | null): number[] {
  if (palette) return [palette[p[0] * 3], palette[p[0] * 3 + 1], palette[p[0] * 3 + 2], 255];
  if (p.length <= 2) return [p[0], p[0], p[0], p.length === 2 ? p[1] : 255];
  return [p[0], p[1], p[2], p.length === 4 ? p[3] : 255];
}
