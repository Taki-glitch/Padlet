// Frise : point de départ de « précédent / suivant » en liste après un défilement manuel, et repère « Aujourd'hui ».
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closestToCenter, stepTarget } from "../modules/timeline-nav.mjs";

test("liste : l'élément au centre de l'écran sert de point de départ", () => {
  const tops = [-900, -500, -100, 300, 700], bottoms = [-600, -200, 200, 600, 1000];
  assert.equal(closestToCenter(tops, bottoms, 400), 3, "élément qui contient le centre");
  assert.equal(closestToCenter(tops, bottoms, 250), 2, "entre deux éléments : le plus proche");
  assert.equal(closestToCenter([], [], 400), -1);
  assert.equal(stepTarget({ starts: [], index: closestToCenter(tops, bottoms, 400), direction: 1, column: 300, viewport: 300, count: 5 }), 4);
});

test("repère « Aujourd'hui » : affiché aussi quand tout est à venir ou tout est passé", () => {
  const src = readFileSync(new URL("../ui/timeline.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /if \(next !== 0\) track\.append\(marker\)/, "le repère ne doit plus disparaître quand tout est à venir");
  assert.match(src, /at-start/);
  assert.match(src, /timeline-today-end/, "liste : repère après le dernier élément quand tout est passé");
  assert.match(src, /closestToCenter\(/, "liste : la position réelle à l'écran est utilisée");
});
