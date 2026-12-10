// Écran « Paramètres » et fenêtres d'administration : partage, avis, contrôle des fiches, double authentification, mot de passe, conservation, utilisateurs, préférences, sauvegarde, corbeille, journal.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initSettings dans script.js).
import { $ } from "./dom.mjs";
import { collection, doc, deleteDoc, deleteField, addDoc, getDoc, getDocs, query, orderBy, limit, serverTimestamp, Timestamp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { addRetentionMonths as addMonthsToDate, dateLabel, isCivilDate, daysUntil, isDueForPurge, parseCivilDate } from "../supabase/functions/_shared/expiration.mjs";
import { personalPreferencesStorageKey } from "../modules/preferences.mjs";
import { normalizeUsername } from "../modules/auth.mjs";
import { deleteDocumentAndFile } from "../modules/data.mjs";
import { buildMetadataExportPayload } from "../modules/admin.mjs";
import { buildBackup, parseBackup, planRestore, executeRestore, uploadOrReuseFile, MAX_BACKUP_ARCHIVE_BYTES } from "../modules/backup.mjs";
import { trashDaysLeft } from "../modules/trash.mjs";
import { reconcile } from "../modules/reconcile.mjs";
import { buildActivityEvent, ACTIVITY_RETENTION_DAYS } from "../modules/activity.mjs";
import { APP_VERSION } from "../modules/version.mjs";
import { validatePasswordChange } from "../modules/password.mjs";
import { toCsv, ACTIVITY_COLUMNS } from "../modules/csv.mjs";
import { cleanTotpCode, validateTotpCode, verifiedTotpFactor } from "../modules/mfa.mjs";
import { auditItems } from "../modules/schema.mjs";
import { FEEDBACK_TYPES, validateFeedback } from "../modules/feedback.mjs";
import { restoreChanges, sharingMigrationPlan, SHARING_ENFORCED } from "../modules/sharing.mjs";

let ctx;
let applyAppearance, closeGuide, createEmpty, createStorageFilePath, documentItems, formatMegabytes, isAdmin, localDateValue, mergeItem, normalizeSearchText, refreshAdminFirestoreSession, refreshStorageUsage, removeSupabaseFile, render, requireAdmin, savePersonalPreferences, setAccountMenu, setStatus, signOutCurrentUser, sortDocuments, timelineTitle;

// --- Partage avec les utilisateurs (administrateur) : résumé et « préparation » des anciennes fiches (voir docs/PARTAGE.md).
export function updateSharingSummary() {
    const el = $("sharing-summary");
    if (!isAdmin()) { el.textContent = ""; return; }
    const plan = sharingMigrationPlan(ctx.items, ctx.trashItems);
    const { alreadyShared, alreadyPrivate } = plan.counts;
    el.textContent = `Partagées : ${alreadyShared} · Non partagées : ${alreadyPrivate} · À préparer : ${plan.writes.length}. Filtre côté utilisateurs : ${SHARING_ENFORCED ? "actif" : "pas encore activé"}.`;
}

// --- Donner un avis : enregistré dans la collection Firestore « feedback » (lisible seulement par les administrateurs).
// Le succès n'est annoncé qu'après la confirmation de Firestore ; sans règle publiée, l'envoi échoue et le dit.
let lastFeedbackAt = 0;

function setFeedbackStatus(message, isError = false) { const el = $("feedback-status"); el.textContent = message; el.classList.toggle("error", isError); }

function closeFeedback() { $("feedback-form").reset(); setFeedbackStatus(""); $("feedback-modal").classList.add("hidden"); }

// --- Authentification à deux étapes (code d'une application d'authentification, protocole TOTP de Supabase Auth) ---
export function askMfaCode(factorId) {
    return new Promise((resolve) => {
        const modal = $("mfa-modal"), input = $("mfa-login-code"), status = $("mfa-login-status"), verify = $("mfa-login-verify"), cancel = $("mfa-login-cancel");
        input.value = ""; status.textContent = ""; modal.classList.remove("hidden"); input.focus();
        const finish = (ok) => { modal.classList.add("hidden"); verify.onclick = null; cancel.onclick = null; resolve(ok); };
        cancel.onclick = () => finish(false);
        verify.onclick = async () => {
            const problem = validateTotpCode(input.value);
            if (problem) { status.textContent = problem; return; }
            verify.disabled = true;
            try {
                const { data: challenge, error: challengeError } = await ctx.supabase.auth.mfa.challenge({ factorId });
                if (challengeError) throw challengeError;
                const { error } = await ctx.supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code: cleanTotpCode(input.value) });
                if (error) throw error;
                finish(true);
            } catch (error) { status.textContent = "Code incorrect ou expiré. Réessayez."; }
            finally { verify.disabled = false; }
        };
    });
}

let pendingMfaFactor = "";

async function refreshMfaStatus() {
    if (!ctx.supabase || !ctx.currentUser) return;
    try {
        const { data } = await ctx.supabase.auth.mfa.listFactors();
        const active = verifiedTotpFactor(data);
        $("mfa-status").textContent = active ? "Activée : un code est demandé à chaque connexion." : "Désactivée : seul le mot de passe est demandé.";
        $("mfa-enroll").classList.toggle("hidden", Boolean(active)); $("mfa-disable").classList.toggle("hidden", !active);
    } catch (error) { $("mfa-status").textContent = "État indisponible (authentification à deux étapes non activée dans Supabase ?)."; }
}

// --- Changement de mot de passe personnel : réauthentification (mot de passe actuel), puis Supabase Auth.
// Le mot de passe n'est jamais stocké ni journalisé ; le succès n'est affiché qu'après la réponse du serveur.
function setPasswordStatus(message, isError = false) { const el = $("password-status"); el.textContent = message; el.classList.toggle("error", isError); }

export function closePasswordModal() { $("password-form").reset(); setPasswordStatus(""); for (const id of ["password-current", "password-new", "password-confirm"]) $(id).type = "password"; $("password-modal").classList.add("hidden"); $("btn-change-password").focus(); }

export function expirationDate(item) {
    if (item.type !== "document") return "";
    if (item.expiresAt) return parseCivilDate(item.expiresAt) ? item.expiresAt : "";
    return addMonthsToDate(item.date, Number(item.retentionMonths));
}

export function expirationConsistency(item) {
    if (item.type !== "document" || !isAdmin()) return "";
    const rawMonths = item.retentionMonths;
    const hasExpiry = item.expiresAt !== undefined && item.expiresAt !== null && item.expiresAt !== "";
    if (rawMonths === undefined || rawMonths === null || rawMonths === "") {
        return hasExpiry ? "Durée de conservation absente alors qu’une date d’échéance est enregistrée." : "";
    }
    const months = Number(rawMonths);
    const calculated = Number.isInteger(months) && months > 0 ? addMonthsToDate(item.date, months) : null;
    if (!calculated) return "Durée ou date du document invalide : vérifiez l’échéance enregistrée.";
    if (!hasExpiry || !parseCivilDate(item.expiresAt) || item.expiresAt !== calculated) {
        return `Échéance incohérente : la durée de ${months} mois donne le ${dateLabel(calculated)}, mais la valeur enregistrée diffère.`;
    }
    return "";
}

export function expirationLabel(item) {
    const days = daysUntil(expirationDate(item));
    if (days === null || days < 0 || days > 30) return "";
    if (days === 0) return "Expire aujourd'hui";
    if (days === 1) return "Expire demain";
    return `Expire dans ${days} jours`;
}

export function renderAdminExpirationReview() {
    const container = $("admin-expiration-list");
    if (!isAdmin()) { container.replaceChildren(); return; }
    const scheduled = documentItems()
        .filter((item) => item.retentionMonths !== undefined && item.retentionMonths !== null && item.retentionMonths !== "" || item.expiresAt !== undefined && item.expiresAt !== null && item.expiresAt !== "")
        .sort((a, b) => String(a.expiresAt || "9999-99-99").localeCompare(String(b.expiresAt || "9999-99-99")));
    container.replaceChildren();
    if (!scheduled.length) {
        container.append(createEmpty("Aucun document ne comporte de durée ou de date de suppression automatique."));
        return;
    }
    scheduled.forEach((item) => {
        const row = document.createElement("article"); row.className = "admin-expiration-row";
        const title = document.createElement("strong"); title.textContent = item.title || "Sans titre";
        const rawMonths = item.retentionMonths;
        const months = Number(rawMonths);
        const retentionLabel = rawMonths === undefined || rawMonths === null || rawMonths === ""
            ? "Non définie"
            : Number.isSafeInteger(months) && months > 0 ? `${months} mois` : `Valeur invalide (${String(rawMonths)})`;
        const details = document.createElement("p"); details.textContent = `Date documentaire : ${dateLabel(item.date)} · Durée : ${retentionLabel} · Date d’expiration enregistrée : ${item.expiresAt || "Non définie"}`;
        const warning = expirationConsistency(item);
        const state = document.createElement("p");
        state.className = warning ? "admin-expiration-warning" : "admin-expiration-ok";
        const days = daysUntil(item.expiresAt);
        const schedule = days === null
            ? "Aucune date d’expiration exploitable : la fonction serveur ne doit pas supprimer ce document sur cette valeur."
            : days < 0
                ? "Date dépassée : la purge serveur pourra traiter le document lors d’un passage planifié si les champs concordent."
                : days === 0
                    ? "Échéance valable jusqu’à la fin de cette date ; la purge quotidienne intervient lors d’un passage ultérieur."
                    : `Échéance à venir : le document ne doit pas être purgé avant le ${dateLabel(item.expiresAt)}.`;
        state.textContent = warning ? `${warning} ${schedule}` : schedule;
        row.append(title, details, state);
        if (warning && isCivilDate(item.date) && Number.isSafeInteger(months) && months > 0) {
            const correctedDate = addMonthsToDate(item.date, months);
            if (correctedDate) {
                const repair = document.createElement("button"); repair.type = "button"; repair.textContent = "Recalculer l’échéance";
                repair.addEventListener("click", async () => {
                    const past = isDueForPurge(correctedDate, localDateValue(new Date()));
                    const confirmation = `Remplacer ${item.expiresAt || "aucune date enregistrée"} par ${correctedDate}${past ? " (déjà passée : la purge pourra supprimer le document lors de son prochain passage)" : ""} ?`;
                    if (!window.confirm(confirmation)) return;
                    repair.disabled = true;
                    try {
                        await refreshAdminFirestoreSession();
                        await mergeItem(item.id, { expiresAt: correctedDate });
                        await logActivity({ action: "document.expiry-recalculate", resourceType: "document", resourceId: item.id, label: item.title });
                        setStatus(`Échéance corrigée au ${dateLabel(correctedDate)}.`);
                    } catch (error) { console.error("Correction d’échéance impossible.", error); setStatus("Impossible de corriger l’échéance.", true); }
                    finally { repair.disabled = false; }
                });
                row.append(repair);
            }
        }
        container.append(row);
    });
}

async function exportDocumentMetadata() {
    if (!requireAdmin()) return;
    const button = $("export-document-metadata");
    const status = $("backup-export-status");
    button.disabled = true;
    status.textContent = "Préparation de l’export…";
    try {
        await refreshAdminFirestoreSession();
        const payload = buildMetadataExportPayload(sortDocuments(documentItems()));
        const { documents } = payload;
        const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }));
        const download = document.createElement("a");
        download.href = blobUrl;
        download.download = `padlet-metadonnees-${new Date().toISOString().slice(0, 10)}.json`;
        download.click();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        status.textContent = `Export créé : ${documents.length} document${documents.length === 1 ? "" : "s"}. Il contient les métadonnées et chemins/URL des fichiers, pas les objets eux-mêmes ; il ne constitue pas une sauvegarde complète des fichiers.`;
    } catch (error) {
        console.error("Export des métadonnées impossible.", error);
        status.textContent = error instanceof Error && error.message ? error.message : "L’export n’a pas pu être généré.";
    } finally { button.disabled = false; }
}

async function callAdminUsers(action, payload = {}) {
    if (!requireAdmin()) throw new Error("Accès administrateur requis.");
    const { data: { session }, error: sessionError } = await ctx.supabase.auth.getSession();
    if (sessionError || !session || session.user.id !== ctx.currentUser?.id) throw new Error("Session Supabase invalide. Reconnectez-vous.");
    const { data, error } = await ctx.supabase.functions.invoke("admin-users", { body: { action, ...payload }, headers: { Authorization: `Bearer ${session.access_token}` } });
    if (action !== "list") await logActivity({ action: `user.${action}`, resourceType: "user", resourceId: typeof payload.id === "string" ? payload.id : "", result: error || data?.error ? "failure" : "success" });
    if (error) {
        // Le serveur répond 400 avec { error: "…" } : on lit ce message au lieu du texte générique de la bibliothèque.
        let detail = "";
        try { detail = (await error.context?.json?.())?.error || ""; } catch { /* corps illisible : message générique */ }
        throw new Error(detail || error.message || "Erreur du serveur.");
    }
    if (data?.error) throw new Error(data.error);
    return data;
}

function setAdminUsersStatus(message, isError = false) {
    const element = $("admin-users-status");
    element.textContent = message;
    element.classList.toggle("error", isError);
}

async function renderAdminUsers() {
    const list = $("admin-users-list");
    list.replaceChildren(createEmpty("Chargement des utilisateurs…"));
    try {
        const { users = [] } = await callAdminUsers("list");
        list.replaceChildren();
        if (!users.length) { list.append(createEmpty("Aucun utilisateur.")); return; }
        users.forEach((user) => {
            const row = document.createElement("div"); row.className = "admin-user-row";
            const username = document.createElement("strong"); username.textContent = user.username;
            const role = document.createElement("select");
            ["user", "admin"].forEach((value) => { const option = document.createElement("option"); option.value = value; option.textContent = value === "admin" ? "Administrateur" : "Utilisateur"; option.selected = user.role === value; role.append(option); });
            const save = document.createElement("button"); save.type = "button"; save.textContent = "Rôle";
            save.addEventListener("click", async () => {
                try {
                    await callAdminUsers("update", { id: user.id, role: role.value });
                    setAdminUsersStatus(`Rôle de ${user.username} mis à jour.`);
                    if (user.id === ctx.currentUser?.id) await signOutCurrentUser("Votre rôle a changé. Reconnectez-vous pour obtenir les nouvelles permissions.");
                    else await renderAdminUsers();
                } catch (error) { console.error(error); setAdminUsersStatus(`Impossible de modifier le rôle : ${error?.message || "erreur inconnue"}`, true); }
            });
            const reset = document.createElement("button"); reset.type = "button"; reset.textContent = "Mot de passe";
            reset.addEventListener("click", async () => {
                $("admin-reset-user-id").value = user.id;
                $("admin-reset-password-title").textContent = `Nouveau mot de passe pour ${user.username}`;
                $("admin-reset-password-form").classList.remove("hidden");
                $("admin-reset-password").focus();
            });
            const remove = document.createElement("button"); remove.type = "button"; remove.className = "delete"; remove.textContent = "Supprimer"; remove.disabled = user.id === ctx.currentUser?.id;
            remove.addEventListener("click", async () => {
                if (!window.confirm(`Supprimer définitivement l’utilisateur « ${user.username} » ?`)) return;
                try { await callAdminUsers("delete", { id: user.id }); setAdminUsersStatus(`Utilisateur ${user.username} supprimé.`); await renderAdminUsers(); }
                catch (error) { console.error(error); setAdminUsersStatus(`Impossible de supprimer l’utilisateur : ${error?.message || "erreur inconnue"}`, true); }
            });
            row.append(username, role, save, reset, remove); list.append(row);
        });
    } catch (error) { console.error(error); list.replaceChildren(createEmpty("Impossible de charger les utilisateurs.")); setAdminUsersStatus(error instanceof Error ? error.message : "Impossible de charger les utilisateurs.", true); }
}

// --- Sauvegarde complète et restauration (modules/backup.mjs) ---
export async function readStorageFile(path, item) {
    if (String(path).startsWith("padlet-files/")) {
        let url;
        try { url = new URL(item?.fileUrl || ""); } catch { throw new Error("Fichier hérité de Firebase Storage sans URL lisible."); }
        if (!new Set(["firebasestorage.googleapis.com", "storage.googleapis.com"]).has(url.hostname)) throw new Error("URL de fichier hérité non autorisée pour la sauvegarde.");
        const response = await fetch(url.href);
        if (!response.ok) throw new Error(`Téléchargement du fichier hérité impossible (HTTP ${response.status}).`);
        if (!new Set(["firebasestorage.googleapis.com", "storage.googleapis.com"]).has(new URL(response.url).hostname)) throw new Error("Le fichier hérité a redirigé vers un domaine non autorisé.");
        return new Uint8Array(await response.arrayBuffer());
    }
    const { data, error } = await ctx.supabase.storage.from("documents").download(path);
    if (error) throw error;
    return new Uint8Array(await data.arrayBuffer());
}

let pendingRestore = null;

function restorePlan() { return planRestore({ items: pendingRestore.items, report: pendingRestore.report, existingIds: new Set([...ctx.items, ...ctx.trashItems].map((entry) => entry.id)), mode: $("restore-mode").value }); }

function renderRestorePreview() {
    const preview = $("restore-preview"), run = $("restore-run");
    if (!pendingRestore) { preview.textContent = ""; run.disabled = true; return; }
    const plan = restorePlan(), count = (action) => plan.filter((step) => step.action === action).length;
    const blocked = plan.filter((step) => step.action === "blocked");
    preview.textContent = `Archive du ${dateLabel(String(pendingRestore.manifest.createdAt).slice(0, 10))} : ${plan.length} fiche(s). À créer : ${count("create")} · Copies : ${count("copy")} · Déjà présentes (ignorées) : ${count("skip")} · Bloquées : ${blocked.length}.` + blocked.slice(0, 5).map((step) => ` [${step.item?.title || step.item?.id} : ${step.reason}]`).join("");
    run.disabled = count("create") + count("copy") === 0;
}

// --- Corbeille et cohérence (modules/trash.mjs, modules/reconcile.mjs) ---
let isDue;

export function renderTrash() {
    const list = $("trash-list");
    list.replaceChildren();
    if (!ctx.trashItems.length) { list.append(createEmpty("La corbeille est vide.")); $("trash-purge").disabled = true; return; }
    [...ctx.trashItems].sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt))).forEach((item) => {
        const left = trashDaysLeft(item), row = document.createElement("div"); row.className = "dashboard-list-item";
        const title = document.createElement("strong"); title.textContent = item.type === "deadline" ? timelineTitle(item) || "Sans titre" : item.title || "Sans titre";
        const info = document.createElement("small");
        info.textContent = left === null ? "Date de suppression illisible : conservé" : left > 0 ? `Supprimé le ${dateLabel(String(item.deletedAt).slice(0, 10))} · suppression définitive possible dans ${left} jour${left > 1 ? "s" : ""}` : "Délai de 30 jours écoulé";
        const restore = document.createElement("button"); restore.type = "button"; restore.textContent = "Restaurer";
        restore.addEventListener("click", () => restoreFromTrash(item));
        row.append(title, info, restore); list.append(row);
    });
    $("trash-purge").disabled = !ctx.trashItems.some(isDue);
}

async function restoreFromTrash(item) {
    if (!requireAdmin()) return;
    const status = $("trash-status");
    try {
        await refreshAdminFirestoreSession();
        await mergeItem(item.id, { deletedAt: deleteField(), deletedBy: deleteField(), ...restoreChanges(item).set, sharedBeforeTrash: deleteField() });
        await logActivity({ action: "document.restore", resourceType: item.type === "deadline" ? "deadline" : "document", resourceId: item.id, label: item.title });
        status.textContent = `« ${item.title || "Élément"} » a été restauré.`;
    } catch (error) { console.error(error); status.textContent = `Restauration impossible : ${error.message || "erreur inconnue"}`; }
}

async function listObjectPaths(path = "") {
    const out = []; let offset = 0;
    while (true) {
        const { data, error } = await ctx.supabase.storage.from("documents").list(path, { limit: 1000, offset });
        if (error) throw error;
        for (const entry of data) {
            const full = path ? `${path}/${entry.name}` : entry.name;
            if (entry.id) out.push({ path: full, size: Number(entry.metadata?.size || 0), createdAt: entry.created_at || entry.updated_at });
            else out.push(...await listObjectPaths(full));
        }
        if (data.length < 1000) break;
        offset += data.length;
    }
    return out;
}

// --- Journal d'activité (modules/activity.mjs) : écriture au mieux, sans jamais bloquer l'opération principale ---
export async function logActivity(event) {
    if (!isAdmin() || !ctx.currentUser?.id) return;
    try {
        await addDoc(collection(ctx.db, "activityLog"), { ...buildActivityEvent(event, ctx.currentUser.id), at: serverTimestamp(), expireAt: Timestamp.fromDate(new Date(Date.now() + ACTIVITY_RETENTION_DAYS * 86400000)) });
    } catch (error) { console.warn("Journal d’activité indisponible (règles Firestore non publiées ?).", error?.code || error); }
}

let activityEntries = [];

function filteredActivity() {
    const needle = normalizeSearchText($("activity-filter").value).trim();
    return needle ? activityEntries.filter((e) => normalizeSearchText(`${e.action} ${e.label || ""} ${e.resourceId || ""} ${e.resourceType || ""} ${e.result || ""}`).includes(needle)) : activityEntries;
}

function renderActivity() {
    const list = $("activity-list"), entries = filteredActivity();
    list.replaceChildren();
    if (!entries.length) { list.append(createEmpty(activityEntries.length ? "Aucun événement ne correspond au filtre." : "Aucun événement enregistré.")); return; }
    entries.forEach((e) => {
        const row = document.createElement("div"); row.className = "dashboard-list-item";
        const title = document.createElement("strong"); title.textContent = `${e.action}${e.result === "failure" ? " (échec)" : ""}`;
        const info = document.createElement("small");
        info.textContent = `${e.atText || "?"} · ${e.label || e.resourceId || e.resourceType}${Number.isInteger(e.count) ? ` · ${e.count}` : ""} · par ${String(e.userId).slice(0, 8)}${e.source === "server" ? " · enregistré par le serveur" : ""}`;
        row.append(title, info); list.append(row);
    });
}

export function downloadFile(name, content, type) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type })); link.download = name;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function initSettings(context) {
    ctx = context;
    ({ applyAppearance, closeGuide, createEmpty, createStorageFilePath, documentItems, formatMegabytes, isAdmin, localDateValue, mergeItem, normalizeSearchText, refreshAdminFirestoreSession, refreshStorageUsage, removeSupabaseFile, render, requireAdmin, savePersonalPreferences, setAccountMenu, setStatus, signOutCurrentUser, sortDocuments, timelineTitle } = context);
    $("sharing-simulate").addEventListener("click", () => {
        if (!requireAdmin()) return;
        const { writes, counts } = sharingMigrationPlan(ctx.items, ctx.trashItems);
        $("sharing-status").textContent = writes.length
            ? `Simulation (rien n’est écrit) : ${counts.share} fiche(s) active(s) deviendront « partagées » (comme aujourd’hui), ${counts.hideTrash} fiche(s) en corbeille deviendront non partagées.`
            : "Rien à préparer : toutes les fiches ont déjà un état de partage.";
        $("sharing-apply").disabled = !writes.length;
    });
    $("sharing-apply").addEventListener("click", async () => {
        if (!requireAdmin()) return;
        const button = $("sharing-apply"), status = $("sharing-status"), { writes } = sharingMigrationPlan(ctx.items, ctx.trashItems);
        if (!writes.length) { status.textContent = "Rien à préparer."; button.disabled = true; return; }
        if (!window.confirm(`Préparer le partage de ${writes.length} fiche(s) ?\nLes fiches actives restent visibles par tous (comme aujourd’hui) ; ensuite vous pourrez en rendre certaines non partagées. Aucune fiche n’est supprimée.`)) return;
        button.disabled = true;
        let done = 0; const failures = [];
        try {
            await refreshAdminFirestoreSession();
            for (const [index, write] of writes.entries()) {
                status.textContent = `Préparation ${index + 1}/${writes.length}…`;
                try { await mergeItem(write.id, write.patch); done += 1; }
                catch (error) { console.error("Préparation du partage impossible pour", write.id, error?.code, error); failures.push(write.id); if (failures.length >= 3) break; }
            }
            await logActivity({ action: "sharing.prepare", resourceType: "document", count: done });
            status.textContent = failures.length ? `Arrêté : ${done} fiche(s) préparée(s), ${failures.length} échec(s). Relancez la simulation puis réessayez.` : `Terminé : ${done} fiche(s) préparée(s).`;
        } catch (error) { console.error(error); status.textContent = `Préparation interrompue : ${error.message || "erreur inconnue"}`; }
        finally { button.disabled = Boolean(failures.length === 0); }
    });
    $("btn-feedback").addEventListener("click", () => {
        if (!ctx.currentUser) return;
        setAccountMenu(false); setFeedbackStatus("");
        $("feedback-page").value = ctx.btnTimeline.classList.contains("active") ? "Frise" : ctx.btnDashboard.classList.contains("active") ? "Tableau de bord" : "Documents";
        $("feedback-modal").classList.remove("hidden"); $("feedback-message").focus();
    });
    $("close-feedback").addEventListener("click", closeFeedback);
    $("cancel-feedback").addEventListener("click", closeFeedback);
    $("feedback-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const submit = $("feedback-submit");
        if (submit.disabled || !ctx.currentUser) return;
        const result = validateFeedback({ type: $("feedback-type").value, message: $("feedback-message").value, steps: $("feedback-steps").value, page: $("feedback-page").value });
        if (result.error) { setFeedbackStatus(result.error, true); return; }
        if (Date.now() - lastFeedbackAt < 30000) { setFeedbackStatus("Patientez quelques secondes avant d’envoyer un autre avis.", true); return; }
        submit.disabled = true; submit.textContent = "Envoi…"; setFeedbackStatus("");
        try {
            await addDoc(collection(ctx.db, "feedback"), { ...result.data, appVersion: APP_VERSION, userId: ctx.currentUser.id, at: serverTimestamp() });
            lastFeedbackAt = Date.now();
            closeFeedback();
            setStatus("Merci, votre avis a bien été enregistré.");
        } catch (error) {
            console.error("Envoi de l'avis impossible", error?.code, error);
            setFeedbackStatus(error?.code === "permission-denied" ? "L’envoi n’est pas encore activé (l’administrateur doit publier les règles Firestore à jour). Votre avis n’a pas été envoyé." : "L’avis n’a pas pu être envoyé. Réessayez plus tard.", true);
        } finally { submit.disabled = false; submit.textContent = "Envoyer"; }
    });
    $("feedback-load").addEventListener("click", async () => {
        if (!requireAdmin()) return;
        const list = $("feedback-list"), button = $("feedback-load");
        button.disabled = true; list.textContent = "Chargement…";
        try {
            await refreshAdminFirestoreSession();
            const snapshot = await getDocs(query(collection(ctx.db, "feedback"), orderBy("at", "desc"), limit(50)));
            if (snapshot.empty) { list.textContent = "Aucun avis reçu."; return; }
            list.replaceChildren(...snapshot.docs.map((entry) => {
                const data = entry.data(), div = document.createElement("div");
                div.className = "feedback-entry";
                div.textContent = `${FEEDBACK_TYPES[data.type] || data.type} · ${data.at?.toDate ? data.at.toDate().toLocaleString("fr-FR") : ""} · v${data.appVersion || "?"} · ${data.page || "—"} · compte ${String(data.userId || "").slice(0, 8)}\n${data.message || ""}${data.steps ? `\nÉtapes : ${data.steps}` : ""}`;
                return div;
            }));
        } catch (error) { console.error(error); list.textContent = "Impossible de lire les avis (règles Firestore à publier ?)."; }
        finally { button.disabled = false; }
    });
    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        if (!$("guide-modal").classList.contains("hidden")) closeGuide();
        if (!$("feedback-modal").classList.contains("hidden")) closeFeedback();
    });
    // --- Contrôle des fiches (administrateur, lecture seule) : fiches que les règles refuseraient, champs inconnus, partage absent.
    $("items-audit-run").addEventListener("click", () => {
        if (!requireAdmin()) return;
        const box = $("items-audit-result"), report = auditItems([...ctx.items, ...ctx.trashItems]);
        const { counts, problems } = report;
        const summary = document.createElement("p");
        summary.textContent = `${counts.total} fiche(s) contrôlée(s) (corbeille comprise) : ${counts.ruleProblems} avec un problème de règles, ${counts.unknown} avec un champ inconnu, ${counts.missingShared} sans état de partage. Rien n’a été modifié.`;
        const lines = problems.slice(0, 15).map((entry) => { const div = document.createElement("div"); div.className = "feedback-entry"; div.textContent = `« ${entry.title} » : ${entry.issues.join(" · ")}`; return div; });
        if (problems.length > 15) { const more = document.createElement("p"); more.textContent = `… et ${problems.length - 15} autre(s).`; lines.push(more); }
        box.replaceChildren(summary, ...lines);
    });
    $("btn-settings").addEventListener("click", refreshMfaStatus);
    $("mfa-enroll").addEventListener("click", async () => {
        const status = $("mfa-status");
        try {
            const { data: existing } = await ctx.supabase.auth.mfa.listFactors();
            for (const factor of existing?.all || []) if (factor.status === "unverified") await ctx.supabase.auth.mfa.unenroll({ factorId: factor.id });
            const { data, error } = await ctx.supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Padlet ${new Date().toISOString()}` });
            if (error) throw error;
            pendingMfaFactor = data.id; $("mfa-qr").src = data.totp.qr_code; $("mfa-secret").textContent = data.totp.secret; $("mfa-code").value = "";
            $("mfa-enroll-area").classList.remove("hidden"); $("mfa-code").focus();
        } catch (error) { console.error(error); status.textContent = "Activation impossible (authentification à deux étapes non activée dans Supabase ?)."; }
    });
    $("mfa-confirm").addEventListener("click", async () => {
        const status = $("mfa-status"), problem = validateTotpCode($("mfa-code").value);
        if (problem) { status.textContent = problem; return; }
        try {
            const { data: challenge, error: challengeError } = await ctx.supabase.auth.mfa.challenge({ factorId: pendingMfaFactor });
            if (challengeError) throw challengeError;
            const { error } = await ctx.supabase.auth.mfa.verify({ factorId: pendingMfaFactor, challengeId: challenge.id, code: cleanTotpCode($("mfa-code").value) });
            if (error) throw error;
            $("mfa-enroll-area").classList.add("hidden"); pendingMfaFactor = "";
            await refreshMfaStatus();
            await logActivity({ action: "account.mfa-enable", resourceType: "account", resourceId: ctx.currentUser.id });
        } catch (error) { status.textContent = "Code incorrect ou expiré. Réessayez."; }
    });
    $("mfa-disable").addEventListener("click", async () => {
        if (!window.confirm("Désactiver l’authentification à deux étapes ? Seul le mot de passe sera demandé.")) return;
        try {
            const { data } = await ctx.supabase.auth.mfa.listFactors();
            const active = verifiedTotpFactor(data);
            if (active) { const { error } = await ctx.supabase.auth.mfa.unenroll({ factorId: active.id }); if (error) throw error; }
            await refreshMfaStatus();
            await logActivity({ action: "account.mfa-disable", resourceType: "account", resourceId: ctx.currentUser.id });
        } catch (error) { console.error(error); $("mfa-status").textContent = "Désactivation impossible : reconnectez-vous puis réessayez."; }
    });
    $("btn-change-password").addEventListener("click", () => { if (!ctx.currentUser) return; setPasswordStatus(""); $("password-modal").classList.remove("hidden"); $("password-current").focus(); });
    $("close-password").addEventListener("click", closePasswordModal);
    $("cancel-password").addEventListener("click", closePasswordModal);
    $("password-show").addEventListener("change", (event) => { for (const id of ["password-current", "password-new", "password-confirm"]) $(id).type = event.target.checked ? "text" : "password"; });
    $("password-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const submit = $("password-submit");
        if (submit.disabled || !ctx.currentUser || !ctx.currentProfile) return;
        const values = { current: $("password-current").value, next: $("password-new").value, confirm: $("password-confirm").value };
        const problem = validatePasswordChange(values);
        if (problem) { setPasswordStatus(problem, true); return; }
        submit.disabled = true; submit.textContent = "Modification…"; setPasswordStatus("");
        try {
            const { error: reauthError } = await ctx.authGateway.signInWithUsername(ctx.currentProfile.username, values.current);
            if (reauthError) { setPasswordStatus("Le mot de passe actuel est incorrect.", true); return; }
            const { error } = await ctx.supabase.auth.updateUser({ password: values.next });
            if (error) { setPasswordStatus("Le mot de passe n’a pas pu être modifié. Réessayez ou choisissez un mot de passe différent.", true); return; }
            closePasswordModal();
            $("settings-status").textContent = "Mot de passe modifié.";
        } catch (error) { console.error("Changement de mot de passe impossible."); setPasswordStatus("Connexion indisponible. Réessayez plus tard.", true); }
        finally { submit.disabled = false; submit.textContent = "Modifier"; $("password-current").value = ""; $("password-new").value = ""; $("password-confirm").value = ""; }
    });
    $("setting-theme").addEventListener("change", () => { ctx.personalPreferences.theme = $("setting-theme").value; savePersonalPreferences(); applyAppearance(); });
    $("setting-accent").addEventListener("change", () => { ctx.personalPreferences.accent = $("setting-accent").value; savePersonalPreferences(); applyAppearance(); });
    $("reset-preferences").addEventListener("click", () => {
        ctx.personalPreferences = { ...ctx.PERSONAL_PREFERENCE_DEFAULTS, timelineAnchor: localDateValue(new Date()) };
        ctx.displayMode = "grid";
        ctx.timelineAnchor = new Date();
        try {
            const key = personalPreferencesStorageKey(ctx.currentUser?.id);
            if (key) localStorage.removeItem(key);
            localStorage.removeItem(ctx.DISPLAY_MODE_KEY);
            ctx.localPreferencesAvailable = true;
        } catch { ctx.localPreferencesAvailable = false; }
        applyAppearance();
        render();
        $("settings-status").textContent = ctx.localPreferencesAvailable
            ? "Préférences réinitialisées. Documents, favoris et comptes conservés."
            : "Valeurs par défaut appliquées pour cette session ; stockage local indisponible.";
    });
    $("export-document-metadata").addEventListener("click", exportDocumentMetadata);
    $("btn-admin-users").addEventListener("click", async () => {
        if (!requireAdmin()) return;
        $("admin-users-modal").classList.remove("hidden"); setAdminUsersStatus(""); await renderAdminUsers();
    });
    $("close-admin-users").addEventListener("click", () => $("admin-users-modal").classList.add("hidden"));
    $("cancel-password-reset").addEventListener("click", () => { $("admin-reset-password-form").reset(); $("admin-reset-password-form").classList.add("hidden"); });
    $("admin-reset-password-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!requireAdmin()) return;
        const form = event.currentTarget;
        const passwordInput = $("admin-reset-password");
        const password = passwordInput.value;
        const id = $("admin-reset-user-id").value;
        try {
            await callAdminUsers("reset-password", { id, password });
            setAdminUsersStatus("Mot de passe réinitialisé.");
            form.reset(); form.classList.add("hidden");
        } catch (error) {
            setAdminUsersStatus(error instanceof Error ? error.message : "Impossible de réinitialiser le mot de passe.", true);
            passwordInput.value = "";
        }
    });
    $("admin-create-user-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!requireAdmin()) return;
        const form = event.currentTarget;
        const submit = $("admin-create-user-submit"); submit.disabled = true;
        try {
            await callAdminUsers("create", { username: normalizeUsername($("admin-new-username").value), password: $("admin-new-password").value, role: $("admin-new-role").value });
            form.reset(); setAdminUsersStatus("Utilisateur créé."); await renderAdminUsers();
        } catch (error) { console.error(error); setAdminUsersStatus(error instanceof Error ? error.message : "Impossible de créer l’utilisateur. Vérifiez l’identifiant et le mot de passe.", true); }
        finally { submit.disabled = false; }
    });
    $("backup-create").addEventListener("click", async () => {
        if (!requireAdmin() || !ctx.supabase) return;
        const button = $("backup-create"), status = $("backup-create-status");
        button.disabled = true; status.textContent = "Préparation de la sauvegarde…";
        try {
            await refreshAdminFirestoreSession();
            const { blob, manifest, problems } = await buildBackup({ items: [...ctx.items, ...ctx.trashItems], readFile: readStorageFile, onProgress: ({ done, total, label }) => { status.textContent = `Sauvegarde ${done + 1}/${total} : ${label}`; } });
            const url = URL.createObjectURL(blob), link = document.createElement("a");
            link.href = url; link.download = `padlet-backup-v1-${new Date().toISOString().slice(0, 10)}.zip`; link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            const { counts } = manifest;
            logActivity({ action: "backup.create", resourceType: "backup", result: problems.length ? "failure" : "success", count: counts.items });
            status.textContent = `Archive créée : ${counts.items} fiche(s), ${counts.files} fichier(s), ${formatMegabytes(counts.bytes)}.` + (problems.length ? ` ATTENTION, sauvegarde incomplète : ${problems.length} fichier(s) non sauvegardé(s) (${problems.slice(0, 3).map((p) => p.title || p.id).join(", ")}…).` : "");
        } catch (error) { console.error(error); status.textContent = `Échec de la sauvegarde : ${error.message || "erreur inconnue"}`; }
        finally { button.disabled = false; }
    });
    $("restore-file").addEventListener("change", async () => {
        pendingRestore = null; $("restore-result").textContent = ""; const file = $("restore-file").files[0];
        if (file && requireAdmin()) {
            try {
                if (file.size > MAX_BACKUP_ARCHIVE_BYTES) throw new Error("Archive trop volumineuse pour le navigateur (limite 512 Mio).");
                $("restore-preview").textContent = "Vérification complète de l’archive…";
                pendingRestore = await parseBackup(new Uint8Array(await file.arrayBuffer()));
            }
            catch (error) { $("restore-preview").textContent = `Archive refusée : ${error.message}`; $("restore-run").disabled = true; return; }
        }
        renderRestorePreview();
    });
    $("restore-mode").addEventListener("change", renderRestorePreview);
    $("restore-run").addEventListener("click", async () => {
        if (!pendingRestore || !requireAdmin() || !ctx.supabase) return;
        const plan = restorePlan(), todo = plan.filter((step) => step.action === "create" || step.action === "copy").length;
        if (!window.confirm(`Restaurer ${todo} fiche(s) ? Aucune donnée existante ne sera modifiée ni supprimée.`)) return;
        const status = $("restore-result"); $("restore-run").disabled = true;
        try {
            await refreshAdminFirestoreSession();
            const report = await executeRestore({
                plan, files: pendingRestore.files, makePath: createStorageFilePath, newId: () => crypto.randomUUID(),
                onProgress: ({ done, total, label }) => { status.textContent = `Restauration ${done + 1}/${total} : ${label}`; },
                upload: async (path, bytes, type) => {
                    const contentType = type || "application/octet-stream";
                    return uploadOrReuseFile({
                        path, bytes,
                        upload: async (target, data) => {
                            const { error } = await ctx.supabase.storage.from("documents").upload(target, new Blob([data], { type: contentType }), { contentType, upsert: false });
                            if (error) throw error;
                        },
                        readExisting: async (target) => {
                            const { data, error } = await ctx.supabase.storage.from("documents").download(target);
                            if (error || !data) throw new Error(`Fichier déjà présent mais impossible à vérifier : ${error?.message || target}`);
                            return new Uint8Array(await data.arrayBuffer());
                        },
                        alreadyExists: (error) => /already exists|duplicate/i.test(error?.message || "") || String(error?.statusCode) === "409"
                    });
                },
                saveItem: (id, item) => mergeItem(id, item)
            });
            status.textContent = `${report.failed.length ? "Restauration partielle" : "Restauration terminée"} : ${report.restored.length} restaurée(s), ${report.skipped.length} ignorée(s), ${report.failed.length} en échec.` + report.failed.slice(0, 5).map((f) => ` [${f.label} : ${f.reason}]`).join("") + (report.failed.length ? " Relancez en mode Fusion pour reprendre sans doublon." : "");
            logActivity({ action: "backup.restore", resourceType: "backup", result: report.failed.length ? "failure" : "success", count: report.restored.length });
            if (report.failed.length) { $("restore-mode").value = "merge"; renderRestorePreview(); }
            else { pendingRestore = null; renderRestorePreview(); }
            refreshStorageUsage();
        } catch (error) { console.error(error); status.textContent = `Échec de la restauration : ${error.message || "erreur inconnue"}`; renderRestorePreview(); }
    });
    isDue = (item) => { const left = trashDaysLeft(item); return left !== null && left <= 0; };
    $("trash-purge").addEventListener("click", async () => {
        if (!requireAdmin()) return;
        const due = ctx.trashItems.filter(isDue);
        if (!due.length || !window.confirm(`Supprimer définitivement ${due.length} élément(s) dont le délai de 30 jours est écoulé ? Leurs fichiers seront supprimés et ne pourront pas être restaurés.`)) return;
        const status = $("trash-status"); $("trash-purge").disabled = true; status.textContent = "Suppression en cours…";
        const failures = []; let done = 0; const operationId = crypto.randomUUID();
        try { await refreshAdminFirestoreSession(); } catch (error) { status.textContent = `Session Firebase indisponible : ${error.message || "erreur inconnue"}`; return; }
        for (const item of due) {
            try {
                await deleteDocumentAndFile(item, {
                    // Un fichier encore référencé par une autre fiche n'est jamais supprimé.
                    removeFile: async (filePath) => ([...ctx.items, ...ctx.trashItems].some((other) => other.id !== item.id && other.filePath === filePath) ? false : removeSupabaseFile(filePath, true)),
                    deleteMetadata: () => deleteDoc(doc(ctx.db, "padletItems", item.id))
                });
                done += 1;
                await logActivity({ action: "document.purge", resourceType: item.type === "deadline" ? "deadline" : "document", resourceId: item.id, label: item.title, operationId });
            } catch (error) { console.error(error); failures.push(item.title || item.id); await logActivity({ action: "document.purge", resourceType: item.type === "deadline" ? "deadline" : "document", resourceId: item.id, result: "failure", operationId }); }
        }
        status.textContent = `${done} élément(s) supprimé(s) définitivement.` + (failures.length ? ` Échec pour : ${failures.join(", ")}. Relancez pour réessayer (l’opération est reprenable).` : "");
        refreshStorageUsage();
    });
    $("reconcile-run").addEventListener("click", async () => {
        if (!requireAdmin() || !ctx.supabase) return;
        const button = $("reconcile-run"), out = $("reconcile-report"); button.disabled = true; out.textContent = "Analyse en cours…";
        try {
            const report = reconcile({ items: [...ctx.items, ...ctx.trashItems], objects: await listObjectPaths() });
            const sections = [
                ["Fiches dont le fichier est introuvable", report.missingFile, (e) => `${e.title || e.id}${e.trashed ? " (corbeille)" : ""} — ${e.filePath}`],
                ["Fichiers sans fiche (plus de 24 h)", report.orphanFiles, (e) => `${e.path} (${formatMegabytes(e.size)})`],
                ["Fichiers sans fiche, récents (envoi peut-être en cours)", report.recentUnreferenced, (e) => e.path],
                ["Fichier partagé par plusieurs fiches", report.duplicatePath, (e) => `${e.filePath} — ${e.ids.join(", ")}`],
                ["Chemins de fichier invalides", report.invalidPath, (e) => `${e.title || e.id} — ${e.filePath}`],
                ["Anciens fichiers Firebase Storage (non vérifiables ici)", report.legacyRefs, (e) => e.title || e.id]
            ].filter(([, entries]) => entries.length);
            logActivity({ action: "reconcile.run", resourceType: "storage", count: sections.reduce((n, [, entries]) => n + entries.length, 0) });
            out.replaceChildren();
            const summary = document.createElement("p"); summary.textContent = sections.length ? "Analyse terminée (lecture seule, rien n’a été modifié) :" : "Aucune incohérence détectée."; out.append(summary);
            sections.forEach(([label, entries, describe]) => {
                const heading = document.createElement("h4"); heading.textContent = `${label} : ${entries.length}`;
                const list = document.createElement("ul");
                entries.slice(0, 10).forEach((entry) => { const li = document.createElement("li"); li.textContent = describe(entry); list.append(li); });
                if (entries.length > 10) { const li = document.createElement("li"); li.textContent = `… et ${entries.length - 10} autre(s)`; list.append(li); }
                out.append(heading, list);
            });
        } catch (error) { console.error(error); out.textContent = `Analyse impossible : ${error.message || "erreur inconnue"}`; }
        finally { button.disabled = false; }
    });
    $("activity-filter").addEventListener("input", renderActivity);
    $("activity-export").addEventListener("click", () => {
        if (!requireAdmin()) return;
        const entries = filteredActivity();
        if (!entries.length) { setStatus("Chargez d’abord le journal : rien à exporter.", true); return; }
        downloadFile(`padlet-journal-${localDateValue(new Date())}.csv`, toCsv(entries, ACTIVITY_COLUMNS), "text/csv;charset=utf-8");
        setStatus(`${entries.length} événement(s) exporté(s).`);
    });
    $("activity-load").addEventListener("click", async () => {
        if (!requireAdmin()) return;
        const list = $("activity-list"), purge = $("purge-status"), button = $("activity-load");
        button.disabled = true; list.textContent = "Chargement…";
        try {
            await refreshAdminFirestoreSession();
            const snapshot = await getDocs(query(collection(ctx.db, "activityLog"), orderBy("at", "desc"), limit(50)));
            activityEntries = snapshot.docs.map((entry) => { const data = entry.data(); return { ...data, atText: data.at?.toDate ? data.at.toDate().toLocaleString("fr-FR") : "" }; });
            renderActivity();
            const status = await getDoc(doc(ctx.db, "system", "lastPurge")).catch(() => null);
            const p = status?.exists() ? status.data() : null;
            purge.textContent = p ? `Dernière purge planifiée : ${p.ranAt?.toDate ? p.ranAt.toDate().toLocaleString("fr-FR") : "date inconnue"} · ${p.deleted} supprimé(s) · ${p.skippedInconsistent} ignoré(s) pour échéance incohérente · ${p.failureCount} erreur(s) technique(s).` : "Aucun état de purge enregistré pour l’instant.";
        } catch (error) {
            console.error(error);
            list.textContent = error?.code === "permission-denied" ? "Journal non activé : publiez les nouvelles règles Firestore (voir docs/JOURNAL-PURGE.md)." : `Chargement impossible : ${error.message || "erreur inconnue"}`;
        } finally { button.disabled = false; }
    });
}
