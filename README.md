# qr-card-ma

**A digital business card generator for Moroccan freelancers and artisans — scannable QR code, vCard export, printable card, zero dependencies, no build step.**

Fill in your name, trade, and phone number; get a clean business card with a QR code your clients can scan to save your contact in one gesture. Everything runs in the browser: no server, no account, no data leaves the device.

## Why

For an electrician in Casablanca, a designer in Agadir, or a plumber in Fès, the phone number *is* the business. Paper cards get lost, and dictating "06 12 34 56 78" over a noisy street leads to wrong digits. A QR code on a shop window, a flyer, or a WhatsApp status fixes that — if it encodes a proper contact card, not just a link.

Most QR generators either upload your data to a server, watermark the result, or pull a QR library from a CDN. qr-card-ma does none of that: the QR encoder in [`qr.js`](qr.js) was written for this project from the QR specification, and the whole app is four static files you can host anywhere or open from disk.

## Features

- **Live card preview** with four colour themes, updating as you type
- **QR code with your choice of content**: compact vCard contact (default), WhatsApp link, `tel:` call link, or website
- **Moroccan phone handling**: `06 12 34 56 78` is normalized to `+212612345678` automatically; WhatsApp links use `wa.me`
- **vCard (.vcf) download** with the full details (city, Instagram, services note, WhatsApp link) — correct CRLF, escaping, and 75-octet line folding, UTF-8 safe for Arabic names
- **QR PNG download** with the required quiet zone, ready for flyers and shop windows
- **Copy / share** the contact via clipboard or the native share sheet
- **Print view**: only the card prints, at a sensible size with colours preserved
- **Helpful guardrails**: phone/e-mail validation hints, QR version/density info, and a warning when a card gets too dense to scan easily at small sizes
- **Privacy**: no backend, no analytics, no external requests — view source and check

## Quickstart

No build step and no dependencies. Because the app uses ES modules, serve the folder over HTTP rather than opening the file directly:

```bash
git clone https://github.com/MHETOS/qr-card-ma.git
cd qr-card-ma
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static host works the same way (GitHub Pages, Cloudflare Pages, Netlify…): deploy the folder as-is.

## Example

With the built-in fictional sample (Yassine El Amrani, electrician in Casablanca), the card shows his name, trade, phone, e-mail, and Instagram next to a QR code. Scanning that QR with a phone camera offers to create a contact from this compact vCard (203 bytes, QR version 10-M):

```text
BEGIN:VCARD
VERSION:3.0
FN:Yassine El Amrani
ORG:Amrani Élec
TITLE:Électricien — dépannage & installation
TEL;TYPE=CELL,VOICE:+212612345678
EMAIL;TYPE=INTERNET:yassine@exemple.ma
END:VCARD
```

The downloadable `.vcf` contains the full version, including city, Instagram profile, services note, and the WhatsApp link.

## The QR encoder

[`qr.js`](qr.js) is a compact, dependency-free encoder written from the structure of the QR Code specification (ISO/IEC 18004):

- Byte mode with UTF-8 (Arabic and accented French encode correctly)
- Reed–Solomon error correction over GF(256), block interleaving
- Finder, timing, alignment, format, and version patterns
- All 8 data masks evaluated with penalty scoring; smallest fitting version chosen automatically
- Error-correction levels **L** and **M**, versions **1–20** (up to 666 bytes at M, 858 at L — far more than a business card needs; the app falls back from M to L automatically for long cards)

[`vcard.js`](vcard.js) is likewise pure and DOM-free: escaping, folding, phone normalization, and validation, shared between the page and the tests.

## Tests

```bash
npm test          # or: node --test tests/run-tests.mjs
```

12 tests with Node's built-in runner, no dependencies. The QR tests don't just check shapes — they **decode the produced symbols back** (read format information, unmask, walk the zig-zag, deinterleave the error-correction blocks, verify zero Reed–Solomon syndromes, parse the byte-mode payload) and require the original text to come back byte-for-byte, including Arabic text, an exact version 10-M payload, and exact version 20-M/L maximum-capacity payloads. Capacities and format-information bits are checked against known specification values. During development the encoder was additionally verified with an independent third-party decoder (ZXing) at every version 1–20 for both error-correction levels.

Still, before printing a thousand cards: scan your own QR with your phone. The app tells you the QR version and warns when it gets dense.

## Tech

- Vanilla HTML/CSS/JavaScript (ES modules), no framework, no build step, no CDN
- Canvas rendering for the QR preview and PNG export
- Node's built-in test runner for the self-checks

## Roadmap

- [ ] Arabic (RTL) interface toggle alongside French
- [ ] Photo/logo on the card, embedded as a small vCard `PHOTO` when it fits
- [ ] Error-correction levels Q/H for printed cards that take physical damage
- [ ] Shareable link encoding the card in the URL fragment (still no server)

## License

MIT — see [LICENSE](LICENSE). © 2026 WAHBI Mohamed Amine.
