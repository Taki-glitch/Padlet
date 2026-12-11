// Edge Function weekly-digest : contenu du résumé (bloc JavaScript pur extrait du fichier déployé).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../supabase/functions/weekly-digest/index.ts", import.meta.url), "utf8");
const a = src.indexOf("// --- Contenu du résumé (début)"), b = src.indexOf("// --- Contenu du résumé (fin)");
assert.ok(a > 0 && b > a, "bloc introuvable");
const mod = await import("data:text/javascript," + encodeURIComponent(`${src.slice(a, b)}\nexport { buildDigest, parseSender };`));

const fiches = [
  { title: "Rapport annuel", type: "deadline", date: "2026-12-01" },
  { title: "Bilan", type: "deadline", date: "2026-12-20" },
  { title: "Lointain", type: "deadline", date: "2027-03-01" },
  { title: "Terminée", type: "deadline", date: "2026-12-01", done: true },
  { title: "En corbeille", type: "deadline", date: "2026-12-12", deletedAt: "oui" },
  { title: "Contrat <b>", type: "document", expiresAt: "2027-01-05" },
  { title: "Ancien", type: "document", expiresAt: "2026-12-01" },
  { title: "Sans expiration", type: "document" }
];

test("résumé : dépassées, proches (14 j) et expirations (30 j), sans les terminées ni la corbeille", () => {
  const digest = mod.buildDigest(fiches, "2026-12-11");
  assert.deepEqual([digest.overdue, digest.soon, digest.expiring, digest.count], [1, 1, 1, 3]);
  assert.match(digest.subject, /3 points/);
  assert.match(digest.text, /01\/12\/2026 : Rapport annuel/);
  assert.match(digest.text, /20\/12\/2026 : Bilan/);
  assert.doesNotMatch(digest.text, /Lointain|Terminée|En corbeille|Ancien/);
  assert.match(digest.html, /Contrat &lt;b&gt;/, "titres échappés dans le HTML");
});

test("résumé vide et expéditeur", () => {
  assert.equal(mod.buildDigest([], "2026-12-11").count, 0);
  assert.match(mod.buildDigest([], "2026-12-11").subject, /rien à signaler/);
  assert.deepEqual(mod.parseSender("Padlet <moi@exemple.fr>"), { name: "Padlet", email: "moi@exemple.fr" });
  assert.deepEqual(mod.parseSender("moi@exemple.fr"), { name: "Padlet", email: "moi@exemple.fr" });
});

test("weekly-digest : protégée (CRON_SECRET ou clé de la fonction), aucune clé dans le code", () => {
  assert.match(src, /if \(!callerAllowed\(request\)\) return Response\.json\(\{ error: "Non authentifié\." \}, \{ status: 401 \}\)/);
  assert.match(src, /Deno\.env\.get\("EMAIL_API_KEY"\)/);
  assert.doesNotMatch(src, /xkeysib-|re_[A-Za-z0-9]{10,}/, "clé API en clair");
});
