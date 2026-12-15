// Formulaires d'ajout et de modification (document, échéance, élément de frise) et envoi des fichiers.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initForms dans script.js).
import { $ } from "./dom.mjs";
import { doc, deleteField } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { addRetentionMonths as addMonthsToDate, dateLabel, isDueForPurge } from "../supabase/functions/_shared/expiration.mjs";
import { checkUpload } from "../modules/files.mjs";
import { sha256Hex, findDuplicates } from "../modules/duplicates.mjs";
import { recurrenceFor } from "../modules/recurrence.mjs";
import { effectivelyShared } from "../modules/sharing.mjs";
import { timelineDate, timelineTitle, timelineBaseContent, timelineContent } from "./timeline.mjs";
import { logActivity } from "./settings.mjs";

let ctx;
let closeReadModal, createStorageFilePath, displayTheme, documentItems, indexPdfText, localDateValue, mergeItem, normalizeOrganizationValue, openReadModal, organizationOptions, refreshAdminFirestoreSession, refreshStorageUsage, requireAdmin, setStatus;

function updateExpirationPreview() {
    const months = Number($("doc-retention").value);
    const expiresAt = addMonthsToDate($("doc-date").value, months);
    const isPast = expiresAt && isDueForPurge(expiresAt, new Date().toISOString().slice(0, 10));
    $("expiration-preview").textContent = expiresAt
        ? `${months} mois à partir de la date du document : ${dateLabel(expiresAt)}. Le document reste disponible jusqu’à la fin de cette date.${isPast ? " Cette date est déjà passée ; une confirmation sera demandée avant l’enregistrement." : ""}`
        : months ? "Choisissez une date du document valide pour calculer l’échéance." : "Aucune durée de conservation : ce document ne sera pas supprimé automatiquement.";
}

function formSnapshot(form) {
    return JSON.stringify([...form.elements].map((control) => ({
        name: control.name || control.id,
        value: control.value,
        checked: control.checked,
        files: control.files ? [...control.files].map((file) => `${file.name}:${file.size}:${file.lastModified}`) : []
    })));
}

export function closeFormIfConfirmed(modal, form, baseline) {
    if (!modal.classList.contains("hidden") && formSnapshot(form) !== baseline && !window.confirm("Des modifications ne sont pas enregistrées. Fermer sans les enregistrer ?")) return false;
    modal.classList.add("hidden");
    return true;
}

export function openTimelineForm(item) {
    if (!requireAdmin()) return;
    $("timeline-item-id").value = item.id;
    $("timeline-date").value = timelineDate(item);
    $("timeline-title").value = timelineTitle(item);
    $("timeline-content").value = timelineContent(item);
    $("timeline-color").value = item.timelineColor || "";
    ctx.timelineFormBaseline = formSnapshot(ctx.timelineForm);
    ctx.timelineFormModal.classList.remove("hidden");
    $("timeline-date").focus();
}

function toggleTypeFields() {
    const isDocument = document.querySelector('input[name="item-type"]:checked').value === "document";
    $("document-fields").classList.toggle("hidden", !isDocument);
    $("deadline-fields").classList.toggle("hidden", isDocument);
    $("doc-date-label").textContent = isDocument ? "Date du document" : "Date de l’échéance";
    $("doc-theme").required = isDocument;
    $("doc-summary").required = isDocument;
}

export function openForm(item = null) {
    if (!requireAdmin()) return;
    ctx.docForm.reset();
    $("doc-id").value = item?.id || "";
    $("existing-file-url").value = item?.fileUrl || "";
    $("existing-file-path").value = item?.filePath || "";
    $("existing-file-name").value = item?.fileName || "";
    $("existing-file-type").value = item?.fileType || "";
    document.querySelector(`input[name="item-type"][value="${item?.type || "document"}"]`).checked = true;
    $("doc-pinned").checked = item?.pinned === true;
    $("doc-shared").checked = item ? effectivelyShared(item) : false;   // nouvelle fiche : non partagée par défaut ; ancienne fiche : état actuel (visible)
    $("doc-title").value = item?.title || ""; $("doc-date").value = item?.date || "";
    $("doc-theme").value = item?.theme || ""; $("doc-tags").value = item?.tags || ""; $("doc-collections").value = item?.collections || "";
    $("doc-summary").value = item?.summary || ""; $("doc-content").value = item?.content || "";
    $("doc-fr-summary").value = item?.frSummary || ""; $("doc-fr-keywords").value = item?.frKeywords || ""; $("doc-fr-status").textContent = "";
    $("doc-retention").value = item?.retentionMonths || "";
    $("deadline-color").value = item?.color || "#f97316"; $("deadline-description").value = item?.description || "";
    $("deadline-recurrence").value = item?.recurrence?.every || ""; $("deadline-until").value = item?.recurrence?.until || "";
    $("modal-title").textContent = item ? `Modifier ${item.type === "deadline" ? "l'échéance" : "le document"}` : "Ajouter un élément";
    toggleTypeFields(); updateExpirationPreview(); ctx.formModal.classList.remove("hidden"); $("doc-title").focus();
    ctx.docFormBaseline = formSnapshot(ctx.docForm);
}

export function canonicalTheme(value) {
    const entered = displayTheme(value);
    if (!entered) return "";
    const existing = organizationOptions(documentItems().map((item) => item.theme), displayTheme)
        .find(([key]) => key === normalizeOrganizationValue(entered));
    return existing ? existing[1] : entered;
}

async function uploadSelectedFile(id) {
    const file = $("doc-file").files[0];
    if (!file) return { fileUrl: $("existing-file-url").value, filePath: $("existing-file-path").value, fileName: $("existing-file-name").value, fileType: $("existing-file-type").value };
    if (!ctx.supabase) throw new Error("La configuration Supabase est absente.");
    const check = checkUpload(file, new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (!check.ok) throw new Error(check.reason);
    if (ctx.storageUsedBytes === null) await refreshStorageUsage();
    if (Number.isFinite(ctx.storageUsedBytes) && file.size > ctx.STORAGE_LIMIT_BYTES - ctx.storageUsedBytes) throw new Error("Espace de stockage insuffisant : ce fichier dépasse l’espace restant.");
    const filePath = createStorageFilePath(id, file.name);
    const { error } = await ctx.supabase.storage.from("documents").upload(filePath, file, {
        contentType: file.type || "application/octet-stream",
        upsert: false
    });
    if (error) throw error;
    // Bucket privé : on n'enregistre plus d'URL publique ; l'aperçu utilise une URL signée calculée depuis filePath.
    return { fileUrl: "", filePath, fileName: file.name, fileType: file.type, fileSize: file.size };
}

export async function removeSupabaseFile(filePath, throwOnError = false) {
    if (!ctx.supabase || !filePath || filePath.startsWith("padlet-files/")) return false;
    const { error } = await ctx.supabase.storage.from("documents").remove([filePath]);
    if (error) { console.warn("Le fichier Supabase n'a pas pu être supprimé.", error); if (throwOnError) throw error; return false; }
    return true;
}

function itemOrExistingPublishedAt(id) { return ctx.items.find((item) => item.id === id)?.publishedAt || new Date().toISOString(); }

function leaveTimelineForm(next) {
    const item = ctx.items.find((entry) => entry.id === $("timeline-item-id").value);
    if (item && closeFormIfConfirmed(ctx.timelineFormModal, ctx.timelineForm, ctx.timelineFormBaseline)) next(item);
}

// Champs de répétition d'une échéance d'après le formulaire (erreur claire si la date de fin est incohérente).
function recurrenceFields(id) {
    const result = recurrenceFor({ every: $("deadline-recurrence").value, until: $("deadline-until").value }, $("doc-date").value);
    if (!result) return { recurrence: deleteField(), seriesId: deleteField(), occurrence: deleteField() };
    if (result.error) throw new Error(result.error);
    const stored = ctx.items.find((entry) => entry.id === id);
    return { recurrence: result.recurrence, seriesId: stored?.seriesId || id, occurrence: stored?.occurrence || 0 };
}

// Fiche telle qu'enregistrée, sans les marqueurs deleteField() : le pré-contrôle des règles (indexation PDF) n'y voit que du texte.
const withoutSentinels = (item) => Object.fromEntries(Object.entries(item).filter(([, value]) => !(value && typeof value === "object" && !Array.isArray(value))));

// Résumé et mots-clés en français : champ vide = champ supprimé de la fiche (pas de texte vide stocké).
function frenchFields() {
    const frSummary = $("doc-fr-summary").value.trim();
    const frKeywords = $("doc-fr-keywords").value.split(/[,;\n]/).map((word) => word.trim()).filter(Boolean).join(", ");
    return { frSummary: frSummary || deleteField(), frKeywords: frKeywords || deleteField() };
}

export function initForms(context) {
    ctx = context;
    ({ closeReadModal, createStorageFilePath, displayTheme, documentItems, indexPdfText, localDateValue, mergeItem, normalizeOrganizationValue, openReadModal, organizationOptions, refreshAdminFirestoreSession, refreshStorageUsage, requireAdmin, setStatus } = context);
    ctx.docForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!requireAdmin()) return;
        const type = document.querySelector('input[name="item-type"]:checked').value;
        const id = $("doc-id").value || doc(ctx.itemsCollection).id;
        const retentionValue = $("doc-retention").value;
        const retentionMonths = retentionValue ? Number(retentionValue) : null;
        if (type === "document" && retentionValue && (!Number.isSafeInteger(retentionMonths) || retentionMonths < 1)) {
            setStatus("Choisissez une durée de conservation valide.", true);
            return;
        }
        const expiresAt = type === "document" && retentionMonths ? addMonthsToDate($("doc-date").value, retentionMonths) : null;
        if (type === "document" && retentionMonths && !expiresAt) {
            setStatus("La date d’expiration est invalide. Vérifiez la date du document et la durée de conservation.", true);
            return;
        }
        if (expiresAt && isDueForPurge(expiresAt, localDateValue(new Date()))) {
            if (!window.confirm(`La date d’expiration calculée est déjà passée (${dateLabel(expiresAt)}). La purge serveur pourra traiter ce document après son enregistrement. Voulez-vous continuer ?`)) return;
        }
        const submit = $("submit-item"); submit.disabled = true; submit.textContent = "Enregistrement…";
        let uploadedFilePath = "";
        try {
            await refreshAdminFirestoreSession();
            const selectedFile = type === "document" ? $("doc-file").files[0] : null;
            let fileHash = "";
            if (selectedFile) {
                fileHash = await sha256Hex(await selectedFile.arrayBuffer());
                const duplicates = findDuplicates(ctx.items, { sha256: fileHash, fileName: selectedFile.name, fileSize: selectedFile.size }, id);
                if (duplicates.length) {
                    const lines = duplicates.slice(0, 3).map(({ item: other, certainty }) => `• « ${other.title || other.fileName} » (${certainty === "identique" ? "fichier identique" : "même nom et même taille"})`).join("\n");
                    if (!window.confirm(`Ce fichier ressemble à un document déjà enregistré :\n${lines}\n\nEnregistrer quand même ?`)) { setStatus("Enregistrement annulé : doublon possible."); return; }
                }
            }
            const file = type === "document" ? await uploadSelectedFile(id) : { fileUrl: "", filePath: "", fileName: "", fileType: "" };
            if (selectedFile && fileHash) file.sha256 = fileHash;
            uploadedFilePath = $("doc-file").files[0] ? file.filePath : "";
            const oldFilePath = $("existing-file-path").value;
            const item = type === "document"
                ? { id, type, title: $("doc-title").value.trim(), date: $("doc-date").value, theme: canonicalTheme($("doc-theme").value), tags: $("doc-tags").value.trim(), collections: $("doc-collections").value.trim(), summary: $("doc-summary").value.trim(), content: $("doc-content").value.trim(), ...frenchFields(), publishedAt: itemOrExistingPublishedAt(id), retentionMonths, expiresAt, color: deleteField(), description: deleteField(), ...file }
                : { id, type, title: $("doc-title").value.trim(), date: $("doc-date").value, color: $("deadline-color").value, description: $("deadline-description").value.trim(), ...recurrenceFields(id), theme: deleteField(), tags: deleteField(), collections: deleteField(), summary: deleteField(), content: deleteField(), publishedAt: deleteField(), retentionMonths: deleteField(), expiresAt: deleteField(), fileUrl: deleteField(), filePath: deleteField(), fileName: deleteField(), fileType: deleteField(), fileSize: deleteField(), frSummary: deleteField(), frKeywords: deleteField() };
            if (type === "document" && item.expiresAt && item.expiresAt < new Date().toISOString().slice(0, 10) && !window.confirm("L’échéance de ce document est déjà passée : il sera supprimé à la prochaine purge automatique. Enregistrer quand même ?")) throw new Error("Enregistrement annulé : modifiez la date du document ou la durée de conservation.");
            const wasNew = !ctx.items.some((entry) => entry.id === id), previousPath = ctx.items.find((entry) => entry.id === id)?.filePath;
            item.shared = $("doc-shared").checked;
            item.pinned = $("doc-pinned").checked ? true : deleteField();
            await mergeItem(id, item);
            await logActivity({ action: wasNew ? "document.create" : "document.update", resourceType: type, resourceId: id, label: item.title });
            if (item.filePath && item.filePath !== previousPath) {
                if (ctx.isPdfItem(item)) indexPdfText(withoutSentinels(item)).catch((error) => console.warn("Indexation PDF impossible.", error));
                else if (previousPath) mergeItem(id, { pdfText: deleteField(), pdfTextStatus: deleteField() }).catch(() => {});
            }
            if (type === "deadline" || (file.filePath && file.filePath !== oldFilePath)) await removeSupabaseFile(oldFilePath);
            ctx.formModal.classList.add("hidden"); setStatus("Élément enregistré en ligne."); await refreshStorageUsage();
        } catch (error) {
            console.error(error);
            await removeSupabaseFile(uploadedFilePath);
            setStatus(error instanceof Error && error.message ? error.message : "Impossible d'enregistrer. Vérifiez votre configuration Firebase, Supabase et leurs règles.", true);
            await refreshStorageUsage();
        }
        finally { submit.disabled = false; submit.textContent = "Enregistrer"; }
    });
    ctx.timelineForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!requireAdmin()) return;
        const id = $("timeline-item-id").value;
        const item = ctx.items.find((entry) => entry.id === id);
        if (!item) { setStatus("Cet événement n’existe plus.", true); ctx.timelineFormModal.classList.add("hidden"); return; }
        const submit = $("submit-timeline-form"); submit.disabled = true; submit.textContent = "Enregistrement…";
        const date = $("timeline-date").value;
        const title = $("timeline-title").value.trim();
        const content = $("timeline-content").value.trim();
        try {
            await refreshAdminFirestoreSession();
            await mergeItem(id, {
                timelineDate: date === item.date ? "" : date,
                timelineTitle: title === item.title ? "" : title,
                timelineContent: content === timelineBaseContent(item) ? "" : content,
                timelineColor: $("timeline-color").value
            });
            ctx.timelineFormModal.classList.add("hidden");
            setStatus("Personnalisation de la frise enregistrée.");
        } catch (error) {
            console.error(error);
            setStatus("Impossible d’enregistrer la personnalisation de la frise.", true);
        } finally { submit.disabled = false; submit.textContent = "Enregistrer"; }
    });
    document.querySelectorAll('input[name="item-type"]').forEach((input) => input.addEventListener("change", toggleTypeFields));
    $("doc-date").addEventListener("change", updateExpirationPreview);
    $("doc-retention").addEventListener("change", updateExpirationPreview);
    $("close-form").addEventListener("click", () => closeFormIfConfirmed(ctx.formModal, ctx.docForm, ctx.docFormBaseline));
    $("cancel-form").addEventListener("click", () => closeFormIfConfirmed(ctx.formModal, ctx.docForm, ctx.docFormBaseline));
    $("close-read").addEventListener("click", closeReadModal);
    $("close-timeline-form").addEventListener("click", () => closeFormIfConfirmed(ctx.timelineFormModal, ctx.timelineForm, ctx.timelineFormBaseline));
    $("cancel-timeline-form").addEventListener("click", () => closeFormIfConfirmed(ctx.timelineFormModal, ctx.timelineForm, ctx.timelineFormBaseline));
    $("timeline-open-item").addEventListener("click", () => leaveTimelineForm((item) => openReadModal(item)));
    $("timeline-edit-item").addEventListener("click", () => leaveTimelineForm((item) => openForm(item)));
}
