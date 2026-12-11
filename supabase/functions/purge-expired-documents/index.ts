// Purge quotidienne des documents expirés (appelée par pg_cron avec la clé service_role). Fichier autonome.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

// --- Dates (début) : copie de supabase/functions/_shared/expiration.mjs (fichier autonome, collable dans l'éditeur Supabase).
// Doit rester identique à l'original : vérifié par tests/purge-standalone.test.mjs.
function parseCivilDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const parsed = new Date(0);
    parsed.setUTCHours(0, 0, 0, 0);
    parsed.setUTCFullYear(year, month - 1, day);
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day ? parsed : null;
}

function isCivilDate(value) {
    return parseCivilDate(value) !== null;
}

function addRetentionMonths(dateValue, months) {
    const source = parseCivilDate(dateValue);
    if (!source || !Number.isSafeInteger(months) || months < 1) return null;
    const year = source.getUTCFullYear();
    const monthIndex = source.getUTCMonth() + months;
    const targetYear = year + Math.floor(monthIndex / 12);
    const targetMonth = monthIndex % 12;
    if (targetYear > 9999) return null;
    const firstTargetDay = new Date(0);
    firstTargetDay.setUTCHours(0, 0, 0, 0);
    firstTargetDay.setUTCFullYear(targetYear, targetMonth, 1);
    const lastDay = new Date(firstTargetDay);
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    firstTargetDay.setUTCDate(Math.min(source.getUTCDate(), lastDay.getUTCDate()));
    return firstTargetDay.toISOString().slice(0, 10);
}

function isDueForPurge(expiresAt, utcToday) {
    return isCivilDate(expiresAt) && isCivilDate(utcToday) && expiresAt < utcToday;
}
// --- Dates (fin) ---

const firebaseProjectId = Deno.env.get("FIREBASE_PROJECT_ID") ?? "";
const firebaseClientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL") ?? "";
const firebasePrivateKey = (Deno.env.get("FIREBASE_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n");
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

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

const fieldValue = (field: Record<string, unknown> | undefined) => field?.stringValue as string | undefined;

function retentionMonthsValue(field: Record<string, unknown> | undefined): number | null {
  const value = field?.integerValue ?? field?.doubleValue;
  const months = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isSafeInteger(months) && months > 0 ? months : null;
}

// Comparaison à temps constant du secret d'appel.
function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// État exploitable par les administrateurs (collection system, lecture admin seulement). Sans effet sur la purge en cas d'échec.
async function recordPurgeStatus(token: string, summary: { deleted: number; skippedInconsistent: number; failureCount: number }) {
  try {
    const response = await fetch(`https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/(default)/documents/system/lastPurge`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: {
        ranAt: { timestampValue: new Date().toISOString() },
        deleted: { integerValue: String(summary.deleted) },
        skippedInconsistent: { integerValue: String(summary.skippedInconsistent) },
        failureCount: { integerValue: String(summary.failureCount) }
      } })
    });
    if (!response.ok) console.error("État de purge non enregistré.");
  } catch { console.error("État de purge non enregistré."); }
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
  if (!callerAllowed(request)) {
    return Response.json({ error: "Non authentifié." }, { status: 401 });
  }
  try {
    if (!supabaseUrl || !supabaseServiceRoleKey) throw new Error("Secrets Supabase incomplets.");
    const token = await firebaseAccessToken();
    // expiresAt est une date civile UTC, valable toute cette journée. La purge
    // quotidienne ne sélectionne que les échéances strictement antérieures à aujourd'hui.
    const today = new Date().toISOString().slice(0, 10);
    const queryUrl = `https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/(default)/documents:runQuery`;
    const query = { structuredQuery: { from: [{ collectionId: "padletItems" }], where: { fieldFilter: { field: { fieldPath: "expiresAt" }, op: "LESS_THAN", value: { stringValue: today } } } } };
    const queryResponse = await fetch(queryUrl, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(query) });
    if (!queryResponse.ok) throw new Error("Lecture Firestore impossible.");
    const results = await queryResponse.json();
    const storage = createClient(supabaseUrl, supabaseServiceRoleKey);
    const failures: string[] = [];
    const skipped: string[] = [];
    let deleted = 0;
    for (const result of results) {
      if (!result.document) continue;
      const document = result.document;
      const fields = document.fields ?? {};
      const documentDate = fieldValue(fields.date);
      const expiresAt = fieldValue(fields.expiresAt);
      const retentionMonths = retentionMonthsValue(fields.retentionMonths);
      const expectedExpiry = documentDate && retentionMonths ? addRetentionMonths(documentDate, retentionMonths) : null;
      const itemType = fieldValue(fields.type);
      if ((itemType && itemType !== "document") || !isCivilDate(expiresAt) || !expectedExpiry || expectedExpiry !== expiresAt || !isDueForPurge(expiresAt, today)) {
        console.error(`Échéance incohérente conservée pour vérification : ${document.name}`);
        skipped.push(document.name);
        continue;
      }
      const filePath = fieldValue(document.fields?.filePath);
      try {
        // Storage est supprimé en premier : en cas d'échec, les métadonnées restent pour un nouvel essai.
        if (filePath) {
          const { error } = await storage.storage.from("documents").remove([filePath]);
          if (error) throw error;
        }
        const deleteResponse = await fetch(`https://firestore.googleapis.com/v1/${document.name}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
        if (!deleteResponse.ok) throw new Error("Suppression Firestore impossible.");
        deleted += 1;
      } catch {
        console.error(`Expiration impossible pour ${document.name}.`);
        failures.push(document.name);
      }
    }
    await recordPurgeStatus(token, { deleted, skippedInconsistent: skipped.length, failureCount: failures.length });
    if (failures.length) {
      console.error("Purge planifiée partielle.", { deleted, failureCount: failures.length, failedDocuments: failures });
      return Response.json({ deleted, skippedInconsistent: skipped.length, failureCount: failures.length, failures }, { status: 500 });
    }
    return Response.json({ deleted, skippedInconsistent: skipped.length, failureCount: 0, failures: [] });
  } catch {
    console.error("Purge planifiée impossible.");
    return Response.json({ error: "Purge planifiée impossible." }, { status: 500 });
  }
});
