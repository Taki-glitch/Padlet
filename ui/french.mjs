// Résumés en français : traduction automatique dans le formulaire (traducteur intégré à Chrome, sans service externe),
// affichage dans la fenêtre de lecture, export/import des résumés rédigés hors du site.
// Les fonctions communes et l'état partagé arrivent par initialisation (voir initFrench dans script.js).
import { $ } from "./dom.mjs";
import { frenchSourceText, translationChunks, isRussianLike, frenchSummaryStats, buildFrenchSummaryRequest, parseFrenchSummaryImport, FR_SUMMARY_MAX } from "../modules/french.mjs";
import { extractFileText } from "./pdf.mjs";
import { downloadFile, logActivity } from "./settings.mjs";

let ctx;
let highlightSearchTerms, mergeItem, refreshAdminFirestoreSession, requireAdmin;
const translators = new Map();
let fileTextCache = { key: "", text: "" }, pendingImport = null;

// --- Fenêtre de lecture ---
export function renderReadFrench(item) {
    const section = $("read-french");
    const summary = item?.type === "document" ? String(item.frSummary || "").trim() : "", keywords = item?.type === "document" ? String(item.frKeywords || "").trim() : "";
    $("read-fr-summary").textContent = summary;
    $("read-fr-summary").classList.toggle("hidden", !summary);
    $("read-fr-keywords").textContent = keywords ? `Mots-clés : ${keywords}` : "";
    $("read-fr-keywords").classList.toggle("hidden", !keywords);
    section.classList.toggle("hidden", !summary && !keywords);
    if (summary || keywords) highlightSearchTerms(section);
}

// --- Traduction dans le formulaire ---
const translatorApi = () => globalThis.Translator;

async function detectLanguage(text) {
    if (isRussianLike(text)) return "ru";
    const Detector = globalThis.LanguageDetector;
    if (!Detector) return "";
    try {
        const detector = await Detector.create();
        const [best] = await detector.detect(text.slice(0, 1000));
        return best?.confidence > 0.5 ? best.detectedLanguage : "";
    } catch (error) {
        if (error?.name === "NotAllowedError") throw error;   // modèle à télécharger : Chrome exige un nouveau clic
        return "";
    }
}

async function translatorFor(sourceLanguage, status) {
    const key = `${sourceLanguage}>fr`;
    if (translators.has(key)) return translators.get(key);
    const Api = translatorApi();
    status("Recherche du traducteur de Chrome…");
    // Certains navigateurs exposent l'API sans jamais répondre : au-delà de 15 s, on la considère indisponible.
    const availability = await Promise.race([
        Api.availability({ sourceLanguage, targetLanguage: "fr" }),
        new Promise((resolve) => { window.setTimeout(() => resolve("unavailable"), 15000); })
    ]);
    if (availability === "unavailable") throw Object.assign(new Error(`Le traducteur de Chrome n’est pas disponible sur cet appareil pour cette langue (${sourceLanguage}). Écrivez le résumé en français à la main.`), { code: "unavailable" });
    if (availability !== "available") status("Téléchargement du traducteur par Chrome (une seule fois)…");
    const translator = await Api.create({
        sourceLanguage, targetLanguage: "fr",
        monitor(monitor) { monitor.addEventListener("downloadprogress", (event) => status(`Téléchargement du traducteur : ${Math.round((event.loaded || 0) * 100)} %`)); }
    });
    translators.set(key, translator);
    return translator;
}

async function formSourceText() {
    const fields = { summary: $("doc-summary").value, content: $("doc-content").value };
    let text = frenchSourceText(fields);
    if (text) return text;
    const file = $("doc-file").files[0];
    if (file && (file.type === "application/pdf" || /\.pdf$/i.test(file.name))) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (fileTextCache.key !== key) fileTextCache = { key, text: await extractFileText(file) };
        return frenchSourceText({ pdfText: fileTextCache.text });
    }
    const stored = ctx.items.find((item) => item.id === $("doc-id").value);
    return frenchSourceText({ pdfText: stored?.pdfText || "" });
}

async function translateForm() {
    const button = $("doc-fr-translate"), output = $("doc-fr-summary");
    const status = (message) => { $("doc-fr-status").textContent = message; };
    if (!translatorApi()) { status("Traduction automatique indisponible dans ce navigateur (il faut Chrome récent sur ordinateur). Écrivez le résumé en français à la main."); return; }
    if (output.value.trim() && !window.confirm("Remplacer le résumé en français déjà saisi par une traduction automatique ?")) return;
    button.disabled = true;
    try {
        status("Préparation du texte…");
        const text = await formSourceText();
        if (!text) { status("Rien à traduire : remplissez le résumé ou le contenu, ou choisissez un PDF contenant du texte."); return; }
        const language = await detectLanguage(text);
        if (language === "fr") { status("Le texte semble déjà en français : rien à traduire."); return; }
        if (!language) { status("Langue du texte non reconnue. Écrivez le résumé en français à la main."); return; }
        const translator = await translatorFor(language, status);
        const parts = [], chunks = translationChunks(text);
        for (const [index, chunk] of chunks.entries()) {
            status(`Traduction en cours (${index + 1}/${chunks.length})…`);
            parts.push(chunk === "\n" ? "\n" : await translator.translate(chunk));
        }
        output.value = parts.join(" ").replace(/ ?\n ?/g, "\n").trim().slice(0, FR_SUMMARY_MAX);
        status("Traduction automatique insérée : relisez-la, raccourcissez-la et ajoutez quelques mots-clés avant d’enregistrer.");
    } catch (error) {
        console.warn("Traduction impossible :", error);
        status(error?.name === "NotAllowedError"
            ? "Chrome demande un nouveau clic pour télécharger le traducteur : cliquez de nouveau sur « Traduire automatiquement »."
            : error?.code === "unavailable" ? error.message : `Traduction impossible (${error?.message || "erreur inconnue"}). Écrivez le résumé en français à la main.`);
    } finally { button.disabled = false; }
}

// --- Paramètres : état, export et import ---
export function updateFrenchStats() {
    const target = $("fr-summary-stats");
    if (!target) return;
    const { total, withFrench, foreignMissing } = frenchSummaryStats(ctx.items);
    target.textContent = total ? `${withFrench}/${total} document(s) ont un résumé en français.${foreignMissing ? ` ${foreignMissing} document(s) en russe n’en ont pas encore.` : ""}` : "Aucun document.";
}

function exportRequest() {
    if (!requireAdmin()) return;
    const payload = buildFrenchSummaryRequest(ctx.items);
    if (!payload.documentCount) { $("fr-import-status").textContent = "Tous les documents ont déjà un résumé en français."; return; }
    downloadFile(`padlet-resumes-a-rediger-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
    $("fr-import-status").textContent = `${payload.documentCount} document(s) exporté(s). Ce fichier contient le texte des documents : ne le transmettez qu’à une personne (ou un service) de confiance.`;
}

async function previewImport() {
    const preview = $("fr-import-preview"), run = $("fr-import-run"), file = $("fr-import-file").files[0];
    pendingImport = null; run.disabled = true; preview.textContent = ""; $("fr-import-status").textContent = "";
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { preview.textContent = "Fichier illisible : JSON attendu."; return; }
    const result = parseFrenchSummaryImport(data, ctx.items, { overwrite: $("fr-import-overwrite").checked });
    pendingImport = result;
    preview.textContent = [
        `${result.updates.length} résumé(s) à enregistrer.`,
        result.skipped.length ? `${result.skipped.length} ignoré(s) car déjà résumé(s) (cochez « Remplacer » pour les écraser).` : "",
        result.problems.length ? `Problèmes : ${result.problems.slice(0, 5).join(" · ")}${result.problems.length > 5 ? ` (+${result.problems.length - 5})` : ""}` : ""
    ].filter(Boolean).join(" ");
    run.disabled = !result.updates.length;
}

async function runImport() {
    if (!requireAdmin() || !pendingImport?.updates.length) return;
    const run = $("fr-import-run"), status = $("fr-import-status"), updates = pendingImport.updates;
    run.disabled = true;
    let done = 0; const failures = [];
    try {
        await refreshAdminFirestoreSession();
        for (const update of updates) {
            status.textContent = `Enregistrement ${done + failures.length + 1}/${updates.length} : ${update.title}`;
            try { await mergeItem(update.id, update.patch); done += 1; }
            catch (error) { console.error(error); failures.push(`« ${update.title} »`); }
        }
        status.textContent = `${done} résumé(s) en français enregistré(s).${failures.length ? ` Échec pour : ${failures.join(", ")}.` : ""}`;
        logActivity({ action: "document.frSummary", resourceType: "document", count: done });
    } catch (error) { status.textContent = `Import interrompu : ${error?.message || "erreur inconnue"}`; }
    finally { pendingImport = null; $("fr-import-file").value = ""; $("fr-import-preview").textContent = ""; updateFrenchStats(); }
}

export function initFrench(context) {
    ctx = context;
    ({ highlightSearchTerms, mergeItem, refreshAdminFirestoreSession, requireAdmin } = context);
    $("doc-fr-translate").addEventListener("click", translateForm);
    $("fr-export").addEventListener("click", exportRequest);
    $("fr-import-file").addEventListener("change", previewImport);
    $("fr-import-overwrite").addEventListener("change", previewImport);
    $("fr-import-run").addEventListener("click", runImport);
}
