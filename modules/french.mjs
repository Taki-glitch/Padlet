// Résumé et mots-clés en français d'un document (utile pour les documents en russe) : logique pure, testable sans navigateur.
// Les champs frSummary / frKeywords sont enregistrés avec la fiche et pris en compte par la recherche.
import { normalizeForSearch, buildSnippet } from "./pdftext.mjs";

export const FR_SUMMARY_MAX = 5000, FR_KEYWORDS_MAX = 1000;
export const FR_REQUEST_FORMAT = "padlet-resumes-fr-demande", FR_IMPORT_FORMAT = "padlet-resumes-fr";
const length = (text) => [...String(text)].length;

// Part de lettres cyrilliques parmi les lettres du texte (0 à 1).
export function cyrillicShare(text = "") {
    const letters = String(text).match(/\p{L}/gu) || [];
    if (!letters.length) return 0;
    return letters.filter((letter) => /\p{Script=Cyrillic}/u.test(letter)).length / letters.length;
}

export const isRussianLike = (text) => cyrillicShare(text) >= 0.3;

export function isFrenchCandidate(item) {
    return item?.type === "document" && !item.deletedAt;
}
export const hasFrenchSummary = (item) => Boolean(String(item?.frSummary || "").trim() || String(item?.frKeywords || "").trim());

// Un document « en langue étrangère » : titre, résumé, contenu ou texte du PDF majoritairement en cyrillique.
export function looksForeign(item) {
    return [item.title, item.summary, item.content, String(item.pdfText || "").slice(0, 3000)].some((text) => text && isRussianLike(text));
}

export function frenchSummaryStats(items) {
    const documents = items.filter(isFrenchCandidate);
    const withFrench = documents.filter(hasFrenchSummary).length;
    const foreignMissing = documents.filter((item) => !hasFrenchSummary(item) && looksForeign(item)).length;
    return { total: documents.length, withFrench, foreignMissing };
}

// Texte à traduire pour proposer un résumé : résumé, sinon contenu, sinon début du PDF. Coupé à une fin de phrase.
export function frenchSourceText({ summary = "", content = "", pdfText = "" } = {}, maxChars = 2500) {
    const source = [summary, content].map((text) => String(text || "").trim()).filter(Boolean).join("\n\n") || String(pdfText || "").replace(/\s+/g, " ").trim();
    if (source.length <= maxChars) return source;
    const cut = source.slice(0, maxChars), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("\n"));
    return `${(end > maxChars / 2 ? cut.slice(0, end + 1) : cut).trim()} …`;
}

// Découpe en morceaux d'au plus maxChars (par paragraphes puis phrases) : le traducteur du navigateur limite la taille d'une requête.
export function translationChunks(text, maxChars = 900) {
    const chunks = [];
    for (const paragraph of String(text || "").split(/\n+/).map((part) => part.trim()).filter(Boolean)) {
        let current = "";
        for (const sentence of paragraph.match(/[^.!?…]+[.!?…]*\s*/g) || [paragraph]) {
            if (current && current.length + sentence.length > maxChars) { chunks.push(current.trim()); current = ""; }
            if (sentence.length > maxChars) { for (let at = 0; at < sentence.length; at += maxChars) chunks.push(sentence.slice(at, at + maxChars).trim()); continue; }
            current += sentence;
        }
        if (current.trim()) chunks.push(current.trim());
        chunks.push("\n");
    }
    while (chunks.at(-1) === "\n") chunks.pop();
    return chunks;
}

// Fichier envoyé à Claude (ou à toute personne) pour rédiger les résumés : uniquement les documents sans résumé français.
export function buildFrenchSummaryRequest(items, { maxTextChars = 6000, onlyMissing = true, generatedAt = new Date() } = {}) {
    const documents = items.filter(isFrenchCandidate).filter((item) => !onlyMissing || !hasFrenchSummary(item)).map((item) => {
        const record = { id: item.id, title: item.title || "", date: item.date || "", theme: item.theme || "", tags: item.tags || "", fileName: item.fileName || "" };
        if (item.summary) record.summary = item.summary;
        if (item.content) record.content = String(item.content).slice(0, 2000);
        if (item.pdfText) record.pdfText = String(item.pdfText).slice(0, maxTextChars);
        else if (item.fileType === "application/pdf") record.pdfText = item.pdfTextStatus === "empty" ? "(PDF scanné : aucun texte)" : "(PDF non indexé)";
        if (item.frSummary) record.frSummary = item.frSummary;
        if (item.frKeywords) record.frKeywords = item.frKeywords;
        return record;
    });
    return {
        format: FR_REQUEST_FORMAT, version: 1, generatedAt: generatedAt.toISOString(), documentCount: documents.length,
        instructions: `Pour chaque document, rédiger en français « frSummary » (3 à 6 phrases, ${FR_SUMMARY_MAX} caractères max) et « frKeywords » (mots-clés séparés par des virgules), puis renvoyer {"format":"${FR_IMPORT_FORMAT}","version":1,"documents":[{"id","frSummary","frKeywords"}]}.`,
        documents
    };
}

// Lecture du fichier de résumés à importer. Ne modifie rien : renvoie les écritures à faire et les problèmes.
export function parseFrenchSummaryImport(data, items, { overwrite = false } = {}) {
    if (!data || typeof data !== "object" || data.format !== FR_IMPORT_FORMAT || !Array.isArray(data.documents)) {
        return { updates: [], skipped: [], problems: [`Fichier non reconnu : format « ${FR_IMPORT_FORMAT} » attendu.`] };
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    const updates = [], skipped = [], problems = [], seen = new Set();
    for (const [index, entry] of data.documents.entries()) {
        const label = entry?.id ? `« ${byId.get(entry.id)?.title || entry.id} »` : `entrée ${index + 1}`;
        if (!entry || typeof entry.id !== "string" || !byId.has(entry.id)) { problems.push(`${label} : document introuvable.`); continue; }
        if (seen.has(entry.id)) { problems.push(`${label} : présent deux fois.`); continue; }
        seen.add(entry.id);
        const target = byId.get(entry.id);
        if (!isFrenchCandidate(target)) { problems.push(`${label} : n’est pas un document actif.`); continue; }
        const frSummary = typeof entry.frSummary === "string" ? entry.frSummary.trim() : "";
        const keywords = Array.isArray(entry.frKeywords) ? entry.frKeywords.join(", ") : typeof entry.frKeywords === "string" ? entry.frKeywords : "";
        const frKeywords = keywords.split(/[,;\n]/).map((word) => word.trim()).filter(Boolean).join(", ");
        if (!frSummary && !frKeywords) { problems.push(`${label} : résumé et mots-clés vides.`); continue; }
        if (length(frSummary) > FR_SUMMARY_MAX) { problems.push(`${label} : résumé trop long (${FR_SUMMARY_MAX} caractères max).`); continue; }
        if (length(frKeywords) > FR_KEYWORDS_MAX) { problems.push(`${label} : mots-clés trop longs (${FR_KEYWORDS_MAX} caractères max).`); continue; }
        if (hasFrenchSummary(target) && !overwrite) { skipped.push(label); continue; }
        const patch = {};
        if (frSummary) patch.frSummary = frSummary;
        if (frKeywords) patch.frKeywords = frKeywords;
        updates.push({ id: entry.id, title: target.title || entry.id, patch });
    }
    return { updates, skipped, problems };
}

// Extrait du résumé français autour du terme recherché (affiché sur la carte quand la recherche le trouve là).
export function frenchSnippet(item, terms) {
    if (!terms?.length) return "";
    const summary = String(item.frSummary || ""), keywords = String(item.frKeywords || "");
    const inSummary = summary && buildSnippet(summary, terms, 80);
    if (inSummary) return inSummary;
    return keywords && terms.some((term) => normalizeForSearch(keywords).includes(term)) ? `mots-clés : ${keywords}` : "";
}
