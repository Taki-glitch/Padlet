// Fenêtre de lecture d'une fiche : affichage, favori, statut, épingle, note privée, lien direct.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initRead dans script.js).
import { $ } from "./dom.mjs";
import { doc, setDoc, deleteDoc, deleteField, getDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { dateLabel } from "../supabase/functions/_shared/expiration.mjs";
import { linkSegments } from "../modules/links.mjs";
import { isDone } from "../modules/dashboard.mjs";
import { nextOccurrence, buildNextItem } from "../modules/recurrence.mjs";
import { deadlineStatus } from "../modules/reminders.mjs";
import { isPinned } from "../modules/pins.mjs";
import { expirationDate, expirationConsistency, logActivity } from "./settings.mjs";
import { renderReadFrench } from "./french.mjs";

let ctx;
let createTagButtons, displayTheme, highlightSearchTerms, isAdmin, isFavorite, localDateValue, mergeItem, refreshAdminFirestoreSession, rememberRecentlyViewed, renderMarkdownSummary, renderRecentlyViewed, requireAdmin, setStatus, toggleFavorite;
let readModalItem = null;
let readModalReturnFocus = null;
let readModalReturnView = "themes";

// --- Échéance terminée / rouverte (administrateur) : champs `done` et `doneAt`, l'échéance reste dans la frise et n'est pas supprimée.
function updateReadDoneButton() {
    const button = $("read-done");
    const visible = Boolean(readModalItem) && readModalItem.type === "deadline" && isAdmin();
    button.classList.toggle("hidden", !visible);
    updateReadExtras();
    if (visible) button.textContent = isDone(readModalItem) ? `Terminée le ${dateLabel(readModalItem.doneAt || "")} — rouvrir` : "Marquer comme terminée";
}

function updateReadExtras() {
    const admin = isAdmin() && Boolean(readModalItem);
    const progress = $("read-progress"), pin = $("read-pin"), note = $("read-admin-note");
    const deadlineOpen = admin && readModalItem.type === "deadline" && !isDone(readModalItem);
    progress.classList.toggle("hidden", !deadlineOpen);
    if (deadlineOpen) progress.textContent = deadlineStatus(readModalItem) === "inprogress" ? "En cours — remettre à faire" : "Marquer en cours";
    pin.classList.toggle("hidden", !admin);
    if (admin) pin.textContent = isPinned(readModalItem) ? "Désépingler" : "Épingler en haut";
    note.classList.toggle("hidden", !admin);
    if (admin && ctx.noteLoadedFor !== readModalItem.id) {
        ctx.noteLoadedFor = readModalItem.id; $("read-note-text").value = ""; $("read-note-status").textContent = "";
        getDoc(doc(ctx.db, "adminNotes", readModalItem.id)).then((snap) => { if (ctx.noteLoadedFor === readModalItem?.id) $("read-note-text").value = snap.exists() ? snap.data().text || "" : ""; })
            .catch((error) => { $("read-note-status").textContent = error?.code === "permission-denied" ? "Notes non activées (règles Firestore à publier)." : ""; });
    }
}

// --- Lien direct vers une fiche : #fiche=<id>. Seules les fiches actives déjà autorisées par Firestore sont ouvertes
// (une fiche en corbeille ou inexistante affiche « introuvable ») ; aucun contenu n'est exposé par l'URL elle-même.
let handledHashId = "";

function hashItemId() { const match = /^#fiche=([A-Za-z0-9_-]{1,128})$/.exec(window.location.hash); return match ? match[1] : ""; }

export function openFromHash() {
    const id = hashItemId();
    if (!id || id === handledHashId || !ctx.currentUser) return;
    handledHashId = id;
    const item = ctx.items.find((entry) => entry.id === id);
    if (item) openReadModal(item); else setStatus("Ce lien pointe vers une fiche introuvable, supprimée ou non accessible.", true);
}

async function copyReadLink() {
    if (!readModalItem?.id) return;
    const link = `${window.location.origin}${window.location.pathname}#fiche=${readModalItem.id}`;
    try { await navigator.clipboard.writeText(link); setStatus("Lien copié dans le presse-papiers."); }
    catch { setStatus(`Copie automatique impossible. Lien : ${link}`, true); }
}

export function openReadModal(item) {
    readModalReturnFocus = document.activeElement;
    readModalReturnView = !ctx.viewTimeline.classList.contains("hidden") ? "timeline" : !ctx.viewDashboard.classList.contains("hidden") ? "dashboard" : "themes";
    readModalItem = item;
    rememberRecentlyViewed(item);
    renderRecentlyViewed();
    $("read-type").textContent = item.type === "deadline" ? "Échéance" : "Document";
    $("read-title").textContent = item.title || "Sans titre";
    $("read-date").textContent = item.type === "document"
        ? `Ajouté le ${dateLabel(String(item.publishedAt || item.date || "").slice(0, 10))}`
        : dateLabel(item.date);
    const theme = displayTheme(item.theme);
    $("read-theme").textContent = theme;
    $("read-theme-wrap").classList.toggle("hidden", !theme);
    const expiry = expirationDate(item);
    $("read-expiration").textContent = expiry ? `Échéance : ${dateLabel(expiry)}` : "";
    $("read-expiration-wrap").classList.toggle("hidden", !expiry);
    const expiryWarning = isAdmin() ? expirationConsistency(item) : "";
    $("read-expiration-warning").textContent = expiryWarning;
    $("read-expiration-warning").classList.toggle("hidden", !expiryWarning);
    updateReadDoneButton();
    const readFavorite = $("read-favorite");
    readFavorite.classList.toggle("hidden", item.type !== "document");
    updateReadFavoriteButton();
    const summary = $("read-summary");
    if (item.type === "deadline") summary.textContent = item.description || "Aucune précision.";
    else {
        renderMarkdownSummary(summary, item.summary || "Sans résumé");
        if (item.summary) highlightSearchTerms(summary);
    }
    renderReadFrench(item);
    const content = $("read-content");
    content.replaceChildren(...linkSegments(item.type === "document" ? item.content || "" : "").map((part) => {
        if (!part.href) return document.createTextNode(part.text);
        const link = document.createElement("a"); link.href = part.href; link.textContent = part.text; link.target = "_blank"; link.rel = "noopener noreferrer"; return link;
    }));
    content.classList.toggle("hidden", !content.textContent);
    const tags = $("read-tags"); tags.replaceChildren();
    if (item.type === "document") {
        const tagButtons = createTagButtons(item.tags);
        if (tagButtons.childElementCount) tags.append(tagButtons);
    }
    const preview = $("read-file"); preview.replaceChildren();
    if (item.fileUrl || item.filePath) {
        preview.dataset.itemId = item.id; preview.textContent = "Chargement du fichier…";
        const isImage = (item.fileType || "").startsWith("image/"), isPdf = item.fileType === "application/pdf";
        const showError = () => { const note = document.createElement("p"); note.className = "file-error"; note.textContent = "Fichier inaccessible pour le moment."; preview.replaceChildren(note); };
        ctx.resolveFileUrl(item).then((url) => {
            if (preview.dataset.itemId !== item.id) return;   // une autre fiche a été ouverte entre-temps
            if (!url) return showError();
            if (isImage) {
                const image = document.createElement("img"); image.alt = `Aperçu : ${item.title}`; image.addEventListener("error", showError); image.src = url;
                return preview.replaceChildren(image);
            }
            // Fichier joint : carte avec le nom du fichier et des boutons de même taille, côte à côte (empilés sur téléphone).
            const card = document.createElement("div"); card.className = "file-card";
            const name = document.createElement("p"); name.className = "file-name";
            const icon = document.createElement("span"); icon.className = "file-icon"; icon.setAttribute("aria-hidden", "true"); icon.textContent = isPdf ? "PDF" : "📎";
            const label = document.createElement("span"); label.textContent = item.fileName || (isPdf ? "Document PDF" : "Fichier joint");
            name.append(icon, label);
            const actions = document.createElement("div"); actions.className = "file-actions";
            const open = document.createElement("a"); open.className = "btn btn-primary"; open.target = "_blank"; open.rel = "noopener"; open.href = url;
            open.textContent = isPdf ? "Ouvrir le PDF" : "Télécharger le fichier";
            actions.append(open);
            card.append(name, actions);
            preview.replaceChildren(card);
            if (isPdf) {
                const embed = document.createElement("button"); embed.type = "button"; embed.className = "btn btn-secondary"; embed.textContent = "Afficher l’aperçu ici";
                embed.setAttribute("aria-expanded", "false");
                let frame = null;
                embed.addEventListener("click", () => {
                    if (frame) { frame.remove(); frame = null; embed.textContent = "Afficher l’aperçu ici"; embed.setAttribute("aria-expanded", "false"); return; }
                    frame = document.createElement("iframe"); frame.className = "pdf-frame"; frame.title = `Aperçu du PDF ${item.title}`; frame.src = url;
                    preview.append(frame); embed.textContent = "Masquer l’aperçu"; embed.setAttribute("aria-expanded", "true");
                });
                actions.append(embed);
            }
        });
    }
    ctx.readModal.classList.remove("hidden");
    $("close-read").focus();
}

export function closeReadModal() {
    if (ctx.readModal.classList.contains("hidden")) return;
    ctx.readModal.classList.add("hidden");
    renderRecentlyViewed();
    const recentButton = readModalItem?.id
        ? [...ctx.recentlyViewedList.querySelectorAll(".recent-document-button")].find((button) => button.dataset.documentId === readModalItem.id)
        : null;
    const fallbackTarget = readModalReturnView === "timeline" ? ctx.btnTimeline : readModalReturnView === "dashboard" ? ctx.btnDashboard : recentButton || ctx.selectModeButton;
    const returnTarget = readModalReturnFocus?.isConnected && readModalReturnFocus !== document.body ? readModalReturnFocus : fallbackTarget;
    returnTarget?.focus();
    readModalReturnFocus = null;
}

function updateReadFavoriteButton() {
    if (!readModalItem || readModalItem.type !== "document") return;
    const favorite = isFavorite(readModalItem);
    const button = $("read-favorite");
    button.textContent = favorite ? "★" : "☆";
    button.classList.toggle("is-favorite", favorite);
    button.setAttribute("aria-label", favorite ? "Retirer des favoris" : "Ajouter aux favoris");
    button.title = button.getAttribute("aria-label");
}

export function initRead(context) {
    ctx = context;
    ({ createTagButtons, displayTheme, highlightSearchTerms, isAdmin, isFavorite, localDateValue, mergeItem, refreshAdminFirestoreSession, rememberRecentlyViewed, renderMarkdownSummary, renderRecentlyViewed, requireAdmin, setStatus, toggleFavorite } = context);
    $("read-done").addEventListener("click", async () => {
        const button = $("read-done");
        if (!readModalItem || readModalItem.type !== "deadline" || !requireAdmin() || button.disabled) return;
        const reopening = isDone(readModalItem), id = readModalItem.id;
        button.disabled = true;
        try {
            await refreshAdminFirestoreSession();
            const doneAt = localDateValue(new Date());
            let nextMessage = "";
            if (!reopening && readModalItem.recurrence) {
                const next = nextOccurrence(readModalItem);
                if (!next) nextMessage = " Série terminée : pas de prochaine occurrence.";
                else if (ctx.items.some((entry) => entry.id === next.id)) nextMessage = ` La prochaine occurrence (${dateLabel(next.date)}) existe déjà.`;
                else { await mergeItem(next.id, buildNextItem(readModalItem, next)); nextMessage = ` Prochaine occurrence créée : ${dateLabel(next.date)}.`; }
            }
            await mergeItem(id, reopening ? { done: deleteField(), doneAt: deleteField() } : { done: true, doneAt });
            readModalItem = reopening ? { ...readModalItem, done: false, doneAt: undefined } : { ...readModalItem, done: true, doneAt };
            updateReadDoneButton();
            await logActivity({ action: reopening ? "deadline.reopen" : "deadline.complete", resourceType: "deadline", resourceId: id, label: readModalItem.title });
            setStatus(reopening ? "Échéance rouverte." : `Échéance marquée comme terminée.${nextMessage}`);
        } catch (error) { console.error(error); setStatus("Impossible de modifier l’échéance. Réessayez.", true); }
        finally { button.disabled = false; }
    });
    $("read-progress").addEventListener("click", async () => {
        const button = $("read-progress");
        if (!readModalItem || readModalItem.type !== "deadline" || !requireAdmin() || button.disabled) return;
        const resume = deadlineStatus(readModalItem) === "inprogress", id = readModalItem.id;
        button.disabled = true;
        try {
            await refreshAdminFirestoreSession();
            await mergeItem(id, { status: resume ? deleteField() : "inprogress" });
            readModalItem = { ...readModalItem, status: resume ? undefined : "inprogress" };
            updateReadExtras();
            await logActivity({ action: resume ? "deadline.todo" : "deadline.progress", resourceType: "deadline", resourceId: id, label: readModalItem.title });
            setStatus(resume ? "Échéance remise « à faire »." : "Échéance marquée « en cours ».");
        } catch (error) { console.error(error); setStatus("Impossible de modifier le statut. Réessayez.", true); }
        finally { button.disabled = false; }
    });
    $("read-pin").addEventListener("click", async () => {
        const button = $("read-pin");
        if (!readModalItem || !requireAdmin() || button.disabled) return;
        const unpin = isPinned(readModalItem), id = readModalItem.id;
        button.disabled = true;
        try {
            await refreshAdminFirestoreSession();
            await mergeItem(id, { pinned: unpin ? deleteField() : true });
            readModalItem = { ...readModalItem, pinned: unpin ? undefined : true };
            updateReadExtras();
            await logActivity({ action: unpin ? "document.unpin" : "document.pin", resourceType: "document", resourceId: id, label: readModalItem.title });
            setStatus(unpin ? "Fiche désépinglée." : "Fiche épinglée en haut de la liste.");
        } catch (error) { console.error(error); setStatus("Impossible de modifier l’épinglage. Réessayez.", true); }
        finally { button.disabled = false; }
    });
    $("read-note-save").addEventListener("click", async () => {
        if (!readModalItem || !requireAdmin()) return;
        const status = $("read-note-status"), button = $("read-note-save"), text = $("read-note-text").value.trim().slice(0, 2000);
        button.disabled = true; status.textContent = "";
        try {
            await refreshAdminFirestoreSession();
            if (text) await setDoc(doc(ctx.db, "adminNotes", readModalItem.id), { text, updatedAt: serverTimestamp(), updatedBy: ctx.currentUser.id });
            else await deleteDoc(doc(ctx.db, "adminNotes", readModalItem.id)).catch(() => {});
            status.textContent = text ? "Note enregistrée." : "Note supprimée.";
        } catch (error) { console.error(error); status.textContent = error?.code === "permission-denied" ? "Notes non activées (règles Firestore à publier)." : "Enregistrement impossible."; }
        finally { button.disabled = false; }
    });
    window.addEventListener("hashchange", () => { handledHashId = ""; openFromHash(); });
    $("read-copy-link").addEventListener("click", copyReadLink);
    $("read-favorite").addEventListener("click", () => {
        if (!readModalItem || readModalItem.type !== "document") return;
        toggleFavorite(readModalItem);
        updateReadFavoriteButton();
    });
}
