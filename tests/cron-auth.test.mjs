// Fonctions planifiées : authentification par CRON_SECRET (en-tête x-cron-secret) ou par la clé fournie à la fonction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const block = (src) => src.slice(src.indexOf("// Appelant autorisé (début)"), src.indexOf("// Appelant autorisé (fin)"));
const purge = read("supabase/functions/purge-expired-documents/index.ts"), digest = read("supabase/functions/weekly-digest/index.ts");
const safe = (src) => src.slice(src.indexOf("function safeEqual"), src.indexOf("\n}\n", src.indexOf("function safeEqual")) + 2);

test("bloc identique dans les deux fonctions planifiées", () => {
  assert.ok(block(purge).length > 100);
  assert.equal(block(purge), block(digest));
  assert.doesNotMatch(purge + digest, /safeEqual\(authorization/, "ancienne comparaison retirée");
});

test("CRON_SECRET accepté, sinon clé de la fonction ; tout le reste refusé", async () => {
  const env = {};
  const code = stripTypeScriptTypes(`${safe(purge)}\n${block(purge)}`);
  const mod = await import("data:text/javascript," + encodeURIComponent(`const Deno = { env: { get: (k) => globalThis.__env[k] } };\n${code}\nexport { callerAllowed };`));
  globalThis.__env = env;
  const req = (headers) => ({ headers: new Headers(headers) });
  const secret = "a".repeat(64);
  env.CRON_SECRET = secret; env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_nouveau";
  assert.equal(mod.callerAllowed(req({ "x-cron-secret": secret, Authorization: "Bearer eyJ.ancienne" })), true);
  assert.equal(mod.callerAllowed(req({ "x-cron-secret": "b".repeat(64) })), false);
  assert.equal(mod.callerAllowed(req({ Authorization: "Bearer sb_secret_nouveau" })), true, "ancien fonctionnement conservé");
  assert.equal(mod.callerAllowed(req({ Authorization: "Bearer eyJ.ancienne" })), false);
  env.CRON_SECRET = "court";
  assert.equal(mod.callerAllowed(req({ "x-cron-secret": "court" })), false, "secret trop court ignoré");
  env.CRON_SECRET = ""; env.SUPABASE_SERVICE_ROLE_KEY = "";
  assert.equal(mod.callerAllowed(req({ "x-cron-secret": "", Authorization: "Bearer " })), false, "rien de configuré : refus");
});

test("planifications : en-tête x-cron-secret envoyé", () => {
  assert.match(read("supabase/migrations/20261211000002_cron_secret.sql"), /'x-cron-secret', \(select decrypted_secret from vault\.decrypted_secrets where name = 'cron_secret'\)/);
  assert.match(read("supabase/migrations/20261211000001_schedule_weekly_digest.sql"), /'x-cron-secret'/);
});
