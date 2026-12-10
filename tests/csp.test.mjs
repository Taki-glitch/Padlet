// Politique de sécurité du contenu (balise meta de index.html) : cohérente avec les hôtes réellement utilisés par le code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const html = read("index.html");
const content = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] || "";
const policy = Object.fromEntries(content.split(";").map((part) => part.trim().split(/\s+/)).filter((p) => p[0]).map(([name, ...values]) => [name, values]));
const code = ["script.js", ...readdirSync(new URL("../ui/", import.meta.url)).map((f) => `ui/${f}`), ...readdirSync(new URL("../modules/", import.meta.url)).map((f) => `modules/${f}`)].map(read).join("\n");
const origin = (url) => new URL(url).origin;

test("CSP : présente en tête de page, sans eval ni script en ligne", () => {
  assert.ok(content, "balise CSP absente");
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"), "la CSP doit précéder tout script");
  assert.ok(!content.includes("'unsafe-eval'"), "unsafe-eval interdit");
  assert.ok(!policy["script-src"].includes("'unsafe-inline'"), "unsafe-inline interdit pour les scripts");
  assert.deepEqual(policy["object-src"], ["'none'"]);
  assert.deepEqual(policy["base-uri"], ["'self'"]);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), "script en ligne dans index.html (bloqué par la CSP)");
  assert.ok(!/\son[a-z]+="/i.test(html), "attribut on…= dans index.html (bloqué par la CSP)");
});

test("CSP : chaque hôte de script importé par le code est autorisé", () => {
  const hosts = new Set([...code.matchAll(/(?:from\s+|import\(\s*)["'`](https:\/\/[^"'`/]+)/g)].map((m) => origin(m[1])));
  for (const base of code.match(/PDFJS_BASES = \[([^\]]+)\]/)?.[1].match(/https:\/\/[^"/]+/g) || []) hosts.add(origin(base));
  assert.ok(hosts.size >= 3, "inventaire des hôtes incomplet");
  for (const host of hosts) {
    assert.ok(policy["script-src"].includes(host), `script-src : ${host} manquant`);
    assert.ok(policy["connect-src"].includes(host), `connect-src : ${host} manquant (pdf.js, polices, cartes)`);
  }
  assert.ok(policy["worker-src"].includes("blob:"), "worker pdf.js créé depuis un Blob");
});

test("CSP : le projet Supabase configuré est autorisé pour les données, les images et l'aperçu PDF", () => {
  const supabase = origin(read("supabase-config.js").match(/SUPABASE_URL = "([^"]+)"/)[1]);
  for (const directive of ["connect-src", "img-src", "frame-src"]) assert.ok(policy[directive].includes(supabase), `${directive} : ${supabase} manquant`);
  assert.ok(policy["connect-src"].includes("https://*.googleapis.com"), "Firestore et Firebase Auth");
  const firebaseApp = read("script.js").match(/authDomain: "([^"]+)"/)[1];
  assert.ok(policy["frame-src"].includes(`https://${firebaseApp}`), "domaine Firebase Auth (iframe)");
});

test("CSP : les hôtes des anciens fichiers Firebase (aperçu image et PDF) sont autorisés", () => {
  const legacy = read("ui/settings.mjs").match(/new Set\(\[("[^\]]+")\]\)\.has\(url\.hostname\)/)?.[1].match(/"([^"]+)"/g).map((h) => `https://${h.slice(1, -1)}`) || [];
  assert.ok(legacy.length >= 2, "liste des hôtes hérités introuvable");
  for (const host of legacy) for (const directive of ["img-src", "frame-src", "connect-src"]) {
    assert.ok(policy[directive].includes(host) || (directive === "connect-src" && policy[directive].includes("https://*.googleapis.com")), `${directive} : ${host} manquant`);
  }
});
