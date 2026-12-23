/**
 * Self-check tests for qr-card-ma. Run: node --test tests/
 * (or simply: npm test)
 *
 * The QR tests do more than check shapes: they decode the produced symbol
 * back — read the format information, unmask, walk the zig-zag, deinterleave
 * the error-correction blocks, verify every Reed–Solomon block has a zero
 * syndrome, and parse the byte-mode payload — and require the original text
 * to come back byte for byte.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { encodeQr, byteCapacity, _internals } from "../qr.js";
import {
  buildVCard,
  escapeVCardValue,
  foldLine,
  normalizePhone,
  isPlausiblePhone,
  isPlausibleEmail,
  whatsappLink,
  vcardFilename,
} from "../vcard.js";

/* ---------------- QR: known capacities & format bits ---------------- */

test("byte capacities match the specification table", () => {
  assert.equal(byteCapacity(1, "L"), 17);
  assert.equal(byteCapacity(1, "M"), 14);
  assert.equal(byteCapacity(5, "L"), 106);
  assert.equal(byteCapacity(5, "M"), 84);
  assert.equal(byteCapacity(10, "L"), 271);
  assert.equal(byteCapacity(10, "M"), 213);
  assert.equal(byteCapacity(20, "L"), 858);
  assert.equal(byteCapacity(20, "M"), 666);
});

test("format information bits match known values", () => {
  // Well-known 15-bit format strings from the QR specification table.
  assert.equal(_internals.formatBits("M", 0).toString(2).padStart(15, "0"), "101010000010010");
  assert.equal(_internals.formatBits("L", 0).toString(2).padStart(15, "0"), "111011111000100");
  assert.equal(_internals.formatBits("M", 7).toString(2).padStart(15, "0"), "100101010100000");
});

test("smallest fitting version is chosen, exact fit included", () => {
  assert.equal(encodeQr("A".repeat(14), { ecl: "M" }).version, 1);
  assert.equal(encodeQr("A".repeat(15), { ecl: "M" }).version, 2);
  assert.equal(encodeQr("HELLO").size, 21);
  assert.throws(() => encodeQr("A".repeat(859), { ecl: "L" }), RangeError);
  assert.throws(() => encodeQr("x", { ecl: "Q" }), RangeError);
});

/* ---------------- QR: structure ---------------- */

test("finder patterns, timing and dark module are in place", () => {
  const { modules, size } = encodeQr("https://example.ma");
  const finder = (cx, cy) => {
    assert.equal(modules[cy][cx], true, "finder centre dark");
    assert.equal(modules[cy - 2][cx], false, "finder light ring");
    assert.equal(modules[cy - 3][cx], true, "finder dark ring");
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  for (let i = 8; i < size - 8; i++) {
    assert.equal(modules[6][i], i % 2 === 0, `timing row at ${i}`);
    assert.equal(modules[i][6], i % 2 === 0, `timing column at ${i}`);
  }
  assert.equal(modules[size - 8][8], true, "dark module");
});

test("alignment pattern centre for version 2 is at (18,18)", () => {
  const qr = encodeQr("A".repeat(20), { ecl: "M" });
  assert.equal(qr.version, 2);
  assert.equal(qr.modules[18][18], true);
  assert.equal(qr.modules[17][18], false);
  assert.deepEqual(_internals.alignmentPatternPositions(7), [6, 22, 38]);
});

/* ---------------- QR: full decode round-trip ---------------- */

function decodePayload(qr) {
  const { modules, size, version, ecl, mask } = qr;
  const { isFunction } = _internals.drawFunctionPatterns(version);

  // Read the first format-information copy and check it declares our mask/ECL.
  let format = 0;
  const setBit = (i, dark) => { if (dark) format |= 1 << i; };
  for (let i = 0; i <= 5; i++) setBit(i, modules[i][8]);
  setBit(6, modules[7][8]);
  setBit(7, modules[8][8]);
  setBit(8, modules[8][7]);
  for (let i = 9; i < 15; i++) setBit(i, modules[8][14 - i]);
  assert.equal(format, _internals.formatBits(ecl, mask), "format bits in symbol");

  // Walk the zig-zag, unmasking data modules.
  const condition = _internals.MASK_CONDITIONS[mask];
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x]) {
          bits.push(modules[y][x] !== condition(y, x) ? 1 : 0);
        }
      }
    }
  }
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | b, 0));
  }

  // Deinterleave into blocks.
  const numBlocks = _internals.NUM_EC_BLOCKS[ecl][version];
  const ecLen = _internals.ECC_CODEWORDS_PER_BLOCK[ecl][version];
  const rawCodewords = Math.floor(_internals.numRawDataModules(version) / 8);
  const numShort = numBlocks - (rawCodewords % numBlocks);
  const shortLen = Math.floor(rawCodewords / numBlocks);
  const dataLens = Array.from({ length: numBlocks }, (_, i) =>
    shortLen - ecLen + (i >= numShort ? 1 : 0));
  const blocks = dataLens.map((len) => ({ data: new Array(len), ecc: new Array(ecLen) }));
  let idx = 0;
  const maxDataLen = Math.max(...dataLens) + 1; // +1 slot for the short-block skip
  for (let i = 0; i < maxDataLen; i++) {
    for (let j = 0; j < numBlocks; j++) {
      if (i === shortLen - ecLen && j < numShort) continue;
      if (i < dataLens[j]) blocks[j].data[i] = codewords[idx++];
      else if (i === dataLens[j] && j >= numShort) { /* long block extra slot handled above */ }
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (let j = 0; j < numBlocks; j++) blocks[j].ecc[i] = codewords[idx++];
  }
  assert.equal(idx, rawCodewords, "all codewords consumed");

  // Every block must be a valid Reed–Solomon codeword (zero syndrome).
  const divisor = _internals.reedSolomonDivisor(ecLen);
  for (const block of blocks) {
    const syndrome = _internals.reedSolomonRemainder([...block.data, ...block.ecc], divisor);
    assert.deepEqual(syndrome, new Array(ecLen).fill(0), "RS syndrome must be zero");
  }

  // Parse the byte-mode segment from the reassembled data codewords.
  const data = blocks.flatMap((b) => b.data);
  const dataBits = data.flatMap((byte) =>
    Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  const read = (pos, len) =>
    dataBits.slice(pos, pos + len).reduce((acc, b) => (acc << 1) | b, 0);
  assert.equal(read(0, 4), 0b0100, "byte mode indicator");
  const lengthBits = version <= 9 ? 8 : 16;
  const length = read(4, lengthBits);
  const payload = [];
  for (let i = 0; i < length; i++) {
    payload.push(read(4 + lengthBits + i * 8, 8));
  }
  // Padding after the payload: terminator zeros then EC 11 EC 11 …
  const after = 4 + lengthBits + length * 8;
  const padStart = Math.ceil((after + Math.min(4, dataBits.length - after)) / 8) * 8;
  for (let i = padStart, pad = 0xec; i + 8 <= dataBits.length; i += 8, pad ^= 0xec ^ 0x11) {
    assert.equal(read(i, 8), pad, "pad byte pattern");
  }
  return new TextDecoder().decode(new Uint8Array(payload));
}

test("QR symbols decode back to the exact input (round-trip)", () => {
  const samples = [
    "HELLO WORLD",
    "https://wa.me/212612345678",
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Yassine El Amrani\r\nTEL;TYPE=CELL,VOICE:+212612345678\r\nEND:VCARD\r\n",
    "بطاقة أعمال — محمد الأمين", // Arabic UTF-8
    "A".repeat(213), // exact version 10-M capacity
    "x".repeat(500), // multi-block, version >= 7 (version info present)
    "y".repeat(666), // exact version 20-M capacity
  ];
  for (const text of samples) {
    assert.equal(decodePayload(encodeQr(text, { ecl: "M" })), text);
  }
  assert.equal(decodePayload(encodeQr("z".repeat(858), { ecl: "L" })), "z".repeat(858));
});

test("encoding is deterministic and text-sensitive", () => {
  const a = encodeQr("same text");
  const b = encodeQr("same text");
  const c = encodeQr("same texu");
  assert.deepEqual(a.modules, b.modules);
  assert.notDeepEqual(a.modules, c.modules);
  assert.ok(a.mask >= 0 && a.mask <= 7);
});

/* ---------------- vCard ---------------- */

test("Moroccan phone numbers normalize to +212…", () => {
  assert.equal(normalizePhone("06 12 34 56 78"), "+212612345678");
  assert.equal(normalizePhone("0712345678"), "+212712345678");
  assert.equal(normalizePhone("+212 612-345-678"), "+212612345678");
  assert.equal(normalizePhone("212612345678"), "+212612345678");
  assert.equal(normalizePhone("00212612345678"), "+212612345678");
  assert.equal(normalizePhone(""), "");
  assert.ok(isPlausiblePhone("0612345678"));
  assert.ok(!isPlausiblePhone("123"));
  assert.equal(whatsappLink("0612345678"), "https://wa.me/212612345678");
});

test("vCard escapes special characters and uses CRLF", () => {
  const card = buildVCard({
    name: "Sara Benali",
    business: "Atelier; Déco, Casablanca",
    phone: "0612345678",
    email: "sara@example.ma",
    note: "Line one\nLine two",
  });
  assert.ok(card.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\n"));
  assert.ok(card.endsWith("END:VCARD\r\n"));
  assert.ok(card.includes("ORG:Atelier\\; Déco\\, Casablanca"));
  assert.ok(card.includes("TEL;TYPE=CELL,VOICE:+212612345678"));
  assert.ok(card.includes("Line one\\nLine two"));
  assert.ok(!/(?<!\r)\n/.test(card), "no bare LF");
  assert.equal(escapeVCardValue("a\\b;c,d"), "a\\\\b\\;c\\,d");
});

test("long lines fold at 75 octets without splitting UTF-8", () => {
  const card = buildVCard({
    name: "محمد الأمين الوهبي",
    note: "خدمات التصميم والطباعة ".repeat(12),
  });
  for (const line of card.split("\r\n")) {
    assert.ok(new TextEncoder().encode(line).length <= 75, `line too long: ${line}`);
  }
  const unfolded = card.replace(/\r\n /g, "");
  assert.ok(unfolded.includes("FN:محمد الأمين الوهبي"));
  assert.equal(foldLine("short"), "short");
});

test("compact vCard (for the QR) keeps only the essentials", () => {
  const fields = {
    name: "Omar Haddad",
    title: "Plombier",
    business: "Haddad Services",
    phone: "0661234567",
    whatsapp: "0661234567",
    email: "omar@example.ma",
    city: "Agadir",
    website: "haddad.example.ma",
    instagram: "@haddad.services",
    note: "Devis gratuit",
  };
  const compact = buildVCard(fields, { compact: true });
  assert.ok(compact.includes("FN:Omar Haddad"));
  assert.ok(compact.includes("URL:https://haddad.example.ma"));
  assert.ok(!compact.includes("NOTE:"));
  assert.ok(!compact.includes("ADR"));
  assert.ok(!compact.includes("X-SOCIALPROFILE"));
  const full = buildVCard(fields);
  assert.ok(full.includes("ADR;TYPE=WORK:;;Agadir;;;;Maroc"));
  assert.ok(full.includes("X-SOCIALPROFILE;TYPE=instagram:https://instagram.com/haddad.services"));
  assert.ok(full.includes("WhatsApp: https://wa.me/212661234567"));
  // The compact card must fit comfortably in a scannable QR.
  assert.equal(decodePayload(encodeQr(compact, { ecl: "M" })), compact);
});

test("validation helpers and filename slug", () => {
  assert.ok(isPlausibleEmail("a@b.ma"));
  assert.ok(isPlausibleEmail(""));
  assert.ok(!isPlausibleEmail("not-an-email"));
  assert.equal(vcardFilename("Yassine El Amrani"), "yassine-el-amrani.vcf");
  assert.equal(vcardFilename(""), "contact.vcf");
  assert.throws(() => buildVCard({ name: "  " }), /name is required/);
});
