// Lien d'ouverture d'un fichier du bucket privé « documents » (URL signée d'une heure au plus).
// Le navigateur des utilisateurs ordinaires ne lit plus Storage directement : cette fonction vérifie la session Supabase,
// relit le rôle dans `profiles`, puis cherche dans Firestore une fiche visible qui référence ce fichier.
// Admin : toujours signé. Utilisateur : seulement si une fiche hors corbeille, partagée (shared == true), pointe vers ce chemin.
// Fichier autonome (déployable tel quel depuis l'éditeur Supabase). Secrets : FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL,
// FIREBASE_PRIVATE_KEY (déjà présents pour la purge), SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (fournis par Supabase).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const firebaseProjectId = Deno.env.get("FIREBASE_PROJECT_ID") ?? "";
const firebaseClientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL") ?? "";
const firebasePrivateKey = (Deno.env.get("FIREBASE_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n");

const baseCors = {
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
// --- CORS et MFA (début) : bloc identique dans admin-users et firebase-custom-token (vérifié par tests/phase7.test.mjs) ---
// ALLOWED_ORIGINS (adresses séparées par des virgules) remplace la liste de production par défaut.
// REQUIRE_MFA_FOR_ADMIN = "true" exige un jeton Supabase de niveau aal2 (mot de passe + code) pour les administrateurs.
// Chaque entrée est ramenée à son « origine » (https://site.tld) : une barre finale ou un chemin (/Padlet/) saisis par erreur sont tolérés.
function parseOrigins(raw: string) {
  return raw.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => { try { return new URL(entry).origin; } catch { return entry; } });
}
const allowedOrigins = parseOrigins(Deno.env.get("ALLOWED_ORIGINS") ?? "https://taki-glitch.github.io");
const requireMfaForAdmin = Deno.env.get("REQUIRE_MFA_FOR_ADMIN") === "true";
function corsHeadersFor(origin: string, allowed: string[], base: Record<string, string>) {
  if (allowed.length === 0) return { ...base, Vary: "Origin" };
  return { ...base, "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0], Vary: "Origin" };
}
function jwtAal(authorization: string) {
  try {
    const payload = authorization.replace(/^Bearer\s+/i, "").split(".")[1];
    return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).aal ?? "aal1";
  } catch { return ""; }
}
function mfaMissing(required: boolean, role: string, authorization: string) {
  return required && role === "admin" && jwtAal(authorization) !== "aal2";
}
// --- CORS et MFA (fin) ---

// --- Décision d'accès (début) : JavaScript pur, testé par tests/document-access.test.mjs ---
// Chemin accepté : relatif au bucket, sans « .. », sans barre initiale, ni ancien chemin Firebase.
function validPath(path) {
  return typeof path === "string" && path.length > 0 && path.length <= 512 && !path.startsWith("/") && !path.startsWith("padlet-files/")
    && !path.split("/").some((part) => part === "" || part === "." || part === "..") && !/[\u0000-\u001f]/.test(path);
}
// Variantes d'URL publique historique (fiches antérieures à filePath) qui désignent ce chemin.
function legacyPublicUrls(baseUrl, path) {
  const prefix = `${String(baseUrl).replace(/\/+$/, "")}/storage/v1/object/public/documents/`;
  return [...new Set([prefix + path, prefix + path.split("/").map(encodeURIComponent).join("/"), prefix + encodeURI(path)])];
}
// fiches : champs déjà décodés ({ shared, deletedAt, type }). Une seule fiche visible suffit.
function canOpen(role, fiches) {
  if (role === "admin") return true;
  if (role !== "user") return false;
  return fiches.some((fiche) => fiche && fiche.shared === true && !fiche.deletedAt && (fiche.type ?? "document") === "document");
}
// --- Décision d'accès (fin) ---

function base64Url(value: string | Uint8Array) { const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value; let binary = ""; bytes.forEach((byte) => binary += String.fromCharCode(byte)); return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_"); }

let cachedToken: { value: string; expires: number } | null = null;
async function firebaseAccessToken() {
  if (cachedToken && cachedToken.expires - Date.now() > 300000) return cachedToken.value;
  if (!firebaseProjectId || !firebaseClientEmail || !firebasePrivateKey) throw new Error("Secrets Firebase incomplets.");
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({ iss: firebaseClientEmail, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const privateKey = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(firebasePrivateKey.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, "")), (char) => char.charCodeAt(0)).buffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${header}.${claims}`));
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${base64Url(new Uint8Array(signature))}` }) });
  if (!response.ok) throw new Error("OAuth Firebase impossible.");
  const value = (await response.json()).access_token as string;
  cachedToken = { value, expires: Date.now() + 3600000 };
  return value;
}

// Fiches dont le champ `field` vaut exactement `value` (index automatique à un champ, pas d'index composite requis).
async function fichesWhere(token: string, field: string, value: string) {
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/(default)/documents:runQuery`;
  const query = { structuredQuery: { from: [{ collectionId: "padletItems" }], where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: { stringValue: value } } }, limit: 20 } };
  const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(query) });
  if (!response.ok) throw new Error("Lecture Firestore impossible.");
  return ((await response.json()) as Array<{ document?: { fields?: Record<string, Record<string, unknown>> } }>)
    .filter((row) => row.document)
    .map(({ document }) => {
      const fields = document?.fields ?? {};
      return { shared: fields.shared?.booleanValue === true, deletedAt: fields.deletedAt && !("nullValue" in fields.deletedAt) ? "oui" : "", type: (fields.type?.stringValue as string | undefined) ?? "document" };
    });
}

const json = (body: unknown, status: number, headers: Record<string, string>) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });

Deno.serve(async (request) => {
  const corsHeaders = corsHeadersFor(request.headers.get("Origin") ?? "", allowedOrigins, baseCors);
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) throw new Error("Configuration Supabase incomplète.");
    const authorization = request.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ error: "Non authentifié" }, 401, corsHeaders);
    const client = createClient(supabaseUrl, supabaseAnonKey, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) return json({ error: "Non authentifié" }, 401, corsHeaders);
    const { data: profile } = await client.from("profiles").select("role").eq("id", user.id).maybeSingle();
    const role = profile?.role;
    if (role !== "admin" && role !== "user") return json({ error: "Profil applicatif introuvable" }, 403, corsHeaders);
    if (mfaMissing(requireMfaForAdmin, role, authorization)) return json({ error: "Authentification à deux facteurs requise pour les administrateurs.", code: "mfa_required" }, 403, corsHeaders);
    const body = await request.json().catch(() => ({}));
    const path = body?.path;
    if (!validPath(path)) return json({ error: "Chemin de fichier invalide" }, 400, corsHeaders);
    const ttl = Math.min(3600, Math.max(60, Number(body?.ttl) || 3600));
    if (role !== "admin") {
      const token = await firebaseAccessToken();
      let fiches = await fichesWhere(token, "filePath", path);
      if (!canOpen(role, fiches)) {
        for (const url of legacyPublicUrls(supabaseUrl, path)) fiches = fiches.concat(await fichesWhere(token, "fileUrl", url));
      }
      // Réponse identique qu'il existe ou non une fiche privée : on ne révèle rien. (404 est réservé à « fonction non déployée ».)
      if (!canOpen(role, fiches)) return json({ error: "Fichier introuvable ou non partagé", code: "not_shared" }, 403, corsHeaders);
    }
    const storage = createClient(supabaseUrl, supabaseServiceRoleKey);
    const { data, error: signError } = await storage.storage.from("documents").createSignedUrl(path, ttl);
    if (signError || !data?.signedUrl) return json({ error: "Fichier introuvable ou non partagé", code: "not_shared" }, 403, corsHeaders);
    return json({ signedUrl: data.signedUrl, expiresIn: ttl }, 200, corsHeaders);
  } catch (error) { console.error("Lien de fichier impossible", error); return json({ error: "Lien de fichier indisponible" }, 500, corsHeaders); }
});
