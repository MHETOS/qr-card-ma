/**
 * qr.js — a compact, dependency-free QR Code encoder (byte mode, UTF-8).
 *
 * Written from the structure of the QR Code specification (ISO/IEC 18004):
 * mode + length header, terminator and pad bytes, Reed–Solomon error
 * correction over GF(256), block interleaving, function patterns
 * (finders, timing, alignment, format/version information), data masking
 * with penalty scoring, and zig-zag module placement.
 *
 * Scope (deliberate, and documented in the README):
 *   - Byte mode only (encodes the UTF-8 bytes of any text, incl. Arabic).
 *   - Error-correction levels "L" and "M" (the useful ones for a business
 *     card: M by default, L when a long vCard needs the extra capacity).
 *   - Versions 1–20, chosen automatically as the smallest that fits.
 *     Version 20-M holds 666 bytes; version 20-L holds 858 bytes.
 *
 * No code is copied from an existing QR library; the constant tables below
 * (error-correction codewords per block / number of blocks, per version)
 * are the standard values from the specification.
 */

const MIN_VERSION = 1;
const MAX_VERSION = 20;

// Index 0 is unused padding so tables can be indexed by version directly.
const ECC_CODEWORDS_PER_BLOCK = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26],
};
const NUM_EC_BLOCKS = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16],
};
// Format-information error-correction indicator bits (specification values).
const EC_FORMAT_BITS = { L: 0b01, M: 0b00 };

/* ------------------------------------------------------------------ */
/* GF(256) arithmetic, primitive polynomial x^8+x^4+x^3+x^2+1 (0x11D)  */
/* ------------------------------------------------------------------ */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMultiply(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** Reed–Solomon generator polynomial coefficients for `degree` EC codewords. */
function reedSolomonDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMultiply(divisor[i], factor);
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Capacity                                                            */
/* ------------------------------------------------------------------ */

/** Total data modules (bits) in a symbol of this version, before EC split. */
function numRawDataModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36; // version information areas
  }
  return result;
}

function numDataCodewords(version, ecl) {
  return (
    Math.floor(numRawDataModules(version) / 8) -
    ECC_CODEWORDS_PER_BLOCK[ecl][version] * NUM_EC_BLOCKS[ecl][version]
  );
}

/** Maximum UTF-8 bytes encodable at this version / EC level (byte mode). */
export function byteCapacity(version, ecl = "M") {
  const lengthBits = version <= 9 ? 8 : 16;
  return Math.floor((numDataCodewords(version, ecl) * 8 - 4 - lengthBits) / 8);
}

/* ------------------------------------------------------------------ */
/* Data codewords                                                      */
/* ------------------------------------------------------------------ */

function buildDataCodewords(bytes, version, ecl) {
  const capacityBits = numDataCodewords(version, ecl) * 8;
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode indicator
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  // Terminator, then pad to a byte boundary, then alternating pad bytes.
  push(0, Math.min(4, capacityBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) {
    push(pad, 8);
  }
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  return codewords;
}

/** Split into EC blocks, compute remainders, and interleave data then EC. */
function addEccAndInterleave(data, version, ecl) {
  const numBlocks = NUM_EC_BLOCKS[ecl][version];
  const ecLen = ECC_CODEWORDS_PER_BLOCK[ecl][version];
  const rawCodewords = Math.floor(numRawDataModules(version) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  const divisor = reedSolomonDivisor(ecLen);
  const blocks = [];
  let k = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dataLen = shortBlockLen - ecLen + (i >= numShortBlocks ? 1 : 0);
    const block = data.slice(k, k + dataLen);
    k += dataLen;
    const ecc = reedSolomonRemainder(block, divisor);
    // Short blocks get a dummy slot so interleaving skips their last slot.
    if (i < numShortBlocks) block.push(0);
    blocks.push({ data: block, ecc });
  }

  const result = [];
  const maxDataLen = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxDataLen; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - ecLen || j >= numShortBlocks) {
        result.push(block.data[i]);
      }
    });
  }
  for (let i = 0; i < ecLen; i++) {
    for (const block of blocks) result.push(block.ecc[i]);
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Matrix construction                                                 */
/* ------------------------------------------------------------------ */

function alignmentPatternPositions(version) {
  if (version === 1) return [];
  const num = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step =
    version === 32
      ? 26
      : Math.floor((version * 4 + num * 2 + 1) / (num * 2 - 2)) * 2;
  const result = new Array(num);
  result[0] = 6;
  let pos = size - 7;
  for (let i = num - 1; i >= 1; i--, pos -= step) result[i] = pos;
  return result;
}

function formatBits(ecl, mask) {
  const data = (EC_FORMAT_BITS[ecl] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  return (version << 12) | rem;
}

const getBit = (value, i) => ((value >>> i) & 1) !== 0;

/**
 * Build the function-pattern layer. Returns { modules, isFunction } where
 * modules[y][x] is true for a dark module. Data modules are left false.
 */
function drawFunctionPatterns(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      modules[y][x] = dark;
      isFunction[y][x] = true;
    }
  };

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  // Finder patterns with separators.
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);

  // Alignment patterns (skipping the three finder corners).
  const align = alignmentPatternPositions(version);
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const skip =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (skip) continue;
      const cx = align[j];
      const cy = align[i];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserve format information (drawn for real once the mask is chosen).
  drawFormatBits(modules, isFunction, "M", 0);
  // Version information for version 7 and above.
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = getBit(bits, i);
      set(size - 11 + (i % 3), Math.floor(i / 3), dark);
      set(Math.floor(i / 3), size - 11 + (i % 3), dark);
    }
  }
  return { modules, isFunction };
}

function drawFormatBits(modules, isFunction, ecl, mask) {
  const size = modules.length;
  const bits = formatBits(ecl, mask);
  const set = (x, y, dark) => {
    modules[y][x] = dark;
    isFunction[y][x] = true;
  };
  // First copy, around the top-left finder.
  for (let i = 0; i <= 5; i++) set(8, i, getBit(bits, i));
  set(8, 7, getBit(bits, 6));
  set(8, 8, getBit(bits, 7));
  set(7, 8, getBit(bits, 8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, getBit(bits, i));
  // Second copy, split along the other two finders.
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, getBit(bits, i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, getBit(bits, i));
  set(8, size - 8, true); // dark module
}

function placeData(modules, isFunction, codewords) {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip the vertical timing column
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x]) {
          modules[y][x] =
            i < totalBits && getBit(codewords[Math.floor(i / 8)], 7 - (i % 8));
          i++;
        }
      }
    }
  }
}

const MASK_CONDITIONS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMask(modules, isFunction, mask) {
  const size = modules.length;
  const condition = MASK_CONDITIONS[mask];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y][x] && condition(y, x)) modules[y][x] = !modules[y][x];
    }
  }
}

/** Penalty score used to pick the best mask (lower is better). */
function penaltyScore(modules) {
  const size = modules.length;
  let score = 0;

  // Rule 1: runs of >= 5 same-colour modules in a row/column.
  const runPenalty = (line) => {
    let penalty = 0;
    let runColor = line[0];
    let runLen = 1;
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = line[i];
        runLen = 1;
      }
    }
    return penalty;
  };
  // Rule 3: finder-like 1:1:3:1:1 pattern with a 4-module light margin.
  const finderLike = (line) => {
    let penalty = 0;
    for (let i = 0; i + 11 <= line.length; i++) {
      const w = line.slice(i, i + 11);
      const a =
        w[0] && !w[1] && w[2] && w[3] && w[4] && !w[5] && w[6] &&
        !w[7] && !w[8] && !w[9] && !w[10];
      const b =
        !w[0] && !w[1] && !w[2] && !w[3] && w[4] && !w[5] && w[6] &&
        w[7] && w[8] && !w[9] && w[10];
      if (a || b) penalty += 40;
    }
    return penalty;
  };

  for (let y = 0; y < size; y++) {
    score += runPenalty(modules[y]) + finderLike(modules[y]);
    const column = modules.map((row) => row[y]);
    score += runPenalty(column) + finderLike(column);
  }
  // Rule 2: 2x2 blocks of one colour.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: deviation of the dark-module proportion from 50%.
  let dark = 0;
  for (const row of modules) for (const cell of row) if (cell) dark++;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Encode `text` as a QR symbol.
 * @param {string} text
 * @param {{ecl?: "L"|"M", minVersion?: number, maxVersion?: number}} [options]
 * @returns {{version:number, size:number, mask:number, ecl:string,
 *            byteLength:number, modules:boolean[][]}}
 *   modules[y][x] === true means a dark module. No quiet zone included.
 * @throws {RangeError} if the text does not fit in version 20.
 */
export function encodeQr(text, options = {}) {
  const ecl = options.ecl ?? "M";
  if (ecl !== "L" && ecl !== "M") {
    throw new RangeError(`unsupported error-correction level: ${ecl} (use "L" or "M")`);
  }
  const minVersion = Math.max(MIN_VERSION, options.minVersion ?? MIN_VERSION);
  const maxVersion = Math.min(MAX_VERSION, options.maxVersion ?? MAX_VERSION);
  const bytes = new TextEncoder().encode(String(text));

  let version = -1;
  for (let v = minVersion; v <= maxVersion; v++) {
    if (bytes.length <= byteCapacity(v, ecl)) {
      version = v;
      break;
    }
  }
  if (version === -1) {
    throw new RangeError(
      `text is ${bytes.length} bytes; the maximum for version ${maxVersion}-${ecl} ` +
        `is ${byteCapacity(maxVersion, ecl)} bytes. Shorten the card or use level L.`
    );
  }

  const dataCodewords = buildDataCodewords(bytes, version, ecl);
  const codewords = addEccAndInterleave(dataCodewords, version, ecl);

  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const { modules, isFunction } = drawFunctionPatterns(version);
    placeData(modules, isFunction, codewords);
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, ecl, mask);
    const score = penaltyScore(modules);
    if (best === null || score < best.score) {
      best = { modules, mask, score };
    }
  }

  return {
    version,
    size: version * 4 + 17,
    mask: best.mask,
    ecl,
    byteLength: bytes.length,
    modules: best.modules,
  };
}

/** Internals exposed for the test-suite's independent decoder checks. */
export const _internals = {
  ECC_CODEWORDS_PER_BLOCK,
  NUM_EC_BLOCKS,
  numRawDataModules,
  numDataCodewords,
  buildDataCodewords,
  addEccAndInterleave,
  drawFunctionPatterns,
  formatBits,
  versionBits,
  alignmentPatternPositions,
  MASK_CONDITIONS,
  gfMultiply,
  reedSolomonDivisor,
  reedSolomonRemainder,
};
