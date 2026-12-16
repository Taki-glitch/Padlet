// Écran « Documents » : cartes, recherches enregistrées, actions groupées.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initLibrary dans script.js).
import { $ } from "./dom.mjs";
import { enableDragScroll } from "./drag-scroll.mjs";
import { dateLabel } from "../supabase/functions/_shared/expiration.mjs";
import { isLongText } from "../modules/links.mjs";
import { searchTerms, hiddenMatchFields } from "../modules/search.mjs";
import { frenchSnippet } from "../modules/french.mjs";
import { sanitizeSaved, addSaved, removeSaved } from "../modules/savedSearches.mjs";
import { isPinned, withPinnedFirst } from "../modules/pins.mjs";
import { cleanBulkText, addTag, bulkSummary } from "../modules/bulk.mjs";
import { expirationDate, expirationConsistency, expirationLabel, logActivity } from "./settings.mjs";

let ctx;
let canonicalTheme, closeReadModal, displayTheme, documentItems, filteredItems, formatTags, highlightSearchTerms, isAdmin, isFavorite, mergeItem, normalizeOrganizationValue, openForm, openReadModal, pdfSnippetFor, refreshAdminFirestoreSession, removeItem, render, renderMarkdownSummary, requireAdmin, setStatus, setView, toggleDocumentSelection, toggleFavorite;

// --- Recherches enregistrées : stockées dans le navigateur, une liste par utilisateur (comme les favoris).
function savedSearchesKey() { return ctx.currentUser?.id ? `padlet-saved-searches:${ctx.currentUser.id}` : ""; }

function loadSavedSearches() {
    const key = savedSearchesKey();
    if (!key) return [];
    try { return sanitizeSaved(JSON.parse(localStorage.getItem(key) || "[]")); } catch { return []; }
}

function persistSavedSearches(list) {
    const key = savedSearchesKey();
    if (!key) return false;
    try { localStorage.setItem(key, JSON.stringify(list)); return true; } catch { return false; }
}

export function renderSavedSearches(selectedName = $("saved-searches").value) {
    const select = $("saved-searches"), list = loadSavedSearches();
    select.replaceChildren(new Option("— Choisir —", ""), ...list.map((entry) => new Option(entry.name, entry.name)));
    select.value = list.some((entry) => entry.name === selectedName) ? selectedName : "";
}

// --- Actions groupées (administrateur) : partager, thème, tag sur la sélection. Bilan détaillé, échecs listés, rien de silencieux.
async function bulkUpdateSelected(description, patchFor) {
    if (!requireAdmin()) return;
    const selected = [...new Map(documentItems().filter((item) => ctx.selectedDocumentIds.has(item.id)).map((item) => [item.id, item])).values()];
    if (!selected.length) { setStatus("Aucun document sélectionné.", true); return; }
    if (!window.confirm(`${description} pour ${selected.length} document${selected.length > 1 ? "s" : ""} sélectionné${selected.length > 1 ? "s" : ""} ?`)) return;
    const buttons = ["bulk-share", "bulk-unshare", "bulk-theme", "bulk-tag", "bulk-collection"].map((id) => $(id));
    buttons.forEach((button) => { button.disabled = true; });
    let done = 0, unchanged = 0; const failures = [];
    try {
        await refreshAdminFirestoreSession();
        for (const item of selected) {
            const patch = patchFor(item);
            if (!patch) { unchanged += 1; continue; }
            try { await mergeItem(item.id, patch); done += 1; }
            catch (error) { console.error("Action groupée impossible pour", item.id, error?.code, error); failures.push(item.title || item.id); }
        }
        await logActivity({ action: "document.bulk-update", resourceType: "document", count: done, label: description });
        setStatus(`${description} : ${bulkSummary({ done, unchanged, failures })}`, failures.length > 0);
    } catch (error) { console.error(error); setStatus("Action groupée interrompue. Réessayez.", true); }
    finally { buttons.forEach((button) => { button.disabled = false; }); }
}

export function renderThemes() {
    ctx.viewThemes.replaceChildren();
    ctx.viewThemes.classList.toggle("list-view", ctx.displayMode === "list");
    ctx.gridViewButton.setAttribute("aria-pressed", String(ctx.displayMode === "grid"));
    ctx.listViewButton.setAttribute("aria-pressed", String(ctx.displayMode === "list"));
    const documents = filteredItems().filter((item) => item.type === "document");
    if (!documents.length) {
        const hasCriteria = Boolean(ctx.searchInput.value.trim() || ctx.themeFilter.value || ctx.tagFilter.value || ctx.collectionFilter.value || ctx.favoriteFilter.value);
        const emptyMessage = ctx.favoriteFilter.value === "favorites"
            ? "Aucun document favori ne correspond à ces critères. Vous pouvez réinitialiser les filtres pour tout afficher."
            : hasCriteria
                ? "Aucun document ne correspond à vos critères. Vous pouvez réinitialiser les filtres pour tout afficher."
                : isAdmin() ? "Aucun document pour le moment. Ajoutez-en un pour commencer." : "Aucun document n’a encore été partagé avec vous. Revenez plus tard : les nouveaux documents apparaîtront ici.";
        ctx.viewThemes.append(createEmpty(emptyMessage));
        return;
    }
    if (ctx.displayMode === "list") {
        sortDocuments(documents).forEach((item) => ctx.viewThemes.append(createDocumentCard(item)));
        return;
    }
    const themes = new Map();
    documents.forEach((item) => {
        const theme = displayTheme(item.theme) || "Sans thème";
        const key = normalizeOrganizationValue(theme) || "__sans-theme__";
        const entry = themes.get(key) || { theme, docs: [] };
        entry.docs.push(item);
        themes.set(key, entry);
    });
    [...themes.values()].sort((a, b) => a.theme.localeCompare(b.theme, "fr")).forEach(({ theme, docs }) => {
        const column = document.createElement("article");
        column.className = "theme-column";
        const heading = document.createElement("h3");
        heading.textContent = theme;
        const count = document.createElement("small");
        count.textContent = ` (${docs.length})`;
        heading.append(count);
        column.append(heading, ...sortDocuments(docs).map(createDocumentCard));
        ctx.viewThemes.append(column);
    });
}

export function createEmpty(message) { const el = document.createElement("p"); el.className = "empty-state"; el.textContent = message; return el; }

function sortByDate(a, b) { return new Date(a.date) - new Date(b.date); }

export function sortDocuments(documents) {
    const byTitle = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), "fr", { sensitivity: "base" });
    const comparators = {
        "date-desc": (a, b) => sortByDate(b, a),
        "date-asc": sortByDate,
        "title-asc": byTitle,
        "title-desc": (a, b) => byTitle(b, a)
    };
    return withPinnedFirst([...documents].sort(comparators[ctx.sortControl.value] || comparators["date-desc"]));
}

function createDocumentCard(item) {
    const card = document.createElement("article");
    card.className = `doc-card${ctx.displayMode === "list" ? " doc-list-row" : ""}`;
    card.tabIndex = 0;
    const header = document.createElement("div"); header.className = "doc-card-header";
    const title = document.createElement("h4"); title.textContent = item.title || "Sans titre";
    if (isPinned(item)) { const pin = document.createElement("span"); pin.className = "pin-badge"; pin.textContent = "Épinglé"; title.append(" ", pin); }
    if (isAdmin() && item.shared === false) { const lock = document.createElement("span"); lock.className = "share-badge"; lock.textContent = "Non partagé"; title.append(" ", lock); }
    highlightSearchTerms(title);
    const favorite = document.createElement("button"); favorite.type = "button"; favorite.className = `favorite-button${isFavorite(item) ? " is-favorite" : ""}`;
    favorite.textContent = isFavorite(item) ? "★" : "☆";
    favorite.setAttribute("aria-label", isFavorite(item) ? "Retirer des favoris" : "Ajouter aux favoris");
    favorite.title = favorite.getAttribute("aria-label");
    favorite.addEventListener("click", (event) => { event.stopPropagation(); toggleFavorite(item); });
    if (ctx.selectionMode) {
        const selectLabel = document.createElement("label");
        selectLabel.className = "document-select";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = ctx.selectedDocumentIds.has(item.id);
        checkbox.setAttribute("aria-label", `Sélectionner ${item.title || "ce document"}`);
        checkbox.addEventListener("click", (event) => event.stopPropagation());
        checkbox.addEventListener("change", () => toggleDocumentSelection(item, checkbox.checked));
        selectLabel.append(checkbox);
        header.append(selectLabel);
    }
    header.append(title, favorite);
    const date = document.createElement("p"); date.className = "card-date";
    date.textContent = ctx.displayMode === "list"
        ? `Ajouté le ${dateLabel(String(item.publishedAt || item.date || "").slice(0, 10))}`
        : dateLabel(item.date);
    const expiration = expirationLabel(item);
    const summary = document.createElement("div"); summary.className = "doc-summary-preview"; renderMarkdownSummary(summary, item.summary || "Sans résumé");
    if (item.summary) highlightSearchTerms(summary);
    const tags = createTagButtons(item.tags);
    const actions = createActions(item);
    card.append(header);
    if (ctx.displayMode === "list") {
        const metadata = document.createElement("div"); metadata.className = "list-metadata";
        const theme = document.createElement("span"); theme.textContent = displayTheme(item.theme) || "Sans thème";
        metadata.append(theme, date);
        const expiry = expirationDate(item);
        if (expiry) {
            const expirationDetail = document.createElement("span");
            expirationDetail.className = "list-expiration";
            expirationDetail.textContent = `Échéance : ${dateLabel(expiry)}`;
            metadata.append(expirationDetail);
        }
        card.append(metadata);
    } else card.append(date);
    if (expiration) { const notice = document.createElement("p"); notice.className = "card-expiration"; notice.textContent = expiration; card.append(notice); }
    const expiryWarning = isAdmin() ? expirationConsistency(item) : "";
    if (expiryWarning) { const warning = document.createElement("p"); warning.className = "expiration-warning"; warning.textContent = expiryWarning; card.append(warning); }
    if (item.type === "document" && (item.fileType || "").startsWith("image/") && item.filePath && ctx.displayMode !== "list") {
        const thumb = document.createElement("img"); thumb.className = "card-thumb"; thumb.loading = "lazy"; thumb.alt = ""; thumb.hidden = true;
        thumb.addEventListener("load", () => { thumb.hidden = false; }); thumb.addEventListener("error", () => thumb.remove());
        const load = () => ctx.resolveFileUrl(item).then((url) => { if (url) thumb.src = url; else thumb.remove(); });
        if ("IntersectionObserver" in window) { const observer = new IntersectionObserver((entries) => { if (entries[0].isIntersecting) { observer.disconnect(); load(); } }); observer.observe(card); } else load();
        card.append(thumb);
    }
    card.append(summary);
    if (item.summary && isLongText(item.summary)) {
        summary.classList.add("is-clamped");
        const more = document.createElement("button"); more.type = "button"; more.className = "read-more"; more.textContent = "Lire la suite";
        more.addEventListener("click", (event) => { event.stopPropagation(); openReadModal(item); });
        card.append(more);
    }
    const frSnippet = frenchSnippet(item, searchTerms(ctx.searchInput.value));
    const hiddenMatches = hiddenMatchFields(item, searchTerms(ctx.searchInput.value)).filter((label) => !frSnippet || !label.endsWith("en français"));
    if (hiddenMatches.length) { const hint = document.createElement("p"); hint.className = "search-hint"; hint.textContent = `Trouvé aussi dans : ${hiddenMatches.join(", ")}`; card.append(hint); }
    if (frSnippet) { const found = document.createElement("p"); found.className = "french-snippet"; found.textContent = `En français : ${frSnippet}`; card.append(found); }
    const pdfSnippet = pdfSnippetFor(item);
    if (pdfSnippet) { const found = document.createElement("p"); found.className = "pdf-snippet"; found.textContent = `Dans le PDF : ${pdfSnippet}`; card.append(found); }
    if (tags.childElementCount) card.append(tags);
    card.append(actions);
    card.addEventListener("click", () => { card.focus(); openReadModal(item); });
    card.addEventListener("keydown", (event) => {
        if (event.target !== card || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        openReadModal(item);
    });
    return card;
}

function applyTagFilter(tag) {
    ctx.tagFilter.value = normalizeOrganizationValue(tag);
    closeReadModal();
    setView(false);
    render();
    ctx.tagFilter.focus();
}

export function createTagButtons(tagsValue) {
    const container = document.createElement("div");
    container.className = "tags-container card-tags";
    formatTags(tagsValue).forEach((tag) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tag tag-button";
        button.textContent = tag;
        button.title = `Filtrer par « ${tag} »`;
        button.addEventListener("click", (event) => { event.stopPropagation(); applyTagFilter(tag); });
        container.append(button);
    });
    return container;
}

function createActions(item) {
    const actions = document.createElement("div"); actions.className = "doc-actions";
    if (!isAdmin()) return actions;
    const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Modifier";
    edit.addEventListener("click", (event) => { event.stopPropagation(); openForm(item); });
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "delete"; remove.textContent = "Supprimer";
    remove.addEventListener("click", (event) => { event.stopPropagation(); removeItem(item); });
    actions.append(edit, remove); return actions;
}

export function initLibrary(context) {
    ctx = context;
    ({ canonicalTheme, closeReadModal, displayTheme, documentItems, filteredItems, formatTags, highlightSearchTerms, isAdmin, isFavorite, mergeItem, normalizeOrganizationValue, openForm, openReadModal, pdfSnippetFor, refreshAdminFirestoreSession, removeItem, render, renderMarkdownSummary, requireAdmin, setStatus, setView, toggleDocumentSelection, toggleFavorite } = context);
    enableDragScroll(ctx.viewThemes);
    $("saved-searches").addEventListener("change", (event) => {
        const entry = loadSavedSearches().find((item) => item.name === event.target.value);
        if (!entry) return;
        ctx.searchInput.value = entry.query; ctx.themeFilter.value = entry.theme; ctx.tagFilter.value = entry.tag; ctx.collectionFilter.value = entry.collection || ""; ctx.favoriteFilter.value = entry.favorites; ctx.sortControl.value = entry.sort;
        render();
        setStatus(`Recherche « ${entry.name} » appliquée.`);
    });
    $("save-search").addEventListener("click", () => {
        const result = addSaved(loadSavedSearches(), { name: $("saved-search-name").value, query: ctx.searchInput.value, theme: ctx.themeFilter.value, tag: ctx.tagFilter.value, collection: ctx.collectionFilter.value, favorites: ctx.favoriteFilter.value, sort: ctx.sortControl.value });
        if (result.error) { setStatus(result.error, true); return; }
        if (!persistSavedSearches(result.list)) { setStatus("Impossible d’enregistrer sur cet appareil (stockage du navigateur indisponible).", true); return; }
        const name = $("saved-search-name").value.trim();
        $("saved-search-name").value = "";
        renderSavedSearches(name);
        setStatus(`Recherche « ${name} » enregistrée.`);
    });
    $("delete-search").addEventListener("click", () => {
        const name = $("saved-searches").value;
        if (!name) { setStatus("Choisissez d’abord une recherche à supprimer.", true); return; }
        persistSavedSearches(removeSaved(loadSavedSearches(), name));
        renderSavedSearches("");
        setStatus(`Recherche « ${name} » supprimée.`);
    });
    $("bulk-share").addEventListener("click", () => bulkUpdateSelected("Partager", (item) => (item.shared === true ? null : { shared: true })));
    $("bulk-unshare").addEventListener("click", () => bulkUpdateSelected("Ne plus partager", (item) => (item.shared === false ? null : { shared: false })));
    $("bulk-theme").addEventListener("click", () => {
        const value = cleanBulkText($("bulk-value").value, 120);
        if (!value) { setStatus("Saisissez le thème à appliquer.", true); return; }
        const theme = canonicalTheme(value);
        bulkUpdateSelected(`Définir le thème « ${theme} »`, (item) => (item.theme === theme ? null : { theme }));
    });
    $("bulk-collection").addEventListener("click", () => {
        const value = cleanBulkText($("bulk-value").value, 60);
        if (!value) { setStatus("Saisissez le nom de la collection.", true); return; }
        bulkUpdateSelected(`Ajouter à la collection « ${value} »`, (item) => { const result = addTag(item.collections, value); return result.changed ? { collections: result.tags } : null; });
    });
    $("bulk-tag").addEventListener("click", () => {
        const value = cleanBulkText($("bulk-value").value, 60);
        if (!value) { setStatus("Saisissez le tag à ajouter.", true); return; }
        bulkUpdateSelected(`Ajouter le tag « ${value} »`, (item) => { const result = addTag(item.tags, value); return result.changed ? { tags: result.tags } : null; });
    });
}
