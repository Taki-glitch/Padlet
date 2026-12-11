// Résumé hebdomadaire par e-mail aux administrateurs : échéances dépassées ou proches, documents bientôt expirés.
// Appelée chaque lundi par pg_cron (migration 20261211000001_schedule_weekly_digest.sql) avec la clé service_role, comme la purge.
// Fichier autonome. Secrets à ajouter (Supabase → Edge Functions → Secrets) :
//   EMAIL_PROVIDER   "brevo" (recommandé, sans nom de domaine) ou "resend"
//   EMAIL_API_KEY    clé API du service choisi (jamais dans le navigateur ni dans le dépôt)
//   EMAIL_FROM       expéditeur vérifié chez ce service, ex. « Padlet <moi@exemple.fr> » (ou simplement moi@exemple.fr)
//   EMAIL_TO         destinataire(s), séparés par des virgules
// Déjà présents : FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY, SUPABASE_SERVICE_ROLE_KEY.
// Essai sans envoi : corps {"dryRun": true} → renvoie le texte du message.
const firebaseProjectId = Deno.env.get("FIREBASE_PROJECT_ID") ?? "";
const firebaseClientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL") ?? "";
const firebasePrivateKey = (Deno.env.get("FIREBASE_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n");
const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const emailProvider = (Deno.env.get("EMAIL_PROVIDER") ?? "brevo").toLowerCase();
const emailApiKey = Deno.env.get("EMAIL_API_KEY") ?? "";
const emailFrom = Deno.env.get("EMAIL_FROM") ?? "";
const emailTo = (Deno.env.get("EMAIL_TO") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
const siteUrl = Deno.env.get("SITE_URL") ?? "https://taki-glitch.github.io/Padlet/";

function base64Url(value: string | Uint8Array) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function firebaseAccessToken() {
  if (!firebaseProjectId || !firebaseClientEmail || !firebasePrivateKey) throw new Error("Secrets Firebase incomplets.");
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: firebaseClientEmail, scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const privateKey = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(firebasePrivateKey.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, "")), (char) => char.charCodeAt(0)).buffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${header}.${claims}`));
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${base64Url(new Uint8Array(signature))}` }) });
  if (!response.ok) throw new Error("OAuth Firebase impossible.");
  return (await response.json()).access_token as string;
}

// Comparaison à temps constant du secret d'appel.
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// --- Contenu du résumé (début) : JavaScript pur, testé par tests/weekly-digest.test.mjs ---
const DIGEST_DAY = 86400000;
const civil = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const civilUtc = (value) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
const frDate = (value) => `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
// fiches : { title, type, date, expiresAt, done, deletedAt }. Échéances proches : 14 jours ; expirations : 30 jours.
function buildDigest(fiches, today, soonDays = 14, expiringDays = 30) {
  const overdue = [], soon = [], expiring = [];
  for (const fiche of fiches) {
    if (!fiche || fiche.deletedAt) continue;
    const title = String(fiche.title || "Sans titre").slice(0, 200);
    if (fiche.type === "deadline" && fiche.done !== true && civil(fiche.date)) {
      const days = Math.round((civilUtc(fiche.date) - civilUtc(today)) / DIGEST_DAY);
      if (days < 0) overdue.push({ title, date: fiche.date, days });
      else if (days <= soonDays) soon.push({ title, date: fiche.date, days });
    } else if ((fiche.type ?? "document") === "document" && civil(fiche.expiresAt)) {
      const days = Math.round((civilUtc(fiche.expiresAt) - civilUtc(today)) / DIGEST_DAY);
      if (days >= 0 && days <= expiringDays) expiring.push({ title, date: fiche.expiresAt, days });
    }
  }
  const byDate = (a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title);
  overdue.sort(byDate); soon.sort(byDate); expiring.sort(byDate);
  const sections = [
    [`Échéances dépassées (${overdue.length})`, overdue],
    [`Échéances dans les ${soonDays} prochains jours (${soon.length})`, soon],
    [`Documents supprimés automatiquement dans les ${expiringDays} prochains jours (${expiring.length})`, expiring]
  ].filter(([, entries]) => entries.length);
  const count = overdue.length + soon.length + expiring.length;
  const subject = count ? `Padlet : ${count} point${count > 1 ? "s" : ""} à surveiller cette semaine` : "Padlet : rien à signaler cette semaine";
  const text = sections.map(([heading, entries]) => `${heading}\n${entries.map((entry) => `- ${frDate(entry.date)} : ${entry.title}`).join("\n")}`).join("\n\n");
  const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const html = sections.map(([heading, entries]) => `<h3>${escape(heading)}</h3><ul>${entries.map((entry) => `<li>${frDate(entry.date)} : ${escape(entry.title)}</li>`).join("")}</ul>`).join("");
  return { count, subject, text, html, overdue: overdue.length, soon: soon.length, expiring: expiring.length };
}
// « Nom <adresse> » ou « adresse » → { name, email }.
function parseSender(value) {
  const match = String(value).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return match ? { name: match[1] || "Padlet", email: match[2].trim() } : { name: "Padlet", email: String(value).trim() };
}
// --- Contenu du résumé (fin) ---

async function readFiches(token: string) {
  const fiches: Array<Record<string, unknown>> = [];
  let pageToken = "";
  do {
    const url = new URL(`https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/(default)/documents/padletItems`);
    url.searchParams.set("pageSize", "300");
    for (const field of ["title", "type", "date", "expiresAt", "done", "deletedAt"]) url.searchParams.append("mask.fieldPaths", field);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error("Lecture Firestore impossible.");
    const page = await response.json();
    for (const document of page.documents ?? []) {
      const f = document.fields ?? {};
      fiches.push({ title: f.title?.stringValue, type: f.type?.stringValue, date: f.date?.stringValue, expiresAt: f.expiresAt?.stringValue, done: f.done?.booleanValue === true, deletedAt: f.deletedAt && !("nullValue" in f.deletedAt) ? "oui" : "" });
    }
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return fiches;
}

async function sendEmail(subject: string, text: string, html: string) {
  const sender = parseSender(emailFrom);
  const response = emailProvider === "resend"
    ? await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${emailApiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: `${sender.name} <${sender.email}>`, to: emailTo, subject, text, html }) })
    : await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": emailApiKey, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ sender, to: emailTo.map((email) => ({ email })), subject, textContent: text, htmlContent: html }) });
  if (!response.ok) throw new Error(`Envoi refusé par ${emailProvider} (HTTP ${response.status}).`);
}

// Appelant autorisé (début) : planification pg_cron. Deux preuves acceptées :
// - en-tête x-cron-secret égal au secret CRON_SECRET (au moins 32 caractères), recommandé : ne dépend pas du format des clés Supabase ;
// - ou Authorization égal à « Bearer <SUPABASE_SERVICE_ROLE_KEY> » fourni à la fonction (ancien fonctionnement). Sur les projets
//   récents, cette variable contient une clé au nouveau format (sb_secret_…), différente de l'ancienne clé service_role du coffre :
//   d'où CRON_SECRET. Bloc identique dans purge-expired-documents et weekly-digest (tests/cron-auth.test.mjs).
function callerAllowed(request: Request) {
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (cronSecret.length >= 32 && safeEqual(request.headers.get("x-cron-secret") ?? "", cronSecret)) return true;
  return serviceKey.length > 0 && safeEqual(request.headers.get("Authorization") ?? "", `Bearer ${serviceKey}`);
}
// Appelant autorisé (fin)

Deno.serve(async (request) => {
  if (!callerAllowed(request)) return Response.json({ error: "Non authentifié." }, { status: 401 });
  try {
    const body = await request.json().catch(() => ({}));
    const dryRun = body?.dryRun === true;
    if (!dryRun && (!emailApiKey || !emailFrom || !emailTo.length)) return Response.json({ error: "Secrets EMAIL_API_KEY, EMAIL_FROM et EMAIL_TO requis." }, { status: 500 });
    const token = await firebaseAccessToken();
    const today = new Date().toISOString().slice(0, 10);
    const digest = buildDigest(await readFiches(token), today);
    const footer = `\n\nOuvrir Padlet : ${siteUrl}`;
    const text = (digest.count ? digest.text : "Aucune échéance proche ni expiration à venir.") + footer;
    const html = (digest.count ? digest.html : "<p>Aucune échéance proche ni expiration à venir.</p>") + `<p><a href="${siteUrl}">Ouvrir Padlet</a></p>`;
    // Rien à signaler : pas d'e-mail, sauf si SEND_EMPTY_DIGEST = "true".
    const send = !dryRun && (digest.count > 0 || Deno.env.get("SEND_EMPTY_DIGEST") === "true");
    if (send) await sendEmail(digest.subject, text, html);
    return Response.json({ sent: send, dryRun, subject: digest.subject, overdue: digest.overdue, soon: digest.soon, expiring: digest.expiring, ...(dryRun ? { text } : {}) });
  } catch (error) {
    console.error("Résumé hebdomadaire impossible.", error instanceof Error ? error.message : "");
    return Response.json({ error: "Résumé hebdomadaire impossible." }, { status: 500 });
  }
});
