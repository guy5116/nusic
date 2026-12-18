// A QR code for the remote's pairing link (security.md §6, ADR-352): byte mode, error correction
// level M, versions 1–6 (up to 106 bytes, twice the longest pairing link), the mask with the
// lowest penalty. Written from ISO/IEC 18004 instead of adding a dependency (CLAUDE.md rule 8).

/** Error-correction codewords per block and blocks, for level M, by version (index 1–6). */
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4];
export const QR_MAX_VERSION = 6;

/** Data modules in a version: everything but the function patterns and the format bits. */
function rawModules(v: number): number {
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) n -= 25; // one alignment pattern (two positions) up to version 6
  return n;
}
const dataCodewords = (v: number): number =>
  Math.floor(rawModules(v) / 8) - (ECC_PER_BLOCK[v] ?? 0) * (BLOCKS[v] ?? 0);

// GF(256) with the polynomial 0x11D.
function mul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const out = new Array<number>(degree).fill(0);
  out[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      out[j] = mul(out[j] ?? 0, root) ^ (out[j + 1] ?? 0);
    }
    root = mul(root, 2);
  }
  return out;
}

function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const out = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ (out.shift() ?? 0);
    out.push(0);
    divisor.forEach((d, i) => {
      out[i] = (out[i] ?? 0) ^ mul(d, factor);
    });
  }
  return out;
}

/** The codewords of `bytes` in version `v`: data padded, split in blocks, ECC added, interleaved. */
function codewords(bytes: Uint8Array, v: number): number[] {
  const bits: number[] = [];
  const put = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, 8); // the count is 8 bits up to version 9
  for (const b of bytes) put(b, 8);
  const capacity = dataCodewords(v) * 8;
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  const blocks = BLOCKS[v] ?? 1;
  const eccLen = ECC_PER_BLOCK[v] ?? 0;
  const raw = Math.floor(rawModules(v) / 8);
  const shortBlocks = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks);
  const divisor = rsDivisor(eccLen);
  const split: { data: number[]; ecc: number[] }[] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const len = shortLen - eccLen + (i < shortBlocks ? 0 : 1);
    const d = data.slice(k, k + len);
    k += len;
    split.push({ data: d, ecc: rsRemainder(d, divisor) });
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLen - eccLen; i++)
    for (const b of split) if (i < b.data.length) out.push(b.data[i] ?? 0);
  for (let i = 0; i < eccLen; i++) for (const b of split) out.push(b.ecc[i] ?? 0);
  return out;
}

type Grid = boolean[][];

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

/** Format bits for level M and `mask`, BCH-coded and XOR-masked. */
function formatBits(mask: number): number {
  const data = mask; // level M is 0b00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

class Matrix {
  readonly dark: Grid;
  readonly fixed: Grid;
  constructor(readonly size: number) {
    this.dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }
  set(x: number, y: number, dark: boolean): void {
    const row = this.dark[y];
    const f = this.fixed[y];
    if (!row || !f || x < 0 || x >= this.size) return;
    row[x] = dark;
    f[x] = true;
  }
  get(x: number, y: number): boolean {
    return this.dark[y]?.[x] ?? false;
  }
}

function drawFunctions(m: Matrix, v: number): void {
  const s = m.size;
  for (let i = 0; i < s; i++) {
    m.set(6, i, i % 2 === 0);
    m.set(i, 6, i % 2 === 0);
  }
  // Finders with their separators.
  for (const [cx, cy] of [
    [3, 3],
    [s - 4, 3],
    [3, s - 4],
  ] as const)
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        m.set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
  if (v >= 2) {
    const c = s - 7;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++)
        m.set(c + dx, c + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  drawFormat(m, 0); // reserves the format areas; redrawn with the chosen mask
}

function drawFormat(m: Matrix, mask: number): void {
  const bits = formatBits(mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  const s = m.size;
  for (let i = 0; i <= 5; i++) m.set(8, i, bit(i));
  m.set(8, 7, bit(6));
  m.set(8, 8, bit(7));
  m.set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) m.set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) m.set(s - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) m.set(8, s - 15 + i, bit(i));
  m.set(8, s - 8, true); // the dark module
}

function drawData(m: Matrix, data: readonly number[]): void {
  const s = m.size;
  let i = 0;
  for (let right = s - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < s; vert++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? s - 1 - vert : vert;
        if (m.fixed[y]?.[x] || i >= data.length * 8) continue;
        const row = m.dark[y];
        if (row) row[x] = (((data[i >>> 3] ?? 0) >>> (7 - (i & 7))) & 1) !== 0;
        i++;
      }
  }
}

function applyMask(m: Matrix, mask: number): void {
  for (let y = 0; y < m.size; y++)
    for (let x = 0; x < m.size; x++) {
      const row = m.dark[y];
      if (row && !m.fixed[y]?.[x] && maskBit(mask, x, y)) row[x] = !row[x];
    }
}

/** ISO 18004 §7.8.3: runs, 2×2 blocks, finder-like patterns and the dark/light balance. */
function penalty(m: Matrix): number {
  const s = m.size;
  let p = 0;
  const lines: boolean[][] = [];
  for (let y = 0; y < s; y++) lines.push(m.dark[y] ?? []);
  for (let x = 0; x < s; x++) lines.push(Array.from({ length: s }, (_, y) => m.get(x, y)));
  const finder = [true, false, true, true, true, false, true];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= s; i++) {
      if (i < s && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) p += 3 + run - 5;
        run = 1;
      }
    }
    // Outside the symbol is the light quiet zone.
    const light = (k: number): boolean => k < 0 || k >= s || line[k] === false;
    for (let i = 0; i + 7 <= s; i++) {
      if (!finder.every((f, k) => line[i + k] === f)) continue;
      if ([1, 2, 3, 4].every((k) => light(i - k))) p += 40;
      if ([7, 8, 9, 10].every((k) => light(i + k))) p += 40;
    }
  }
  for (let y = 0; y + 1 < s; y++)
    for (let x = 0; x + 1 < s; x++) {
      const c = m.get(x, y);
      if (c === m.get(x + 1, y) && c === m.get(x, y + 1) && c === m.get(x + 1, y + 1)) p += 3;
    }
  let dark = 0;
  for (const row of m.dark) for (const d of row) if (d) dark++;
  p += Math.floor(Math.abs(dark * 20 - s * s * 10) / (s * s)) * 10;
  return p;
}

/**
 * The modules of a QR code holding `text` as UTF-8, row by row (true is dark), without the quiet
 * zone. Throws when the text needs more than version 6.
 */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let v = 1;
  while (v <= QR_MAX_VERSION && 12 + bytes.length * 8 > dataCodewords(v) * 8) v++;
  if (v > QR_MAX_VERSION) throw new Error('QR text too long');
  const data = codewords(bytes, v);
  let best: { p: number; m: Matrix } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const m = new Matrix(17 + 4 * v);
    drawFunctions(m, v);
    drawData(m, data);
    applyMask(m, mask);
    drawFormat(m, mask);
    const p = penalty(m);
    if (!best || p < best.p) best = { p, m };
  }
  return best?.m.dark ?? [];
}
