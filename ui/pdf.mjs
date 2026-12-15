// Recherche dans le contenu des PDF : chargement de pdf.js, extraction et indexation.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initPdf dans script.js).
import { $ } from "./dom.mjs";
import { ruleViolations, effectiveDocument } from "../modules/rules-check.mjs";
import { extractPdfText, buildSnippet, loadFirst, pdfIndexSummary, needsPdfIndexing } from "../modules/pdftext.mjs";
import { readStorageFile, logActivity } from "./settings.mjs";

let ctx;
let mergeItem, normalizeSearchText, refreshAdminFirestoreSession, requireAdmin;
let foldedPdfCache;

export function foldedPdfText(item) {
    if (!item.pdfText) return "";
    if (!foldedPdfCache.has(item)) foldedPdfCache.set(item, ` ${normalizeSearchText(item.pdfText)}`);
    return foldedPdfCache.get(item);
}

export function pdfSnippetFor(item) {
    const terms = normalizeSearchText(ctx.searchInput.value).trim().split(/\s+/).filter(Boolean);
    return terms.length && item.pdfText ? buildSnippet(item.pdfText, terms) : "";
}

let pdfjsPromise = null;

const PDFJS_BASES = ["https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/", "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/"];

function loadPdfjs() {   // chargé seulement à l'indexation (pdf.js 4.4.168, licence Apache-2.0, deux sources) ; worker via un Blob pour contourner la restriction d'origine
    pdfjsPromise ||= loadFirst(PDFJS_BASES.map((base) => async () => {
        const pdfjs = await import(`${base}pdf.min.mjs`);
        pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([`import "${base}pdf.worker.min.mjs";`], { type: "text/javascript" }));
        return pdfjs;
    }));
    pdfjsPromise.catch(() => { pdfjsPromise = null; });
    return pdfjsPromise;
}

// Texte d'un PDF choisi dans le formulaire (pas encore envoyé) : sert à proposer un résumé traduit.
export async function extractFileText(file, maxChars = 6000) {
    const result = await extractPdfText(new Uint8Array(await file.arrayBuffer()), loadPdfjs, { maxPages: 8, maxChars });
    return result.text;
}

function pdfError(error, code, message) { const failure = new Error(message ?? error?.message ?? "erreur inconnue"); failure.code = code; failure.cause = error; return failure; }

export async function indexPdfText(item) {
    let bytes;
    try { bytes = await readStorageFile(item.filePath); }
    catch (error) { throw pdfError(error, "storage-read", `lecture du fichier impossible (${error?.message || "inconnue"})`); }
    let result;
    try { result = await extractPdfText(bytes, loadPdfjs); }
    catch (error) {
        console.warn("Extraction PDF impossible :", error);
        const libraryProblem = error?.code === "pdfjs-load" || /worker|dynamically imported|Failed to fetch/i.test(String(error?.message));
        throw pdfError(error, libraryProblem ? "pdfjs-load" : "extract-failed", libraryProblem ? "bibliothèque de lecture des PDF non chargée" : `PDF illisible (${error?.message || "inconnu"})`);
    }
    // Les règles valident le document résultant : on vérifie avant d'écrire pour nommer le champ fautif.
    const patch = { pdfText: result.text, pdfTextStatus: result.status };
    const problems = ruleViolations(effectiveDocument(item, patch));
    if (problems.length) throw pdfError(null, "rules-precheck", `les règles Firestore refuseraient toute écriture sur cette fiche : ${problems.join(" ; ")}`);
    await mergeItem(item.id, patch);
    return result.status;
}

let pdfIndexRunning = false;

export function updatePdfIndexSummary() {
    if (pdfIndexRunning) return;
    const summary = pdfIndexSummary(ctx.items.filter(ctx.isPdfItem));
    $("pdf-index-status").textContent = summary.total ? `${summary.total} PDF · ${summary.ok} indexé(s) · ${summary.empty} sans texte (scanné) · ${summary.todo} à indexer.` : "Aucun PDF.";
}

export function initPdf(context) {
    ctx = context;
    ({ mergeItem, normalizeSearchText, refreshAdminFirestoreSession, requireAdmin } = context);
    foldedPdfCache = new WeakMap();
    $("pdf-index-run").addEventListener("click", async () => {
        if (!requireAdmin() || !ctx.supabase) return;
        const status = $("pdf-index-status"), button = $("pdf-index-run"), todo = ctx.items.filter((item) => ctx.isPdfItem(item) && needsPdfIndexing(item));
        if (!todo.length) { status.textContent = "Tous les PDF sont déjà indexés."; return; }
        button.disabled = true; pdfIndexRunning = true;
        const counts = { ok: 0, empty: 0 }, unreadable = [], failures = [];
        try {
            await refreshAdminFirestoreSession();
            for (const [index, item] of todo.entries()) {
                status.textContent = `Indexation ${index + 1}/${todo.length} : ${item.title || item.id}`;
                try { counts[await indexPdfText(item)] += 1; }
                catch (error) {
                    console.error("Indexation impossible pour", item.id, error?.code, error);
                    const label = `« ${item.title || item.id} »`;
                    if (error?.code === "extract-failed") { unreadable.push(label); continue; }
                    failures.push(`${label} : ${error?.message || "erreur inconnue"}`);
                    if (error?.code === "pdfjs-load" || failures.length >= 3) break;   // inutile d'insister : même cause pour tous les PDF
                }
            }
            const stopped = failures.length ? "Arrêté" : "Terminé";
            status.textContent = `${stopped} : ${counts.ok} indexé(s), ${counts.empty} sans texte (PDF scanné), ${unreadable.length} illisible(s), ${failures.length} problème(s).${unreadable.length ? ` Illisibles : ${unreadable.join(", ")}.` : ""}${failures.length ? ` ${failures.join(" · ")}` : ""}`;
            logActivity({ action: "pdf.index", resourceType: "document", count: counts.ok });
        } catch (error) { console.error(error); status.textContent = `Indexation interrompue : ${error.message || "erreur inconnue"}`; }
        finally { button.disabled = false; pdfIndexRunning = false; }
    });
}
