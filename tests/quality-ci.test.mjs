// Contrôles qualité en CI : seuils Lighthouse et présence des contrôles d'accessibilité.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluate, THRESHOLDS } from "../scripts/check-lighthouse.mjs";

test("Lighthouse : seuils appliqués, catégorie absente = échec", () => {
  const ok = { categories: { performance: { score: 0.9 }, accessibility: { score: 0.95 }, "best-practices": { score: 1 } } };
  assert.ok(evaluate(ok).every((r) => r.ok));
  const slow = { categories: { ...ok.categories, performance: { score: 0.5 } } };
  assert.deepEqual(evaluate(slow).filter((r) => !r.ok).map((r) => r.id), ["performance"]);
  assert.equal(evaluate({ categories: {} }).filter((r) => !r.ok).length, Object.keys(THRESHOLDS).length);
});

test("CI : accessibilité vérifiée à chaque pull request, Lighthouse après chaque déploiement", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const smoke = readFileSync(new URL("../.github/workflows/e2e-smoke.yml", import.meta.url), "utf8");
  assert.match(ci, /e2e\/a11y\.config\.mjs/);
  assert.match(smoke, /lighthouse@\d+\.\d+\.\d+/, "version épinglée");
  assert.match(smoke, /check-lighthouse\.mjs/);
});
