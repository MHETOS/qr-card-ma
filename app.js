import { encodeQr } from "./qr.js";
import {
  buildVCard,
  normalizePhone,
  isPlausiblePhone,
  isPlausibleEmail,
  whatsappLink,
  vcardFilename,
} from "./vcard.js";

const form = document.getElementById("card-form");
const card = document.getElementById("business-card");
const canvas = document.getElementById("qr-canvas");
const qrInfo = document.getElementById("qr-info");
const qrCaption = document.getElementById("qr-caption");
const formError = document.getElementById("form-error");
const feedback = document.getElementById("action-feedback");

const SAMPLE = {
  name: "Yassine El Amrani",
  title: "Électricien — dépannage & installation",
  business: "Amrani Élec",
  phone: "06 12 34 56 78",
  whatsapp: "",
  email: "yassine@exemple.ma",
  city: "Casablanca",
  website: "",
  instagram: "@amrani.elec",
  note: "Devis gratuit — intervention 7j/7 (exemple fictif)",
};

function fields() {
  const data = new FormData(form);
  const out = {};
  for (const key of ["name", "title", "business", "phone", "whatsapp", "email",
                     "city", "website", "instagram", "note"]) {
    out[key] = String(data.get(key) ?? "").trim();
  }
  out.qrMode = String(data.get("qrMode") ?? "vcard");
  out.theme = String(data.get("theme") ?? "teal");
  return out;
}

function qrPayload(f) {
  switch (f.qrMode) {
    case "whatsapp": {
      const link = whatsappLink(f.whatsapp || f.phone);
      if (!link) throw new Error("Ajoutez un numéro WhatsApp valide pour ce QR.");
      return { text: link, caption: "Scannez pour discuter sur WhatsApp" };
    }
    case "phone": {
      const phone = normalizePhone(f.phone);
      if (!phone) throw new Error("Ajoutez un numéro de téléphone pour ce QR.");
      return { text: "tel:" + phone, caption: "Scannez pour appeler" };
    }
    case "website": {
      if (!f.website) throw new Error("Ajoutez un site web pour ce QR.");
      const url = /^https?:\/\//i.test(f.website) ? f.website : "https://" + f.website;
      return { text: url, caption: "Scannez pour ouvrir le site" };
    }
    default: {
      if (!f.name) throw new Error("Le nom est requis pour générer la fiche contact.");
      return {
        text: buildVCard(f, { compact: true }),
        caption: "Scannez pour enregistrer le contact",
      };
    }
  }
}

function drawQr(qr) {
  const quiet = 4;
  const total = qr.size + quiet * 2;
  const scale = Math.max(4, Math.floor(696 / total));
  canvas.width = total * scale;
  canvas.height = total * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111111";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.modules[y][x]) {
        ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
  }
}

function setText(id, value, fallback) {
  document.getElementById(id).textContent = value || fallback;
}

let currentQr = null;
let currentFields = null;

function update() {
  const f = fields();
  currentFields = f;
  feedback.textContent = "";

  card.dataset.theme = f.theme;
  setText("card-name", f.name, "Votre nom");
  setText("card-title", f.title, "Votre métier");
  setText("card-business", f.business, "Votre entreprise");

  const contacts = [];
  const phone = normalizePhone(f.phone);
  if (phone) contacts.push(["Tél.", phone]);
  const wa = normalizePhone(f.whatsapp);
  if (wa && wa !== phone) contacts.push(["WhatsApp", wa]);
  if (f.email) contacts.push(["E-mail", f.email]);
  if (f.city) contacts.push(["Ville", f.city]);
  if (f.website) contacts.push(["Web", f.website.replace(/^https?:\/\//i, "")]);
  if (f.instagram) contacts.push(["Instagram", f.instagram.startsWith("@") ? f.instagram : "@" + f.instagram]);
  document.getElementById("card-contacts").innerHTML = contacts
    .map(([k, v]) => `<li><span class="k"></span><span class="v"></span></li>`)
    .join("");
  document.querySelectorAll("#card-contacts li").forEach((li, i) => {
    li.querySelector(".k").textContent = contacts[i][0];
    li.querySelector(".v").textContent = contacts[i][1];
  });

  // Soft validation messages (generation still proceeds when possible).
  const problems = [];
  if (f.phone && !isPlausiblePhone(f.phone)) problems.push("Le numéro de téléphone semble incomplet (format attendu : 06 XX XX XX XX).");
  if (f.whatsapp && !isPlausiblePhone(f.whatsapp)) problems.push("Le numéro WhatsApp semble incomplet.");
  if (!isPlausibleEmail(f.email)) problems.push("L'adresse e-mail semble invalide.");
  formError.hidden = problems.length === 0;
  formError.textContent = problems.join(" ");

  try {
    const { text, caption } = qrPayload(f);
    // Level M first (better damage tolerance); fall back to L for long cards.
    let qr;
    try {
      qr = encodeQr(text, { ecl: "M" });
    } catch {
      qr = encodeQr(text, { ecl: "L" });
    }
    currentQr = qr;
    drawQr(qr);
    qrCaption.textContent = caption;
    qrInfo.textContent =
      `QR version ${qr.version} (${qr.size}×${qr.size} modules), ` +
      `correction d'erreurs ${qr.ecl}, ${qr.byteLength} octets encodés. ` +
      (qr.version > 14
        ? "Ce QR est dense : raccourcissez les informations pour un scan plus facile, surtout en petite taille."
        : "Testez le scan avec l'appareil photo de votre téléphone avant d'imprimer.");
  } catch (err) {
    currentQr = null;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    qrCaption.textContent = "QR en attente d'informations";
    qrInfo.textContent = err.message;
  }
}

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function requireName() {
  if (!currentFields?.name) {
    feedback.textContent = "Ajoutez d'abord votre nom.";
    return false;
  }
  return true;
}

document.getElementById("btn-vcf").addEventListener("click", () => {
  if (!requireName()) return;
  const vcf = buildVCard(currentFields);
  download(vcardFilename(currentFields.name),
           new Blob([vcf], { type: "text/vcard;charset=utf-8" }));
  feedback.textContent = "Fiche contact téléchargée. Ouvrez-la sur un téléphone pour l'importer.";
});

document.getElementById("btn-png").addEventListener("click", () => {
  if (!currentQr) { feedback.textContent = "Générez d'abord un QR valide."; return; }
  canvas.toBlob((blob) => {
    download("qr-card-ma.png", blob);
    feedback.textContent = "Image du QR téléchargée (avec marge blanche de sécurité).";
  }, "image/png");
});

document.getElementById("btn-copy").addEventListener("click", async () => {
  if (!requireName()) return;
  try {
    await navigator.clipboard.writeText(buildVCard(currentFields));
    feedback.textContent = "vCard copiée dans le presse-papiers.";
  } catch {
    feedback.textContent = "Copie impossible dans ce navigateur : utilisez le téléchargement .vcf.";
  }
});

document.getElementById("btn-share").addEventListener("click", async () => {
  if (!requireName()) return;
  const f = currentFields;
  const text = [f.name, f.title, f.business, normalizePhone(f.phone),
                whatsappLink(f.whatsapp || f.phone)].filter(Boolean).join("\n");
  try {
    if (navigator.share) {
      await navigator.share({ title: f.name, text });
      feedback.textContent = "Carte partagée.";
    } else {
      await navigator.clipboard.writeText(text);
      feedback.textContent = "Coordonnées copiées : collez-les où vous voulez les partager.";
    }
  } catch {
    /* user cancelled the share sheet */
  }
});

document.getElementById("btn-print").addEventListener("click", () => window.print());

document.getElementById("btn-sample").addEventListener("click", () => {
  for (const [key, value] of Object.entries(SAMPLE)) {
    if (form.elements[key]) form.elements[key].value = value;
  }
  update();
  feedback.textContent = "Exemple fictif chargé — remplacez-le par vos vraies informations.";
});

document.getElementById("btn-clear").addEventListener("click", () => {
  form.reset();
  update();
});

form.addEventListener("input", update);
form.addEventListener("change", update);
update();
