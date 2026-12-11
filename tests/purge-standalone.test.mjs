// La purge est déployée depuis l'éditeur Supabase (un seul fichier) : ses fonctions de dates doivent rester identiques à _shared/expiration.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const purge = readFileSync(new URL("../supabase/functions/purge-expired-documents/index.ts", import.meta.url), "utf8");
const shared = readFileSync(new URL("../supabase/functions/_shared/expiration.mjs", import.meta.url), "utf8");

test("purge : aucun import relatif (déployable en un seul fichier)", () => {
  assert.doesNotMatch(purge, /from "\.\.?\//);
});

test("purge : fonctions de dates identiques à l'original", () => {
  const block = purge.slice(purge.indexOf("// --- Dates (début)"), purge.indexOf("// --- Dates (fin)"));
  for (const name of ["parseCivilDate", "isCivilDate", "addRetentionMonths", "isDueForPurge"]) {
    const grab = (src) => { const a = src.indexOf(`function ${name}(`); const b = src.indexOf("\n}\n", a); return src.slice(a, b + 2); };
    assert.equal(grab(block), grab(shared), `${name} diffère de _shared/expiration.mjs`);
  }
});
