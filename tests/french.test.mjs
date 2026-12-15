// Résumés en français des documents (souvent en russe) : détection, export, import, recherche.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cyrillicShare, isRussianLike, frenchSummaryStats, frenchSourceText, translationChunks, buildFrenchSummaryRequest, parseFrenchSummaryImport, frenchSnippet, FR_IMPORT_FORMAT, FR_SUMMARY_MAX } from "../modules/french.mjs";
import { hiddenMatchFields } from "../modules/search.mjs";
import { STRING_LIMITS } from "../modules/rules-check.mjs";
import { ITEM_FIELDS } from "../modules/schema.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ru = { id: "a", type: "document", title: "Молитва и молодёжь", pdfText: "Это текст о молитве. Молодёжь собирается каждую неделю." };
const fr = { id: "b", type: "document", title: "Compte rendu", summary: "Réunion des jeunes." };

test("détection du russe", () => {
  assert.ok(cyrillicShare("Молитва") > 0.9);
  assert.ok(isRussianLike(ru.title));
  assert.equal(isRussianLike("Compte rendu de la réunion"), false);
  assert.equal(cyrillicShare("123"), 0);
});

test("compteurs : documents résumés et documents russes sans résumé", () => {
  const items = [ru, fr, { ...ru, id: "c", frSummary: "Prière et jeunesse." }, { id: "d", type: "deadline", title: "Молитва" }, { ...ru, id: "e", deletedAt: "2026-01-01" }];
  assert.deepEqual(frenchSummaryStats(items), { total: 3, withFrench: 1, foreignMissing: 1 });
});

test("texte source : résumé ou contenu d'abord, sinon PDF, coupé à une fin de phrase", () => {
  assert.equal(frenchSourceText({ summary: "Résumé.", pdfText: "PDF" }), "Résumé.");
  assert.equal(frenchSourceText({ pdfText: "  Un   deux. " }), "Un deux.");
  const long = frenchSourceText({ pdfText: "Phrase courte. ".repeat(300) }, 100);
  assert.ok(long.length <= 102 && long.endsWith("…"));
});

test("découpage pour le traducteur : morceaux bornés, paragraphes conservés", () => {
  const chunks = translationChunks(`${"Предложение. ".repeat(200)}\nВторой абзац.`, 300);
  assert.ok(chunks.every((chunk) => chunk.length <= 300));
  assert.equal(chunks.at(-1), "Второй абзац.");
  assert.ok(chunks.includes("\n"));
  assert.deepEqual(translationChunks("x".repeat(25), 10), ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
});

test("export : seulement les documents actifs sans résumé, texte du PDF tronqué", () => {
  const payload = buildFrenchSummaryRequest([ru, { ...fr, frSummary: "déjà" }, { id: "s", type: "document", title: "Scan", fileType: "application/pdf", pdfTextStatus: "empty" }, { ...ru, id: "x", pdfText: "я".repeat(9000) }], { generatedAt: new Date("2026-12-15T00:00:00Z") });
  assert.equal(payload.format, "padlet-resumes-fr-demande");
  assert.deepEqual(payload.documents.map((d) => d.id), ["a", "s", "x"]);
  assert.match(payload.documents[1].pdfText, /scanné/);
  assert.equal(payload.documents[2].pdfText.length, 6000);
  assert.ok(!("filePath" in payload.documents[0]) && !("fileUrl" in payload.documents[0]));
});

test("import : validation, mots-clés normalisés, résumés existants protégés", () => {
  const items = [ru, { ...fr, frSummary: "déjà" }, { id: "d", type: "deadline" }];
  const data = { format: FR_IMPORT_FORMAT, version: 1, documents: [
    { id: "a", frSummary: " Prière et jeunesse. ", frKeywords: ["prière", " jeunesse ", ""] },
    { id: "b", frSummary: "Nouveau" },
    { id: "zzz", frSummary: "?" },
    { id: "d", frSummary: "échéance" },
    { id: "a", frSummary: "doublon" },
    { id: "b2" }
  ] };
  const result = parseFrenchSummaryImport(data, items);
  assert.deepEqual(result.updates, [{ id: "a", title: ru.title, patch: { frSummary: "Prière et jeunesse.", frKeywords: "prière, jeunesse" } }]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.problems.length, 4);
  assert.equal(parseFrenchSummaryImport(data, items, { overwrite: true }).updates.length, 2);
  assert.match(parseFrenchSummaryImport({ format: "autre" }, items).problems[0], /non reconnu/);
  const tooLong = parseFrenchSummaryImport({ format: FR_IMPORT_FORMAT, documents: [{ id: "a", frSummary: "x".repeat(FR_SUMMARY_MAX + 1) }] }, items);
  assert.equal(tooLong.updates.length, 0);
});

test("recherche : le résumé français est indexé et cité sur la carte", () => {
  const item = { ...ru, frSummary: "Texte sur la prière des jeunes.", frKeywords: "prière, jeunesse" };
  assert.deepEqual(hiddenMatchFields(item, ["jeunesse"]), ["mots-clés en français"]);
  assert.match(frenchSnippet(item, ["priere"]), /prière/);
  assert.equal(frenchSnippet(item, ["vendredi"]), "");
  assert.equal(frenchSnippet(item, ["jeunesse"]), "mots-clés : prière, jeunesse");
  assert.equal(frenchSnippet(item, ["absent"]), "");
  assert.match(read("script.js"), /item\.frSummary, item\.frKeywords/);
});

test("règles et schéma : limites des champs français identiques partout", () => {
  assert.equal(STRING_LIMITS.frSummary, 5000);
  assert.equal(STRING_LIMITS.frKeywords, 1000);
  for (const file of ["firestore.rules", "firestore.rules.partage"]) assert.match(read(file), /optionalString\(data, 'frSummary', 5000\) && optionalString\(data, 'frKeywords', 1000\)/);
  assert.ok(ITEM_FIELDS.includes("frSummary") && ITEM_FIELDS.includes("frKeywords"));
});
