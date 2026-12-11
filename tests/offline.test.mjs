// Service worker (sw.js) : version alignée sur l'application, aucune donnée privée mise en cache.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_VERSION } from "../modules/version.mjs";

const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const script = readFileSync(new URL("../script.js", import.meta.url), "utf8");

test("sw.js : version identique à APP_VERSION (un nouveau cache à chaque version)", () => {
  assert.equal(sw.match(/const VERSION = "([^"]+)"/)?.[1], APP_VERSION);
});

test("sw.js : seuls le site et les bibliothèques à version figée sont mis en cache", () => {
  assert.match(sw, /request\.method !== "GET"\) return/, "écritures jamais interceptées");
  assert.doesNotMatch(sw, /supabase\.co|googleapis\.com/, "données et fichiers jamais copiés");
  const patterns = new Function(`${sw.match(/const PINNED_CDN = .*;/)[0]} return PINNED_CDN;`)();
  const cached = (url) => patterns.some((p) => p.test(url));
  assert.ok(cached("https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js"));
  assert.ok(cached("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm"));
  assert.ok(cached("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs"));
  assert.ok(cached("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs"));
  assert.ok(!cached("https://cdn.jsdelivr.net/npm/pdfjs-dist/build/pdf.min.mjs"), "sans version : jamais en cache");
  assert.ok(!cached("https://aqrodkkplivxkynqpyqq.supabase.co/storage/v1/object/sign/documents/a.pdf"));
});

test("sw.js : réseau d'abord pour le site, enregistré seulement en https", () => {
  assert.match(sw, /url\.origin === self\.location\.origin\) \{ event\.respondWith\(networkFirst/);
  assert.match(script, /serviceWorker\.register\("sw\.js"\)/);
  assert.match(script, /location\.protocol === "https:"/);
});
