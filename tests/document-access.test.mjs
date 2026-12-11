// Edge Function document-url : décision d'accès (bloc JavaScript pur extrait du fichier déployé) et bloc CORS/MFA commun.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../supabase/functions/document-url/index.ts", import.meta.url), "utf8");
const block = (start, end) => { const a = src.indexOf(start), b = src.indexOf(end); assert.ok(a > 0 && b > a, `bloc ${start} introuvable`); return src.slice(a, b); };
const mod = await import("data:text/javascript," + encodeURIComponent(`${block("// --- Décision d'accès (début)", "// --- Décision d'accès (fin)")}\nexport { validPath, legacyPublicUrls, canOpen };`));

test("document-url : chemins acceptés et refusés", () => {
  assert.ok(mod.validPath("2026/rapport.pdf"));
  assert.ok(mod.validPath("dossier/sous dossier/é.pdf"));
  for (const bad of ["", "/abs.pdf", "a/../b.pdf", "a//b.pdf", "./a.pdf", "padlet-files/x.pdf", "a\u0000.pdf", "x".repeat(513), 42, null]) assert.equal(mod.validPath(bad), false, String(bad));
});

test("document-url : admin toujours, utilisateur seulement pour une fiche partagée hors corbeille", () => {
  assert.equal(mod.canOpen("admin", []), true);
  assert.equal(mod.canOpen("user", []), false, "fichier sans fiche : refusé");
  assert.equal(mod.canOpen("user", [{ shared: false, deletedAt: "", type: "document" }]), false);
  assert.equal(mod.canOpen("user", [{ shared: true, deletedAt: "oui", type: "document" }]), false, "fiche en corbeille");
  assert.equal(mod.canOpen("user", [{ shared: true, deletedAt: "", type: "document" }]), true);
  assert.equal(mod.canOpen("user", [{ shared: false }, { shared: true }]), true, "une fiche visible suffit");
  assert.equal(mod.canOpen("anonyme", [{ shared: true }]), false);
});

test("document-url : anciennes URL publiques reconnues", () => {
  const urls = mod.legacyPublicUrls("https://x.supabase.co/", "a b/é.pdf");
  assert.ok(urls.includes("https://x.supabase.co/storage/v1/object/public/documents/a b/é.pdf"));
  assert.ok(urls.includes("https://x.supabase.co/storage/v1/object/public/documents/a%20b/%C3%A9.pdf"));
});

test("document-url : bloc CORS/MFA identique aux autres fonctions, refus 403 distinct du 404 « non déployée »", () => {
  const other = readFileSync(new URL("../supabase/functions/firebase-custom-token/index.ts", import.meta.url), "utf8");
  const cut = (text) => text.slice(text.indexOf("// --- CORS et MFA (début)"), text.indexOf("// --- CORS et MFA (fin)"));
  assert.equal(cut(src), cut(other));
  assert.doesNotMatch(src, /, 404, corsHeaders/, "le navigateur interprète 404 comme « fonction absente » et se replie");
  assert.match(src, /from\("profiles"\)/, "le rôle doit être relu en base");
});

test("navigateur : les utilisateurs passent par document-url, repli seulement si la fonction est absente", () => {
  const script = readFileSync(new URL("../script.js", import.meta.url), "utf8");
  assert.match(script, /functions\.invoke\("document-url"/);
  assert.match(script, /isAdmin\(\) \? signDirect\(path, ttl\) : signThroughFunction\(path, ttl\)/);
  assert.match(script, /status === 404/);
});
