/* A QR code for a short text, such as a pairing link. Byte mode, error
 * correction level M, versions 1 to 20. Follows ISO/IEC 18004. */

const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];
const MOST = 20;

const raw = (version: number) => {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) { const marks = Math.floor(version / 7) + 2; bits -= (25 * marks - 10) * marks - 55; if (version >= 7) bits -= 36; }
  return bits;
};
const room = (version: number) => Math.floor(raw(version) / 8) - ECC[version] * BLOCKS[version];

/** Multiplication in the field the error correction works in. */
function times(x: number, y: number): number {
  let out = 0;
  for (let bit = 7; bit >= 0; bit--) { out = (out << 1) ^ ((out >>> 7) * 0x11d); out ^= ((y >>> bit) & 1) * x; }
  return out;
}
function divisor(degree: number): number[] {
  const out = [...Array<number>(degree - 1).fill(0), 1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) { out[j] = times(out[j], root); if (j + 1 < degree) out[j] ^= out[j + 1]; }
    root = times(root, 2);
  }
  return out;
}
function remainder(data: number[], by: number[]): number[] {
  const out = by.map(() => 0);
  for (const byte of data) { const factor = byte ^ out.shift()!; out.push(0); by.forEach((value, at) => { out[at] ^= times(value, factor); }); }
  return out;
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const write = (value: number, length: number) => { for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1); };
  write(4, 4); write(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) write(byte, 8);
  const whole = room(version) * 8;
  write(0, Math.min(4, whole - bits.length));
  write(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < whole; pad ^= 0xec ^ 0x11) write(pad, 8);
  const data = Array.from({ length: bits.length / 8 }, (_, at) => bits.slice(at * 8, at * 8 + 8).reduce((value, bit) => (value << 1) | bit, 0));

  const count = BLOCKS[version], ecc = ECC[version], total = Math.floor(raw(version) / 8);
  const short = count - total % count, length = Math.floor(total / count) - ecc, by = divisor(ecc);
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const part = data.slice(at, at += length + (i < short ? 0 : 1));
    const check = remainder(part, by);
    // Short blocks get a gap, so all columns line up.
    blocks.push([...part, ...(i < short ? [-1] : []), ...check]);
  }
  return blocks[0].flatMap((_, column) => blocks.map(block => block[column])).filter(value => value >= 0);
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0, (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

/** Rows of dark (true) and light modules, without the light border around them. */
export function qrCode(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MOST && Math.ceil((4 + (version < 10 ? 8 : 16) + bytes.length * 8) / 8) > room(version)) version++;
  if (version > MOST) throw new Error('This text is too long for a QR code.');
  const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) { dark[y][x] = on; fixed[y][x] = true; } };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const ring = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, ring !== 2 && ring !== 4); }
  if (version > 1) {
    const marks = Math.floor(version / 7) + 2, step = Math.ceil((version * 4 + 4) / (marks * 2 - 2)) * 2;
    const places = [6, ...Array.from({ length: marks - 1 }, (_, at) => size - 7 - (marks - 2 - at) * step)];
    places.forEach((y, row) => places.forEach((x, column) => {
      const last = places.length - 1;
      if ((row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
  }
  const format = (mask: number) => {
    let rest = mask; // Level M is 00, so only the mask is left.
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412, bit = (at: number) => ((bits >>> at) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) { const on = ((bits >>> i) & 1) === 1, a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, on); set(b, a, on); }
  }

  const words = codewords(bytes, version);
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
      if (!fixed[y][x] && at < words.length * 8) { dark[y][x] = ((words[at >>> 3] >>> (7 - (at & 7))) & 1) === 1; at++; }
    }
  }
  const flip = (mask: number) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x]; };
  let best = 0, least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask); format(mask);
    const cost = penalty(dark);
    if (cost < least) { least = cost; best = mask; }
    flip(mask);
  }
  flip(best); format(best);
  return dark;
}

/** Patterns that are hard to read cost more. */
function penalty(dark: boolean[][]): number {
  const size = dark.length;
  let cost = 0, count = 0;
  for (const line of [...dark, ...dark.map((_, x) => dark.map(row => row[x]))]) {
    let run = 1;
    for (let i = 1; i <= size; i++) { if (i < size && line[i] === line[i - 1]) run++; else { if (run >= 5) cost += run - 2; run = 1; } }
    const text = `0000${line.map(on => (on ? 1 : 0)).join('')}0000`;
    for (const finder of ['10111010000', '00001011101']) for (let i = text.indexOf(finder); i >= 0; i = text.indexOf(finder, i + 1)) cost += 40;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (dark[y][x]) count++;
    if (x && y && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x - 1]) cost += 3;
  }
  return cost + Math.floor(Math.abs(count * 20 - size * size * 10) / (size * size)) * 10;
}

/** The dark modules as one path, for an SVG with a view box of `size`. */
export function qrPath(code: boolean[][]): string {
  return code.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('');
}
