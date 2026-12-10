// Découpage de script.js en écrans (ui/*.mjs) : chaque nom attendu d'un écran doit être fourni par le contexte de script.js.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const script = read("script.js");
const contextBlock = script.slice(script.indexOf("const uiContext = {"), script.indexOf("};", script.indexOf("const uiContext = {")));
const provided = new Set([...contextBlock.matchAll(/^\s+(?:get |set )?([A-Za-z_$][\w$]*)\b/gm)].map((m) => m[1]));
// Écran = module qui reçoit le contexte (« let ctx; ») ; dom.mjs et modal.mjs sont des utilitaires autonomes.
const screens = readdirSync(new URL("../ui/", import.meta.url)).filter((name) => name.endsWith(".mjs") && /^let ctx;$/m.test(read(`ui/${name}`)));

test("écrans : documents, lecture, formulaires, PDF, frise, tableau de bord et paramètres, chacun initialisé par script.js", () => {
  for (const name of ["timeline.mjs", "dashboard.mjs", "settings.mjs", "library.mjs", "read.mjs", "forms.mjs", "pdf.mjs"]) assert.ok(screens.includes(name), name);
  for (const name of screens) {
    const init = `init${name[0].toUpperCase()}${name.slice(1, -4)}`;
    assert.match(read(`ui/${name}`), new RegExp(`export function ${init}\\(context\\)`), `${name} : ${init} absent`);
    assert.match(script, new RegExp(`^${init}\\(uiContext\\);$`, "m"), `script.js n'appelle pas ${init}`);
  }
});

test("écrans : toute fonction injectée et tout ctx.<nom> utilisé existent dans uiContext", () => {
  for (const name of screens) {
    const source = read(`ui/${name}`);
    const injected = (source.match(/\(\{ ([^}]*) \} = context\);/)?.[1] || "").split(",").map((s) => s.trim()).filter(Boolean);
    const viaCtx = [...source.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    for (const key of new Set([...injected, ...viaCtx])) assert.ok(provided.has(key), `${name} : « ${key} » absent de uiContext`);
  }
});

test("écrans : l'état modifié par un écran passe par un accesseur en écriture", () => {
  for (const name of screens) {
    const source = read(`ui/${name}`);
    for (const m of source.matchAll(/\bctx\.([A-Za-z_$][\w$]*)\s*(?:=(?!=)|\+=|-=|\+\+|--)/g)) {
      assert.match(contextBlock, new RegExp(`set ${m[1]}\\(value\\)`), `${name} : ctx.${m[1]} modifié sans accesseur set`);
    }
  }
});
