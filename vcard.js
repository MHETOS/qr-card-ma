/**
 * vcard.js — vCard 3.0 generation for qr-card-ma.
 *
 * Pure functions, no DOM: the same module runs in the browser and in the
 * Node test-suite. Handles the details that make a .vcf actually import
 * cleanly on Android/iOS: CRLF line endings, escaping of , ; \ and
 * newlines, and folding long lines at 75 octets (UTF-8 aware, so Arabic
 * names are never split in the middle of a character).
 */

const encoder = new TextEncoder();

/** Escape a value for a vCard text property (RFC 2426 §5). */
export function escapeVCardValue(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/**
 * Fold one logical line so every physical line is at most 75 octets.
 * Continuation lines start with a single space (which counts toward the 75).
 */
export function foldLine(line) {
  if (encoder.encode(line).length <= 75) return line;
  const chunks = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit) {
      chunks.push(current);
      current = " " + ch;
      currentBytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  chunks.push(current);
  return chunks.join("\r\n");
}

/**
 * Normalize a phone number to international format.
 * Moroccan local numbers (06…, 07…, 05… — 10 digits) become +212…;
 * numbers already given as 212… or +… are kept international.
 * Returns "" for empty input; throws nothing — use isPlausiblePhone to check.
 */
export function normalizePhone(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) return "";
  if (hasPlus) return "+" + digits;
  if (digits.startsWith("00")) return "+" + digits.slice(2);
  if (/^0[5-7]\d{8}$/.test(digits)) return "+212" + digits.slice(1);
  if (/^212[5-7]\d{8}$/.test(digits)) return "+" + digits;
  return digits;
}

export function isPlausiblePhone(raw) {
  const normalized = normalizePhone(raw);
  return /^\+\d{8,15}$/.test(normalized);
}

export function isPlausibleEmail(raw) {
  const value = String(raw ?? "").trim();
  return value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

/** https://wa.me/2126… link for a (Moroccan or international) number. */
export function whatsappLink(rawPhone, message = "") {
  const normalized = normalizePhone(rawPhone);
  if (!normalized.startsWith("+")) return "";
  const base = "https://wa.me/" + normalized.slice(1);
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

function cleanUrl(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  return /^https?:\/\//i.test(value) ? value : "https://" + value;
}

function instagramUrl(raw) {
  const value = String(raw ?? "").trim().replace(/^@/, "");
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  return "https://instagram.com/" + value.replace(/\s+/g, "");
}

/**
 * Build a vCard 3.0 string.
 *
 * fields: { name, title, business, phone, whatsapp, email, city,
 *           website, instagram, note }
 * options.compact: keep only the essentials (name, business, title, phone,
 *   email, website) so the QR code stays small and easy to scan. The full
 *   card is what the .vcf download contains.
 */
export function buildVCard(fields, options = {}) {
  const compact = Boolean(options.compact);
  const name = String(fields.name ?? "").trim();
  if (!name) throw new Error("a name is required to build a vCard");

  const lines = ["BEGIN:VCARD", "VERSION:3.0"];
  lines.push("FN:" + escapeVCardValue(name));
  if (!compact) {
    const parts = name.split(/\s+/);
    const family = parts.length > 1 ? parts[parts.length - 1] : "";
    const given = parts.length > 1 ? parts.slice(0, -1).join(" ") : name;
    lines.push(`N:${escapeVCardValue(family)};${escapeVCardValue(given)};;;`);
  }
  if (fields.business?.trim()) lines.push("ORG:" + escapeVCardValue(fields.business.trim()));
  if (fields.title?.trim()) lines.push("TITLE:" + escapeVCardValue(fields.title.trim()));

  const phone = normalizePhone(fields.phone);
  if (phone) lines.push("TEL;TYPE=CELL,VOICE:" + phone);
  if (!compact) {
    const wa = normalizePhone(fields.whatsapp);
    if (wa && wa !== phone) lines.push("TEL;TYPE=CELL,MSG:" + wa);
  }
  if (fields.email?.trim()) {
    lines.push("EMAIL;TYPE=INTERNET:" + escapeVCardValue(fields.email.trim()));
  }
  const website = cleanUrl(fields.website);
  if (website) lines.push("URL:" + escapeVCardValue(website));

  if (!compact) {
    const ig = instagramUrl(fields.instagram);
    if (ig) lines.push("X-SOCIALPROFILE;TYPE=instagram:" + escapeVCardValue(ig));
    if (fields.city?.trim()) {
      lines.push(
        "ADR;TYPE=WORK:;;" + escapeVCardValue(fields.city.trim()) + ";;;;Maroc"
      );
    }
    const noteParts = [];
    if (fields.note?.trim()) noteParts.push(fields.note.trim());
    const waLink = whatsappLink(fields.whatsapp || fields.phone);
    if (waLink) noteParts.push("WhatsApp: " + waLink);
    if (noteParts.length) lines.push("NOTE:" + escapeVCardValue(noteParts.join("\n")));
  }
  lines.push("END:VCARD");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

/** Safe .vcf filename derived from the person's name. */
export function vcardFilename(name) {
  const slug = String(name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (slug || "contact") + ".vcf";
}
