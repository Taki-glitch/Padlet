const firebaseConfig = {
  apiKey: "AIzaSyAGFzbPtFgIyI9YmWAaNfiw4QFv8uiwBnw",
  authDomain: "padlet-assembly.firebaseapp.com",
  projectId: "padlet-assembly",
  storageBucket: "padlet-assembly.firebasestorage.app",
  messagingSenderId: "550691267356",
  appId: "1:550691267356:web:b3a94b1d94014b82cd90d9",
  measurementId: "G-BJJDP6M9Q4"
};

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getFirestore, collection, doc, setDoc, deleteDoc, deleteField, onSnapshot, getDoc, query, serverTimestamp, where } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getAuth, getIdTokenResult, signInWithCustomToken, signOut as firebaseSignOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./supabase-config.js";
import { addRetentionMonths as addMonthsToDate, dateLabel, isDueForPurge } from "./supabase/functions/_shared/expiration.mjs";
import { readPersonalPreferences, writePersonalPreferences } from "./modules/preferences.mjs";
import { createAuthGateway, hasAdminRole, normalizeUsername } from "./modules/auth.mjs";
import { PartialDocumentDeletionError } from "./modules/data.mjs";
import { splitTrash } from "./modules/trash.mjs";
import { checkUpload, createUrlResolver } from "./modules/files.mjs";
import { linkSegments, isLongText } from "./modules/links.mjs";
import { APP_VERSION } from "./modules/version.mjs";
import { searchTerms, hiddenMatchFields } from "./modules/search.mjs";
import { buildCalendarEvents, buildIcs } from "./modules/ics.mjs";
import { ruleViolations, nullFieldsToDelete, effectiveDocument } from "./modules/rules-check.mjs";
import { extractPdfText, buildSnippet, loadFirst, pdfIndexSummary, needsPdfIndexing } from "./modules/pdftext.mjs";
import { isDone } from "./modules/dashboard.mjs";
import { sha256Hex, findDuplicates } from "./modules/duplicates.mjs";
import { sanitizeSaved, addSaved, removeSaved } from "./modules/savedSearches.mjs";
import { recurrenceFor, nextOccurrence, buildNextItem } from "./modules/recurrence.mjs";
import { deadlineStatus, reminderSummary, reminderMessage } from "./modules/reminders.mjs";
import { toCsv, ITEM_COLUMNS } from "./modules/csv.mjs";
import { isPinned, withPinnedFirst } from "./modules/pins.mjs";
import { needsMfaChallenge, verifiedTotpFactor } from "./modules/mfa.mjs";
import { cleanBulkText, addTag, bulkSummary } from "./modules/bulk.mjs";
import { guideSteps, guideSeenKey } from "./modules/guide.mjs";
import { effectivelyShared, trashChanges, SHARING_ENFORCED } from "./modules/sharing.mjs";
import { $ } from "./ui/dom.mjs";
import { initTimeline, timelineDate, timelineTitle, timelineBaseContent, timelineContent, parseTimelineDate, updateTimelineView, renderTimeline } from "./ui/timeline.mjs";
import { initDashboard, refreshHealth, renderDashboard } from "./ui/dashboard.mjs";
import { initSettings, updateSharingSummary, askMfaCode, closePasswordModal, expirationDate, expirationConsistency, expirationLabel, renderAdminExpirationReview, readStorageFile, renderTrash, logActivity, downloadFile } from "./ui/settings.mjs";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const firebaseAuth = getAuth(app);
const itemsCollection = collection(db, "padletItems");
const supabase = SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const authGateway = supabase ? createAuthGateway(supabase) : null;
let items = [];
let trashItems = [];
   // repères de la frise affichée (voir « Navigation dans la frise »)

const btnTheme = $("btn-theme");
const btnTimeline = $("btn-timeline");
const btnDashboard = $("btn-dashboard");
const btnSettings = $("btn-settings");
const viewThemes = $("view-themes");
const viewTimeline = $("view-timeline");
const viewDashboard = $("view-dashboard");
const viewSettings = $("view-settings");
// Les vues masquées (frise, tableau de bord, paramètres) ne sont redessinées qu'à leur prochain affichage :
// chaque synchronisation Firestore ne recalcule ainsi que ce qui est à l'écran.
const lazyViews = {
    timeline: { section: () => viewTimeline, draw: () => renderTimeline() },
    dashboard: { section: () => viewDashboard, draw: () => renderDashboard() },
    settings: { section: () => viewSettings, draw: () => { renderAdminExpirationReview(); renderTrash(); } }
};
const staleViews = new Set();

const formModal = $("form-modal");
const readModal = $("read-modal");
const timelineFormModal = $("timeline-form-modal");
const docForm = $("doc-form");
const timelineForm = $("timeline-form");
const status = $("app-status");
const searchInput = $("document-search");
const clearSearchButton = $("clear-search");
const themeFilter = $("theme-filter");
const tagFilter = $("tag-filter");
const collectionFilter = $("collection-filter");
const favoriteFilter = $("favorite-filter");
const sortControl = $("sort-control");
const resultsCount = $("results-count");
const gridViewButton = $("view-grid");
const listViewButton = $("view-list");
const selectModeButton = $("select-mode-toggle");
const selectionToolbar = $("selection-toolbar");
const selectionCount = $("selection-count");
const deleteSelectedButton = $("delete-selected");
const activeFilters = $("active-filters");
const filterSummary = $("filter-summary");
const recentlyViewedSection = $("recently-viewed");
const recentlyViewedList = $("recently-viewed-list");
const DISPLAY_MODE_KEY = "padlet-display-mode";
const RECENTLY_VIEWED_LIMIT = 6;
const PERSONAL_PREFERENCE_DEFAULTS = { theme: "system", accent: "indigo", timelineView: "month", timelineAnchor: "" };
let localPreferencesAvailable = true;
function localDateValue(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function parseLocalDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day, 12);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}
function loadPersonalPreferences(userId) {
    try {
        const result = readPersonalPreferences(userId, PERSONAL_PREFERENCE_DEFAULTS, (value) => {
            const anchor = parseLocalDate(value);
            return anchor ? localDateValue(anchor) : null;
        }, { storage: window.localStorage, fallbackAnchor: localDateValue(new Date()) });
        localPreferencesAvailable = result.storageAvailable;
        return result.preferences;
    } catch {
        localPreferencesAvailable = false;
        return { ...PERSONAL_PREFERENCE_DEFAULTS, timelineAnchor: localDateValue(new Date()) };
    }
}
let personalPreferences = loadPersonalPreferences(null);
let timelineAnchor = parseLocalDate(personalPreferences.timelineAnchor) || new Date();
let displayMode = (() => {
    try { return localStorage.getItem(DISPLAY_MODE_KEY) === "list" ? "list" : "grid"; }
    catch { return "grid"; }
})();
let readModalItem = null;
let readModalReturnFocus = null;
let readModalReturnView = "themes";
let docFormBaseline = "";
let timelineFormBaseline = "";
let selectionMode = false;
const selectedDocumentIds = new Set();
const STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024; // quota Supabase (offre Free : 1 Go). Adaptez-le si vous changez d'offre.
const MAX_FILE_BYTES = 50 * 1024 * 1024; // taille maximale par fichier
let storageUsedBytes = null;
let unsubscribeItems = null;
let currentUser = null;
let currentProfile = null;
let firebaseSessionUserId = null;
let firebaseSessionRole = null;

function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle("error", isError);
}

function savePersonalPreferences() {
    if (!currentUser?.id) return;
    personalPreferences.timelineAnchor = localDateValue(timelineAnchor);
    try {
        localPreferencesAvailable = writePersonalPreferences(currentUser.id, personalPreferences, window.localStorage);
    } catch {
        localPreferencesAvailable = false;
        $("settings-status").textContent = "Préférence non enregistrée : le stockage local est indisponible.";
    }
}

function applyAppearance() {
    document.body.dataset.theme = personalPreferences.theme;
    document.body.dataset.accent = personalPreferences.accent;
    $("setting-theme").value = personalPreferences.theme;
    $("setting-accent").value = personalPreferences.accent;
}

function isAdmin() { return hasAdminRole(currentProfile); }

function favoritesStorageKey() { return currentUser?.id ? `padlet-favorites:${currentUser.id}` : ""; }
function favoriteIds() {
    const key = favoritesStorageKey();
    if (!key) return new Set();
    try {
        const stored = JSON.parse(localStorage.getItem(key) || "[]");
        return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : []);
    } catch { return new Set(); }
}
function isFavorite(item) { return favoriteIds().has(item.id); }
function toggleFavorite(item) {
    const key = favoritesStorageKey();
    if (!key || !item?.id) return;
    const ids = favoriteIds();
    ids.has(item.id) ? ids.delete(item.id) : ids.add(item.id);
    localStorage.setItem(key, JSON.stringify([...ids]));
    render();
}

function recentlyViewedStorageKey() { return currentUser?.id ? `padlet-recently-viewed:${currentUser.id}` : ""; }
function recentlyViewedIds() {
    const key = recentlyViewedStorageKey();
    if (!key) return [];
    try {
        const ids = JSON.parse(localStorage.getItem(key) || "[]");
        return Array.isArray(ids) ? [...new Set(ids.filter((id) => typeof id === "string"))].slice(0, RECENTLY_VIEWED_LIMIT) : [];
    } catch { return []; }
}
function rememberRecentlyViewed(item) {
    const key = recentlyViewedStorageKey();
    if (!key || item?.type !== "document" || !item.id) return;
    try { localStorage.setItem(key, JSON.stringify([item.id, ...recentlyViewedIds().filter((id) => id !== item.id)].slice(0, RECENTLY_VIEWED_LIMIT))); }
    catch { /* L'accès rapide reste facultatif si le navigateur désactive le stockage local. */ }
}
function renderRecentlyViewed() {
    recentlyViewedList.replaceChildren();
    const byId = new Map(documentItems().map((item) => [item.id, item]));
    const recent = recentlyViewedIds().map((id) => byId.get(id)).filter(Boolean);
    recent.forEach((item) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "recent-document-button";
        button.dataset.documentId = item.id;
        button.textContent = item.title || "Sans titre";
        button.addEventListener("click", () => openReadModal(item));
        recentlyViewedList.append(button);
    });
    recentlyViewedSection.classList.toggle("hidden", recent.length === 0 || viewThemes.classList.contains("hidden"));
}

function applyRoleUi() {
    $("btn-add").classList.toggle("hidden", !isAdmin());
    $("btn-admin-users").classList.toggle("hidden", !isAdmin());
    $("admin-backup-panel").classList.toggle("hidden", !isAdmin());
    selectModeButton.classList.toggle("hidden", !isAdmin());
    if (!isAdmin()) { selectionMode = false; selectedDocumentIds.clear(); }
    formModal.classList.add("hidden");
    timelineFormModal.classList.add("hidden");
    updateSelectionToolbar();
    renderAdminExpirationReview();
}

function setAuthenticatedUi(user, profile = null) {
    if (currentUser?.id !== user?.id) {
        selectionMode = false;
        selectedDocumentIds.clear();
        healthChecked = false; backupNotice = ""; bannerDismissed = false; noteLoadedFor = ""; guideChecked = false;
        personalPreferences = loadPersonalPreferences(user?.id);
        timelineAnchor = parseLocalDate(personalPreferences.timelineAnchor) || new Date();
        applyAppearance();
        $("settings-status").textContent = localPreferencesAvailable ? "" : "Stockage local indisponible : les valeurs par défaut sont utilisées.";
    }
    currentUser = user;
    currentProfile = profile;
    const username = profile?.username || user?.user_metadata?.username || "utilisateur";
    const roleLabel = profile?.role === "admin" ? "Administrateur" : "Utilisateur";
    $("auth-user").textContent = user ? username : ""; $("btn-account").title = user ? roleLabel : "";
    $("btn-account").classList.toggle("hidden", !user);
    $("btn-sign-out").classList.toggle("hidden", !user);
    $("auth-modal").classList.toggle("hidden", Boolean(user));
    applyRoleUi();
    updateReminders();
}

function requireAdmin() {
    if (isAdmin()) return true;
    setStatus("Cette action est réservée aux administrateurs.", true);
    return false;
}

async function refreshAdminFirestoreSession() {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error || !session || session.user.id !== currentUser?.id) throw new Error("Session Supabase invalide. Reconnectez-vous.");
    const profile = await authGateway.loadProfile(session.user);
    currentProfile = profile;
    if (!isAdmin()) {
        applyRoleUi();
        throw new Error("Cette action est réservée aux administrateurs.");
    }
    // Reissue the Firebase token before a mutation so a role change cannot leave
    // an administrator with a stale Firebase claim (or vice versa).
    if (firebaseSessionUserId !== session.user.id || firebaseSessionRole !== "admin") await startFirestoreSession(session);
    if (firebaseSessionUserId !== session.user.id || firebaseSessionRole !== "admin") {
        throw new Error("Session Firebase administrateur invalide. Reconnectez-vous.");
    }
}

// Une écoute refusée par Firestore est définitivement fermée par le SDK : la liste ne se met plus à jour. On retente UNE
// fois par minute avec un jeton neuf ; sinon on affiche le code d'erreur exact au lieu d'un message générique.
let lastListenerRecovery = 0;
async function recoverFirestoreListener(error) {
    const code = error?.code || "inconnu";
    if (!currentUser || code !== "permission-denied" || Date.now() - lastListenerRecovery < 60000) {
        setStatus(`Connexion Firestore interrompue (code : ${code}). Rechargez la page ; si cela persiste, vérifiez les règles Firestore publiées.`, true);
        return;
    }
    lastListenerRecovery = Date.now();
    setStatus("Connexion Firestore refusée (permission-denied). Nouvelle tentative avec un jeton neuf…", true);
    try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error("Session Supabase absente.");
        await startFirestoreSession(session);
    } catch (retryError) {
        console.error("Reconnexion Firestore impossible :", retryError);
        setStatus("Reconnexion impossible. Rechargez la page ou reconnectez-vous ; si cela persiste, vérifiez les règles Firestore publiées.", true);
    }
}

async function startFirestoreSession(session) {
    if (!session?.access_token || session.user.id !== currentUser?.id) throw new Error("Session Supabase invalide. Reconnectez-vous.");
    setStatus("Connexion sécurisée à Firestore…");
    // Do not rely on the SDK's cached authorization header: the custom token must
    // be minted from the Supabase session that just supplied the current profile.
    const { data, error } = await supabase.functions.invoke("firebase-custom-token", {
        headers: { Authorization: `Bearer ${session.access_token}` }
    });
    if (error) throw error;
    if (!data?.token) throw new Error("La fonction Firebase n'a pas retourné de jeton.");
    if (data.uid !== session.user.id || data.role !== currentProfile?.role) {
        throw new Error("La réponse de firebase-custom-token ne correspond pas à la session Supabase actuelle. Vérifiez le déploiement de l'Edge Function.");
    }
    unsubscribeItems?.();
    unsubscribeItems = null;
    await firebaseSignOut(firebaseAuth);
    const credential = await signInWithCustomToken(firebaseAuth, data.token);
    const token = await getIdTokenResult(credential.user, true);
    if (credential.user.uid !== session.user.id) {
        await firebaseSignOut(firebaseAuth);
        throw new Error("L'UID du jeton Firebase ne correspond pas à la session Supabase actuelle.");
    }
    if (token.claims.role !== currentProfile?.role) {
        await firebaseSignOut(firebaseAuth);
        throw new Error("Le jeton Firebase ID ne contient pas le rôle Supabase actuel. Vérifiez le déploiement de firebase-custom-token.");
    }
    firebaseSessionUserId = credential.user.uid;
    firebaseSessionRole = token.claims.role;
    // Administrateur : toutes les fiches. Utilisateur ordinaire : seulement les fiches partagées (les règles « partage » l'exigent aussi, voir docs/PARTAGE.md).
    const itemsSource = firebaseSessionRole === "admin" || !SHARING_ENFORCED ? itemsCollection : query(itemsCollection, where("shared", "==", true));
    unsubscribeItems = onSnapshot(itemsSource,
        (snapshot) => {
            ({ active: items, trashed: trashItems } = splitTrash(snapshot.docs.map((item) => item.data())));
            const availableIds = new Set(documentItems().map((item) => item.id));
            [...selectedDocumentIds].forEach((id) => { if (!availableIds.has(id)) selectedDocumentIds.delete(id); });
            render();
            setStatus(`${items.length} élément${items.length > 1 ? "s" : ""} synchronisé${items.length > 1 ? "s" : ""}.`);
            openFromHash();
            updatePdfIndexSummary();
            renderSavedSearches();
            updateSharingSummary();
            maybeShowGuide();
            updateReminders();
            if (isAdmin() && !healthChecked) { healthChecked = true; refreshHealth(); }
        },
        (error) => { console.error("Écoute Firestore interrompue :", error?.code, error); recoverFirestoreListener(error); });
    await refreshStorageUsage();
}

// --- Échéance terminée / rouverte (administrateur) : champs `done` et `doneAt`, l'échéance reste dans la frise et n'est pas supprimée.
function updateReadDoneButton() {
    const button = $("read-done");
    const visible = Boolean(readModalItem) && readModalItem.type === "deadline" && isAdmin();
    button.classList.toggle("hidden", !visible);
    updateReadExtras();
    if (visible) button.textContent = isDone(readModalItem) ? `Terminée le ${dateLabel(readModalItem.doneAt || "")} — rouvrir` : "Marquer comme terminée";
}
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
            else if (items.some((entry) => entry.id === next.id)) nextMessage = ` La prochaine occurrence (${dateLabel(next.date)}) existe déjà.`;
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

// --- Recherches enregistrées : stockées dans le navigateur, une liste par utilisateur (comme les favoris).
function savedSearchesKey() { return currentUser?.id ? `padlet-saved-searches:${currentUser.id}` : ""; }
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
function renderSavedSearches(selectedName = $("saved-searches").value) {
    const select = $("saved-searches"), list = loadSavedSearches();
    select.replaceChildren(new Option("— Choisir —", ""), ...list.map((entry) => new Option(entry.name, entry.name)));
    select.value = list.some((entry) => entry.name === selectedName) ? selectedName : "";
}
$("saved-searches").addEventListener("change", (event) => {
    const entry = loadSavedSearches().find((item) => item.name === event.target.value);
    if (!entry) return;
    searchInput.value = entry.query; themeFilter.value = entry.theme; tagFilter.value = entry.tag; collectionFilter.value = entry.collection || ""; favoriteFilter.value = entry.favorites; sortControl.value = entry.sort;
    render();
    setStatus(`Recherche « ${entry.name} » appliquée.`);
});
$("save-search").addEventListener("click", () => {
    const result = addSaved(loadSavedSearches(), { name: $("saved-search-name").value, query: searchInput.value, theme: themeFilter.value, tag: tagFilter.value, collection: collectionFilter.value, favorites: favoriteFilter.value, sort: sortControl.value });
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

// --- Actions groupées (administrateur) : partager, thème, tag sur la sélection. Bilan détaillé, échecs listés, rien de silencieux.
async function bulkUpdateSelected(description, patchFor) {
    if (!requireAdmin()) return;
    const selected = [...new Map(documentItems().filter((item) => selectedDocumentIds.has(item.id)).map((item) => [item.id, item])).values()];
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

// --- Guide de première utilisation : s'affiche une seule fois par compte, relançable depuis le menu du compte.
function openGuide() {
    const list = $("guide-steps");
    list.replaceChildren(...guideSteps(isAdmin() ? "admin" : "user").map(([title, text]) => { const li = document.createElement("li"), strong = document.createElement("strong"); strong.textContent = title; li.append(strong, text); return li; }));
    $("guide-modal").classList.remove("hidden"); $("guide-ok").focus();
}
function closeGuide() { $("guide-modal").classList.add("hidden"); }
let guideChecked = false;
function maybeShowGuide() {
    if (guideChecked || !currentUser || !currentProfile) return;
    guideChecked = true;
    const key = guideSeenKey(currentUser.id);
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch { return; }
    openGuide();
}
$("btn-guide").addEventListener("click", () => { setAccountMenu(false); openGuide(); });
$("close-guide").addEventListener("click", closeGuide);
$("guide-ok").addEventListener("click", closeGuide);

// --- Export CSV des fiches affichées (filtres et recherche en cours) ---
$("export-csv").addEventListener("click", () => {
    const rows = filteredItems();
    if (!rows.length) { $("settings-status").textContent = "Aucune fiche à exporter."; return; }
    downloadFile(`padlet-fiches-${localDateValue(new Date())}.csv`, toCsv(rows, ITEM_COLUMNS), "text/csv;charset=utf-8");
    $("settings-status").textContent = `${rows.length} fiche(s) exportée(s) (CSV, séparateur « ; »).`;
});

// --- Fiche : statut « en cours », épingler, note privée de l'administrateur (collection adminNotes, lisible par les administrateurs seulement) ---
let noteLoadedFor = "";
function updateReadExtras() {
    const admin = isAdmin() && Boolean(readModalItem);
    const progress = $("read-progress"), pin = $("read-pin"), note = $("read-admin-note");
    const deadlineOpen = admin && readModalItem.type === "deadline" && !isDone(readModalItem);
    progress.classList.toggle("hidden", !deadlineOpen);
    if (deadlineOpen) progress.textContent = deadlineStatus(readModalItem) === "inprogress" ? "En cours — remettre à faire" : "Marquer en cours";
    pin.classList.toggle("hidden", !admin);
    if (admin) pin.textContent = isPinned(readModalItem) ? "Désépingler" : "Épingler en haut";
    note.classList.toggle("hidden", !admin);
    if (admin && noteLoadedFor !== readModalItem.id) {
        noteLoadedFor = readModalItem.id; $("read-note-text").value = ""; $("read-note-status").textContent = "";
        getDoc(doc(db, "adminNotes", readModalItem.id)).then((snap) => { if (noteLoadedFor === readModalItem?.id) $("read-note-text").value = snap.exists() ? snap.data().text || "" : ""; })
            .catch((error) => { $("read-note-status").textContent = error?.code === "permission-denied" ? "Notes non activées (règles Firestore à publier)." : ""; });
    }
}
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
        if (text) await setDoc(doc(db, "adminNotes", readModalItem.id), { text, updatedAt: serverTimestamp(), updatedBy: currentUser.id });
        else await deleteDoc(doc(db, "adminNotes", readModalItem.id)).catch(() => {});
        status.textContent = text ? "Note enregistrée." : "Note supprimée.";
    } catch (error) { console.error(error); status.textContent = error?.code === "permission-denied" ? "Notes non activées (règles Firestore à publier)." : "Enregistrement impossible."; }
    finally { button.disabled = false; }
});

// --- Bandeau de rappel (échéances proches ou dépassées, sauvegarde) et état de la connexion ---
let bannerDismissed = false, backupNotice = "";
function updateReminders() {
    const banner = $("reminder-banner");
    const message = [reminderMessage(reminderSummary(items, localDateValue(new Date()))), isAdmin() ? backupNotice : ""].filter(Boolean).join(" · ");
    if (!currentUser || !message || bannerDismissed) { banner.classList.add("hidden"); banner.replaceChildren(); return; }
    const text = document.createElement("span"); text.textContent = `⚠ ${message}`;
    const open = document.createElement("button"); open.type = "button"; open.textContent = "Voir le tableau de bord"; open.addEventListener("click", () => setView("dashboard"));
    const hide = document.createElement("button"); hide.type = "button"; hide.textContent = "Masquer"; hide.addEventListener("click", () => { bannerDismissed = true; updateReminders(); });
    banner.replaceChildren(text, open, hide); banner.classList.remove("hidden");
}
function updateOnlineBanner() { $("offline-banner").classList.toggle("hidden", navigator.onLine !== false); }
window.addEventListener("online", updateOnlineBanner); window.addEventListener("offline", updateOnlineBanner); updateOnlineBanner();

let healthChecked = false;

// --- Raccourcis clavier (hors champs de saisie) : / rechercher · ? guide · n ajouter (admin) · 1 2 3 changer de vue ---
document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !currentUser) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (document.querySelector(".modal:not(.hidden)")) return;
    if (event.key === "/") { event.preventDefault(); setView("themes"); searchInput.focus(); }
    else if (event.key === "?") { event.preventDefault(); openGuide(); }
    else if (event.key === "n" && isAdmin()) { event.preventDefault(); $("btn-add").click(); }
    else if (event.key === "1") btnTheme.click();
    else if (event.key === "2") btnTimeline.click();
    else if (event.key === "3") btnDashboard.click();
});

// --- Lien direct vers une fiche : #fiche=<id>. Seules les fiches actives déjà autorisées par Firestore sont ouvertes
// (une fiche en corbeille ou inexistante affiche « introuvable ») ; aucun contenu n'est exposé par l'URL elle-même.
let handledHashId = "";
function hashItemId() { const match = /^#fiche=([A-Za-z0-9_-]{1,128})$/.exec(window.location.hash); return match ? match[1] : ""; }
function openFromHash() {
    const id = hashItemId();
    if (!id || id === handledHashId || !currentUser) return;
    handledHashId = id;
    const item = items.find((entry) => entry.id === id);
    if (item) openReadModal(item); else setStatus("Ce lien pointe vers une fiche introuvable, supprimée ou non accessible.", true);
}
window.addEventListener("hashchange", () => { handledHashId = ""; openFromHash(); });
async function copyReadLink() {
    if (!readModalItem?.id) return;
    const link = `${window.location.origin}${window.location.pathname}#fiche=${readModalItem.id}`;
    try { await navigator.clipboard.writeText(link); setStatus("Lien copié dans le presse-papiers."); }
    catch { setStatus(`Copie automatique impossible. Lien : ${link}`, true); }
}

// --- Export .ics (échéances + expirations de documents) : fichier ponctuel, pas de synchronisation.
$("export-calendar").addEventListener("click", () => {
    const { events, skipped } = buildCalendarEvents(items);
    if (!events.length) { $("settings-status").textContent = "Aucune échéance ou expiration datée à exporter."; return; }
    const blob = new Blob([buildIcs(events)], { type: "text/calendar;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob); link.download = `padlet-echeances-${localDateValue(new Date())}.ics`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    $("settings-status").textContent = `${events.length} événement${events.length > 1 ? "s" : ""} exporté${events.length > 1 ? "s" : ""}${skipped.length ? ` · ${skipped.length} ignoré${skipped.length > 1 ? "s" : ""} (date invalide)` : ""}.`;
});

$("app-version").textContent = `Version ${APP_VERSION}`;

async function initialiseAuthentication() {
    if (!supabase) { setStatus("La configuration Supabase est absente.", true); return; }
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { setAuthenticatedUi(null); setStatus("Connectez-vous pour accéder au tableau."); return; }
    try {
        setAuthenticatedUi(session.user, await authGateway.loadProfile(session.user));
        await startFirestoreSession(session);
    }
    catch (error) { console.error(error); setStatus("La connexion Firebase sécurisée a échoué. Contactez un administrateur.", true); }
}

$("auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = normalizeUsername($("auth-username").value);
    const password = $("auth-password").value;
    const submit = $("auth-submit");
    $("auth-error").textContent = "";
    submit.disabled = true;
    try {
        const { data, error } = await authGateway.signInWithUsername(username, password);
        if (error) throw error;
        const level = (await supabase.auth.mfa.getAuthenticatorAssuranceLevel()).data;
        if (needsMfaChallenge(level)) {
            const factor = verifiedTotpFactor((await supabase.auth.mfa.listFactors()).data);
            if (factor && !(await askMfaCode(factor.id))) { await supabase.auth.signOut(); $("auth-error").textContent = "Connexion annulée : le code de vérification est requis."; return; }
        }
        setAuthenticatedUi(data.user, await authGateway.loadProfile(data.user));
        const { data: { session } } = await supabase.auth.getSession();
        await startFirestoreSession(session);
    } catch (error) { console.error(error); $("auth-error").textContent = "Identifiant ou mot de passe incorrect, ou connexion indisponible."; }
    finally { submit.disabled = false; }
});

$("btn-sign-out").addEventListener("click", async () => {
    await signOutCurrentUser();
});

function formatTags(tags = "") { return tags.split(",").map((tag) => tag.trim()).filter(Boolean); }

function normalizeSearchText(value = "") {
    return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr-FR");
}

function normalizeOrganizationValue(value = "") {
    return normalizeSearchText(value).replace(/\s+/g, " ").trim();
}

function highlightSearchTerms(container) {
    const terms = [...new Set(normalizeSearchText(searchInput.value).trim().split(/\s+/).filter(Boolean))];
    if (!terms.length) return;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
        if (node.nodeValue.trim() && !node.parentElement?.closest("a, mark")) textNodes.push(node);
    }
    textNodes.forEach((textNode) => {
        const original = textNode.nodeValue;
        let foldedText = "";
        const offsets = [];
        for (let index = 0; index < original.length;) {
            const character = String.fromCodePoint(original.codePointAt(index));
            const end = index + character.length;
            for (const foldedCharacter of normalizeSearchText(character)) {
                foldedText += foldedCharacter;
                offsets.push({ start: index, end });
            }
            if (!normalizeSearchText(character) && /[\u0300-\u036f]/.test(character) && offsets.length) offsets[offsets.length - 1].end = end;
            index = end;
        }
        const ranges = [];
        terms.forEach((term) => {
            let index = 0;
            while ((index = foldedText.indexOf(term, index)) !== -1) {
                ranges.push({ start: offsets[index].start, end: offsets[index + term.length - 1].end });
                index += term.length;
            }
        });
        if (!ranges.length) return;
        ranges.sort((a, b) => a.start - b.start || a.end - b.end);
        const merged = ranges.reduce((result, range) => {
            const previous = result[result.length - 1];
            if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
            else result.push({ ...range });
            return result;
        }, []);
        const fragment = document.createDocumentFragment();
        let cursor = 0;
        merged.forEach(({ start, end }) => {
            fragment.append(document.createTextNode(original.slice(cursor, start)));
            const mark = document.createElement("mark");
            mark.textContent = original.slice(start, end);
            fragment.append(mark);
            cursor = end;
        });
        fragment.append(document.createTextNode(original.slice(cursor)));
        textNode.replaceWith(fragment);
    });
}

function displayTheme(value = "") { return String(value).trim().replace(/\s+/g, " "); }

function documentItems() { return items.filter((item) => item.type === "document"); }

function organizationOptions(values, formatter = (value) => value) {
    const options = new Map();
    values.forEach((value) => {
        const label = formatter(value);
        const key = normalizeOrganizationValue(label);
        if (key && !options.has(key)) options.set(key, label);
    });
    return [...options.entries()].sort(([, a], [, b]) => a.localeCompare(b, "fr"));
}

function updateSelectOptions(select, options) {
    const selected = select.value;
    select.replaceChildren(new Option("Tous", ""), ...options.map(([value, label]) => new Option(label, value)));
    select.value = options.some(([value]) => value === selected) ? selected : "";
}

function updateOrganizationControls() {
    const documents = documentItems();
    const themes = organizationOptions(documents.map((item) => item.theme), displayTheme);
    const tags = organizationOptions(documents.flatMap((item) => formatTags(item.tags)));
    updateSelectOptions(themeFilter, themes);
    updateSelectOptions(tagFilter, tags);
    updateSelectOptions(collectionFilter, organizationOptions(documents.flatMap((item) => formatTags(item.collections))));
    const themeList = $("existing-themes");
    themeList.replaceChildren(...themes.map(([, label]) => new Option(label, label)));
}

function appendInlineMarkdown(container, value) {
    const pattern = /(\*\*|__)(.+?)\1|(\*|_)(.+?)\3|\[([^\]]+)\]\(([^\s)]+)\)/g;
    let lastIndex = 0;
    for (const match of String(value).matchAll(pattern)) {
        container.append(document.createTextNode(value.slice(lastIndex, match.index)));
        if (match[1]) {
            const strong = document.createElement("strong");
            strong.textContent = match[2];
            container.append(strong);
        } else if (match[3]) {
            const emphasis = document.createElement("em");
            emphasis.textContent = match[4];
            container.append(emphasis);
        } else {
            const url = match[6];
            try {
                const parsedUrl = new URL(url);
                if (["http:", "https:", "mailto:"].includes(parsedUrl.protocol)) {
                    const link = document.createElement("a");
                    link.href = parsedUrl.href;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.textContent = match[5];
                    container.append(link);
                } else container.append(document.createTextNode(match[0]));
            } catch { container.append(document.createTextNode(match[0])); }
        }
        lastIndex = match.index + match[0].length;
    }
    container.append(document.createTextNode(value.slice(lastIndex)));
}

function appendParagraph(container, lines) {
    const paragraph = document.createElement("p");
    lines.forEach((line, index) => {
        if (index) paragraph.append(document.createElement("br"));
        appendInlineMarkdown(paragraph, line);
    });
    container.append(paragraph);
}

function renderMarkdownSummary(container, value) {
    container.replaceChildren();
    const lines = String(value || "").replace(/\r\n?/g, "\n").split("\n");
    let index = 0;
    while (index < lines.length) {
        if (!lines[index].trim()) { index += 1; continue; }
        const heading = lines[index].match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
            const element = document.createElement(`h${heading[1].length}`);
            appendInlineMarkdown(element, heading[2]);
            container.append(element); index += 1; continue;
        }
        const quote = lines[index].match(/^>\s?(.*)$/);
        if (quote) {
            const blockquote = document.createElement("blockquote");
            const quoteLines = [];
            while (index < lines.length && (lines[index].match(/^>\s?(.*)$/))) quoteLines.push(lines[index++].replace(/^>\s?/, ""));
            appendParagraph(blockquote, quoteLines); container.append(blockquote); continue;
        }
        const list = lines[index].match(/^(?:[-*+]\s+|\d+\.\s+)(.*)$/);
        if (list) {
            const ordered = /^\d+\.\s+/.test(lines[index]);
            const element = document.createElement(ordered ? "ol" : "ul");
            const matcher = ordered ? /^\d+\.\s+(.*)$/ : /^[-*+]\s+(.*)$/;
            while (index < lines.length) {
                const entry = lines[index].match(matcher);
                if (!entry) break;
                const item = document.createElement("li");
                appendInlineMarkdown(item, entry[1]); element.append(item); index += 1;
            }
            container.append(element); continue;
        }
        const paragraphLines = [];
        while (index < lines.length && lines[index].trim() && !/^(#{1,3})\s+|^>\s?|^(?:[-*+]\s+|\d+\.\s+)/.test(lines[index])) paragraphLines.push(lines[index++]);
        appendParagraph(container, paragraphLines);
    }
}

function filteredItems() {
    // Every search word must match somewhere in the item's searchable text; accents and case are ignored.
    const terms = normalizeSearchText(searchInput.value).trim().split(/\s+/).filter(Boolean);
    const seen = new Set();
    return items.filter((item) => {
        const identity = item.id || item;
        const haystack = normalizeSearchText([
            item.title, item.summary, item.description, item.tags, item.collections, item.theme, item.content,
            item.fileName, item.fileType, item.date, item.publishedAt, item.expiresAt, item.retentionMonths
        ].filter((value) => value !== null && value !== undefined && value !== "").join(" ")) + foldedPdfText(item);
        const matchesSearch = terms.every((term) => haystack.includes(term));
        const matchesTheme = !themeFilter.value || normalizeOrganizationValue(item.theme) === themeFilter.value;
        const matchesTag = !tagFilter.value || formatTags(item.tags).some((tag) => normalizeOrganizationValue(tag) === tagFilter.value);
        const matchesCollection = !collectionFilter.value || formatTags(item.collections).some((name) => normalizeOrganizationValue(name) === collectionFilter.value);
        const matchesFavorite = favoriteFilter.value !== "favorites" || (item.type === "document" && isFavorite(item));
        const matches = matchesSearch && matchesTheme && matchesTag && matchesCollection && matchesFavorite;
        if (!matches || seen.has(identity)) return false;
        seen.add(identity);
        return true;
    });
}

function updateExpirationPreview() {
    const months = Number($("doc-retention").value);
    const expiresAt = addMonthsToDate($("doc-date").value, months);
    const isPast = expiresAt && isDueForPurge(expiresAt, new Date().toISOString().slice(0, 10));
    $("expiration-preview").textContent = expiresAt
        ? `${months} mois à partir de la date du document : ${dateLabel(expiresAt)}. Le document reste disponible jusqu’à la fin de cette date.${isPast ? " Cette date est déjà passée ; une confirmation sera demandée avant l’enregistrement." : ""}`
        : months ? "Choisissez une date du document valide pour calculer l’échéance." : "Aucune durée de conservation : ce document ne sera pas supprimé automatiquement.";
}

function formatMegabytes(bytes) {
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} Go` : `${mb.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
}

function updateStorageIndicator(usedBytes, message = "") {
    const indicator = $("storage-indicator");
    if (!Number.isFinite(usedBytes)) {
        $("storage-value").textContent = message || "Indisponible";
        $("storage-remaining").textContent = "";
        return;
    }
    const ratio = Math.min(1, usedBytes / STORAGE_LIMIT_BYTES);
    const remaining = Math.max(0, STORAGE_LIMIT_BYTES - usedBytes);
    $("storage-value").textContent = `${formatMegabytes(usedBytes)} / ${formatMegabytes(STORAGE_LIMIT_BYTES)}`;
    $("storage-remaining").textContent = `Espace restant : ${formatMegabytes(remaining)}`;
    $("storage-progress").style.width = `${ratio * 100}%`;
    indicator.classList.toggle("warning", ratio >= 0.8 && ratio < 0.95);
    indicator.classList.toggle("alert", ratio >= 0.95);
}

async function listStorageFiles(path = "") {
    const files = [];
    let offset = 0;
    while (true) {
        const { data, error } = await supabase.storage.from("documents").list(path, { limit: 1000, offset });
        if (error) throw error;
        files.push(...data);
        if (data.length < 1000) break;
        offset += data.length;
    }
    const result = [];
    for (const entry of files) {
        const entryPath = path ? `${path}/${entry.name}` : entry.name;
        if (entry.id) result.push(entry);
        else result.push(...await listStorageFiles(entryPath));
    }
    return result;
}

async function refreshStorageUsage() {
    if (!supabase) { updateStorageIndicator(null, "Non configuré"); return; }
    try {
        const { data, error } = await supabase.rpc("documents_storage_usage");
        if (!error && data !== null && Number.isFinite(Number(data))) storageUsedBytes = Number(data);
        else {
            console.warn("Fonction documents_storage_usage indisponible, calcul par listage.", error);
            const files = await listStorageFiles();
            storageUsedBytes = files.reduce((total, file) => total + Number(file.metadata?.size || 0), 0);
            if (storageUsedBytes === 0 && documentItems().some((item) => item.filePath)) throw new Error("Mesure impossible : appliquez la migration SQL documents_storage_usage.");
        }
        updateStorageIndicator(storageUsedBytes);
        renderWhenVisible("dashboard");
    } catch (error) {
        console.error("Calcul du stockage impossible.", error);
        storageUsedBytes = null;
        updateStorageIndicator(null, "Indisponible");
        renderWhenVisible("dashboard");
    }
}

function createStorageFilePath(id, fileName) {
    const safeName = (fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || "document").slice(-150);
    const randomId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16)).join("-");
    return `${id}/${Date.now()}-${randomId}-${safeName}`;
}

function render() {
    updateOrganizationControls();
    clearSearchButton.classList.toggle("hidden", !searchInput.value);
    renderResultsCount();
    renderActiveFilters();
    updateSelectionToolbar();
    renderRecentlyViewed();
    renderThemes();
    renderWhenVisible("timeline");
    renderWhenVisible("dashboard");
    renderWhenVisible("settings");
}

function renderWhenVisible(name) {
    const view = lazyViews[name];
    if (view.section().classList.contains("hidden")) { staleViews.add(name); return; }
    staleViews.delete(name);
    view.draw();
}

function renderResultsCount() {
    const count = filteredItems().filter((item) => item.type === "document").length;
    const hasSearch = Boolean(searchInput.value.trim());
    const hasFilters = Boolean(themeFilter.value || tagFilter.value || collectionFilter.value || favoriteFilter.value);
    if (!count && (hasSearch || hasFilters)) resultsCount.textContent = "Aucun document ne correspond à vos critères.";
    else if (hasSearch) resultsCount.textContent = `${count} document${count > 1 ? "s" : ""} correspondant à votre recherche`;
    else if (hasFilters) resultsCount.textContent = `${count} document${count > 1 ? "s" : ""} correspondant à vos filtres`;
    else resultsCount.textContent = `${count} document${count > 1 ? "s" : ""}`;
}

function renderActiveFilters() {
    activeFilters.replaceChildren();
    const filterCount = [themeFilter.value, tagFilter.value, collectionFilter.value, favoriteFilter.value].filter(Boolean).length + (sortControl.value !== "date-desc" ? 1 : 0);
    $("filters-badge").textContent = String(filterCount); $("filters-badge").classList.toggle("hidden", !filterCount);
    const criteria = [];
    const query = searchInput.value.trim();
    if (query) criteria.push({ label: `Recherche : ${query}`, clear: () => { searchInput.value = ""; } });
    if (themeFilter.value) criteria.push({ label: `Thème : ${themeFilter.selectedOptions[0]?.textContent || themeFilter.value}`, clear: () => { themeFilter.value = ""; } });
    if (tagFilter.value) criteria.push({ label: `Tag : ${tagFilter.selectedOptions[0]?.textContent || tagFilter.value}`, clear: () => { tagFilter.value = ""; } });
    if (collectionFilter.value) criteria.push({ label: `Collection : ${collectionFilter.selectedOptions[0]?.textContent || collectionFilter.value}`, clear: () => { collectionFilter.value = ""; } });
    if (favoriteFilter.value) criteria.push({ label: "Favoris", clear: () => { favoriteFilter.value = ""; } });
    const selectedSort = sortControl.options[sortControl.selectedIndex];
    criteria.push({ label: `Tri : ${selectedSort?.textContent || sortControl.value}`, clear: () => { sortControl.value = "date-desc"; } });
    criteria.forEach(({ label, clear }) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "active-filter-chip";
        chip.textContent = `${label} ×`;
        chip.setAttribute("aria-label", `Retirer le critère ${label}`);
        chip.addEventListener("click", () => { clear(); render(); });
        activeFilters.append(chip);
    });
    filterSummary.classList.toggle("hidden", criteria.length === 0);
}

function updateSelectionToolbar() {
    const selectedCount = selectedDocumentIds.size;
    const visibleIds = new Set(filteredItems().filter((item) => item.type === "document").map((item) => item.id));
    const hiddenSelectedCount = [...selectedDocumentIds].filter((id) => !visibleIds.has(id)).length;
    selectionToolbar.classList.toggle("hidden", !selectionMode);
    selectModeButton.setAttribute("aria-pressed", String(selectionMode));
    selectModeButton.textContent = selectionMode ? "Annuler la sélection" : "Sélectionner";
    selectionCount.textContent = `${selectedCount} document${selectedCount === 1 ? "" : "s"} sélectionné${selectedCount === 1 ? "" : "s"}${hiddenSelectedCount ? ` (${hiddenSelectedCount} hors filtres)` : ""}`;
    deleteSelectedButton.classList.toggle("hidden", !isAdmin() || selectedCount === 0);
    $("bulk-actions").classList.toggle("hidden", !isAdmin() || selectedCount === 0);
}

function setSelectionMode(enabled) {
    selectionMode = Boolean(enabled) && isAdmin();
    if (!selectionMode) selectedDocumentIds.clear();
    updateSelectionToolbar();
    renderThemes();
}

function toggleDocumentSelection(item, checked) {
    if (!item?.id || item.type !== "document") return;
    if (checked) selectedDocumentIds.add(item.id);
    else selectedDocumentIds.delete(item.id);
    updateSelectionToolbar();
}

function resetFilters() {
    searchInput.value = "";
    themeFilter.value = "";
    tagFilter.value = "";
    collectionFilter.value = "";
    favoriteFilter.value = "";
    sortControl.value = "date-desc";
    render();
}

function renderThemes() {
    viewThemes.replaceChildren();
    viewThemes.classList.toggle("list-view", displayMode === "list");
    gridViewButton.setAttribute("aria-pressed", String(displayMode === "grid"));
    listViewButton.setAttribute("aria-pressed", String(displayMode === "list"));
    const documents = filteredItems().filter((item) => item.type === "document");
    if (!documents.length) {
        const hasCriteria = Boolean(searchInput.value.trim() || themeFilter.value || tagFilter.value || collectionFilter.value || favoriteFilter.value);
        const emptyMessage = favoriteFilter.value === "favorites"
            ? "Aucun document favori ne correspond à ces critères. Vous pouvez réinitialiser les filtres pour tout afficher."
            : hasCriteria
                ? "Aucun document ne correspond à vos critères. Vous pouvez réinitialiser les filtres pour tout afficher."
                : "Aucun document pour le moment. Ajoutez-en un pour commencer.";
        viewThemes.append(createEmpty(emptyMessage));
        return;
    }
    if (displayMode === "list") {
        sortDocuments(documents).forEach((item) => viewThemes.append(createDocumentCard(item)));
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
        viewThemes.append(column);
    });
}

function createEmpty(message) { const el = document.createElement("p"); el.className = "empty-state"; el.textContent = message; return el; }
function sortByDate(a, b) { return new Date(a.date) - new Date(b.date); }

function sortDocuments(documents) {
    const byTitle = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), "fr", { sensitivity: "base" });
    const comparators = {
        "date-desc": (a, b) => sortByDate(b, a),
        "date-asc": sortByDate,
        "title-asc": byTitle,
        "title-desc": (a, b) => byTitle(b, a)
    };
    return withPinnedFirst([...documents].sort(comparators[sortControl.value] || comparators["date-desc"]));
}

function createDocumentCard(item) {
    const card = document.createElement("article");
    card.className = `doc-card${displayMode === "list" ? " doc-list-row" : ""}`;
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
    if (selectionMode) {
        const selectLabel = document.createElement("label");
        selectLabel.className = "document-select";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedDocumentIds.has(item.id);
        checkbox.setAttribute("aria-label", `Sélectionner ${item.title || "ce document"}`);
        checkbox.addEventListener("click", (event) => event.stopPropagation());
        checkbox.addEventListener("change", () => toggleDocumentSelection(item, checkbox.checked));
        selectLabel.append(checkbox);
        header.append(selectLabel);
    }
    header.append(title, favorite);
    const date = document.createElement("p"); date.className = "card-date";
    date.textContent = displayMode === "list"
        ? `Ajouté le ${dateLabel(String(item.publishedAt || item.date || "").slice(0, 10))}`
        : dateLabel(item.date);
    const expiration = expirationLabel(item);
    const summary = document.createElement("div"); summary.className = "doc-summary-preview"; renderMarkdownSummary(summary, item.summary || "Sans résumé");
    if (item.summary) highlightSearchTerms(summary);
    const tags = createTagButtons(item.tags);
    const actions = createActions(item);
    card.append(header);
    if (displayMode === "list") {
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
    if (item.type === "document" && (item.fileType || "").startsWith("image/") && item.filePath && displayMode !== "list") {
        const thumb = document.createElement("img"); thumb.className = "card-thumb"; thumb.loading = "lazy"; thumb.alt = ""; thumb.hidden = true;
        thumb.addEventListener("load", () => { thumb.hidden = false; }); thumb.addEventListener("error", () => thumb.remove());
        const load = () => resolveFileUrl(item).then((url) => { if (url) thumb.src = url; else thumb.remove(); });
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
    const hiddenMatches = hiddenMatchFields(item, searchTerms(searchInput.value));
    if (hiddenMatches.length) { const hint = document.createElement("p"); hint.className = "search-hint"; hint.textContent = `Trouvé aussi dans : ${hiddenMatches.join(", ")}`; card.append(hint); }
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
    tagFilter.value = normalizeOrganizationValue(tag);
    closeReadModal();
    setView(false);
    render();
    tagFilter.focus();
}

function createTagButtons(tagsValue) {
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

function formSnapshot(form) {
    return JSON.stringify([...form.elements].map((control) => ({
        name: control.name || control.id,
        value: control.value,
        checked: control.checked,
        files: control.files ? [...control.files].map((file) => `${file.name}:${file.size}:${file.lastModified}`) : []
    })));
}

function closeFormIfConfirmed(modal, form, baseline) {
    if (!modal.classList.contains("hidden") && formSnapshot(form) !== baseline && !window.confirm("Des modifications ne sont pas enregistrées. Fermer sans les enregistrer ?")) return false;
    modal.classList.add("hidden");
    return true;
}

function openTimelineForm(item) {
    if (!requireAdmin()) return;
    $("timeline-item-id").value = item.id;
    $("timeline-date").value = timelineDate(item);
    $("timeline-title").value = timelineTitle(item);
    $("timeline-content").value = timelineContent(item);
    $("timeline-color").value = item.timelineColor || "";
    timelineFormBaseline = formSnapshot(timelineForm);
    timelineFormModal.classList.remove("hidden");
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

function openForm(item = null) {
    if (!requireAdmin()) return;
    docForm.reset();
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
    $("doc-retention").value = item?.retentionMonths || "";
    $("deadline-color").value = item?.color || "#f97316"; $("deadline-description").value = item?.description || "";
    $("deadline-recurrence").value = item?.recurrence?.every || ""; $("deadline-until").value = item?.recurrence?.until || "";
    $("modal-title").textContent = item ? `Modifier ${item.type === "deadline" ? "l'échéance" : "le document"}` : "Ajouter un élément";
    toggleTypeFields(); updateExpirationPreview(); formModal.classList.remove("hidden"); $("doc-title").focus();
    docFormBaseline = formSnapshot(docForm);
}

function canonicalTheme(value) {
    const entered = displayTheme(value);
    if (!entered) return "";
    const existing = organizationOptions(documentItems().map((item) => item.theme), displayTheme)
        .find(([key]) => key === normalizeOrganizationValue(entered));
    return existing ? existing[1] : entered;
}

async function uploadSelectedFile(id) {
    const file = $("doc-file").files[0];
    if (!file) return { fileUrl: $("existing-file-url").value, filePath: $("existing-file-path").value, fileName: $("existing-file-name").value, fileType: $("existing-file-type").value };
    if (!supabase) throw new Error("La configuration Supabase est absente.");
    const check = checkUpload(file, new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (!check.ok) throw new Error(check.reason);
    if (storageUsedBytes === null) await refreshStorageUsage();
    if (Number.isFinite(storageUsedBytes) && file.size > STORAGE_LIMIT_BYTES - storageUsedBytes) throw new Error("Espace de stockage insuffisant : ce fichier dépasse l’espace restant.");
    const filePath = createStorageFilePath(id, file.name);
    const { error } = await supabase.storage.from("documents").upload(filePath, file, {
        contentType: file.type || "application/octet-stream",
        upsert: false
    });
    if (error) throw error;
    // Bucket privé : on n'enregistre plus d'URL publique ; l'aperçu utilise une URL signée calculée depuis filePath.
    return { fileUrl: "", filePath, fileName: file.name, fileType: file.type, fileSize: file.size };
}

async function removeSupabaseFile(filePath, throwOnError = false) {
    if (!supabase || !filePath || filePath.startsWith("padlet-files/")) return false;
    const { error } = await supabase.storage.from("documents").remove([filePath]);
    if (error) { console.warn("Le fichier Supabase n'a pas pu être supprimé.", error); if (throwOnError) throw error; return false; }
    return true;
}

docForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireAdmin()) return;
    const type = document.querySelector('input[name="item-type"]:checked').value;
    const id = $("doc-id").value || doc(itemsCollection).id;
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
            const duplicates = findDuplicates(items, { sha256: fileHash, fileName: selectedFile.name, fileSize: selectedFile.size }, id);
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
            ? { id, type, title: $("doc-title").value.trim(), date: $("doc-date").value, theme: canonicalTheme($("doc-theme").value), tags: $("doc-tags").value.trim(), collections: $("doc-collections").value.trim(), summary: $("doc-summary").value.trim(), content: $("doc-content").value.trim(), publishedAt: itemOrExistingPublishedAt(id), retentionMonths, expiresAt, color: deleteField(), description: deleteField(), ...file }
            : { id, type, title: $("doc-title").value.trim(), date: $("doc-date").value, color: $("deadline-color").value, description: $("deadline-description").value.trim(), ...recurrenceFields(id), theme: deleteField(), tags: deleteField(), collections: deleteField(), summary: deleteField(), content: deleteField(), publishedAt: deleteField(), retentionMonths: deleteField(), expiresAt: deleteField(), fileUrl: deleteField(), filePath: deleteField(), fileName: deleteField(), fileType: deleteField(), fileSize: deleteField() };
        if (type === "document" && item.expiresAt && item.expiresAt < new Date().toISOString().slice(0, 10) && !window.confirm("L’échéance de ce document est déjà passée : il sera supprimé à la prochaine purge automatique. Enregistrer quand même ?")) throw new Error("Enregistrement annulé : modifiez la date du document ou la durée de conservation.");
        const wasNew = !items.some((entry) => entry.id === id), previousPath = items.find((entry) => entry.id === id)?.filePath;
        item.shared = $("doc-shared").checked;
        item.pinned = $("doc-pinned").checked ? true : deleteField();
        await mergeItem(id, item);
        await logActivity({ action: wasNew ? "document.create" : "document.update", resourceType: type, resourceId: id, label: item.title });
        if (item.filePath && item.filePath !== previousPath) {
            if (isPdfItem(item)) indexPdfText(item).catch((error) => console.warn("Indexation PDF impossible.", error));
            else if (previousPath) mergeItem(id, { pdfText: deleteField(), pdfTextStatus: deleteField() }).catch(() => {});
        }
        if (type === "deadline" || (file.filePath && file.filePath !== oldFilePath)) await removeSupabaseFile(oldFilePath);
        formModal.classList.add("hidden"); setStatus("Élément enregistré en ligne."); await refreshStorageUsage();
    } catch (error) {
        console.error(error);
        await removeSupabaseFile(uploadedFilePath);
        setStatus(error instanceof Error && error.message ? error.message : "Impossible d'enregistrer. Vérifiez votre configuration Firebase, Supabase et leurs règles.", true);
        await refreshStorageUsage();
    }
    finally { submit.disabled = false; submit.textContent = "Enregistrer"; }
});

timelineForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!requireAdmin()) return;
    const id = $("timeline-item-id").value;
    const item = items.find((entry) => entry.id === id);
    if (!item) { setStatus("Cet événement n’existe plus.", true); timelineFormModal.classList.add("hidden"); return; }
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
        timelineFormModal.classList.add("hidden");
        setStatus("Personnalisation de la frise enregistrée.");
    } catch (error) {
        console.error(error);
        setStatus("Impossible d’enregistrer la personnalisation de la frise.", true);
    } finally { submit.disabled = false; submit.textContent = "Enregistrer"; }
});

async function removeItem(item) {
    if (!requireAdmin()) return;
    if (!window.confirm(`Placer « ${item.title} » dans la corbeille ? Il restera restaurable pendant 30 jours.`)) return;
    try {
        await deleteItemRecord(item);
        items = items.filter((entry) => entry.id !== item.id);
        selectedDocumentIds.delete(item.id);
        render();
        setStatus("Élément placé dans la corbeille."); await refreshStorageUsage();
    } catch (error) { console.error(error); setStatus("La suppression a échoué.", true); }
}

async function deleteItemRecord(item, { sessionChecked = false } = {}) {
    if (!requireAdmin()) throw new Error("Cette action est réservée aux administrateurs.");
    if (!sessionChecked) await refreshAdminFirestoreSession();
    // Suppression douce : la fiche et son fichier sont conservés 30 jours (voir la corbeille dans les Paramètres).
    await mergeItem(item.id, { deletedAt: new Date().toISOString(), deletedBy: currentUser?.id || null, ...trashChanges(item).set });
    await logActivity({ action: "document.trash", resourceType: item.type === "deadline" ? "deadline" : "document", resourceId: item.id, label: item.title });
}

async function removeSelectedDocuments() {
    if (!requireAdmin()) return;
    const selected = [...new Map(documentItems().filter((item) => selectedDocumentIds.has(item.id)).map((item) => [item.id, item])).values()];
    if (!selected.length) {
        selectedDocumentIds.clear();
        render();
        setStatus("Aucun document sélectionné n’est disponible.", true);
        return;
    }
    const count = selected.length;
    const visibleIds = new Set(filteredItems().filter((item) => item.type === "document").map((item) => item.id));
    const outsideFilters = selected.filter((item) => !visibleIds.has(item.id)).length;
    const hiddenNote = outsideFilters ? ` ${outsideFilters} document${outsideFilters === 1 ? "" : "s"} ne sont pas visibles avec les critères actuels.` : "";
    if (!window.confirm(`Placer dans la corbeille ${count} document${count === 1 ? "" : "s"} sélectionné${count === 1 ? "" : "s"} ?${hiddenNote} Ils resteront restaurables pendant 30 jours.`)) return;

    deleteSelectedButton.disabled = true;
    deleteSelectedButton.textContent = "Suppression…";
    const deletedIds = new Set();
    const failures = [];
    try {
        await refreshAdminFirestoreSession();
        for (const item of selected) {
            try {
                await deleteItemRecord(item, { sessionChecked: true });
                deletedIds.add(item.id);
            } catch (error) {
                console.error(`Suppression impossible pour « ${item.title || item.id} ».`, error);
                failures.push({ item, partial: error instanceof PartialDocumentDeletionError });
            }
        }
        if (deletedIds.size) {
            items = items.filter((item) => !deletedIds.has(item.id));
            deletedIds.forEach((id) => selectedDocumentIds.delete(id));
        }
        render();
        await refreshStorageUsage();
        if (failures.length) {
            const failedTitles = failures.map(({ item, partial }) => `${item.title || "Sans titre"}${partial ? " (fichier déjà supprimé ; relancer la suppression pour retirer la fiche)" : ""}`).join(", ");
            const deletedMessage = deletedIds.size ? `${deletedIds.size} document${deletedIds.size === 1 ? "" : "s"} supprimé${deletedIds.size === 1 ? "" : "s"}. ` : "Aucun document n’a pu être supprimé. ";
            setStatus(`${deletedMessage}${failures.length} échec${failures.length === 1 ? "" : "s"} : ${failedTitles}. Les fiches en échec restent sélectionnées ; un fichier associé a pu être supprimé avant l’échec Firestore.`, true);
        } else {
            setStatus(`${deletedIds.size} document${deletedIds.size === 1 ? "" : "s"} supprimé${deletedIds.size === 1 ? "" : "s"}.`);
        }
    } catch (error) {
        console.error("Suppression groupée impossible.");
        setStatus(error instanceof Error && error.message ? error.message : "Suppression groupée impossible.", true);
    } finally {
        deleteSelectedButton.disabled = false;
        deleteSelectedButton.textContent = "Supprimer la sélection";
    }
}

function openReadModal(item) {
    readModalReturnFocus = document.activeElement;
    readModalReturnView = !viewTimeline.classList.contains("hidden") ? "timeline" : !viewDashboard.classList.contains("hidden") ? "dashboard" : "themes";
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
        const isImage = (item.fileType || "").startsWith("image/"), target = document.createElement(isImage ? "img" : "a");
        const showError = () => { const note = document.createElement("p"); note.className = "file-error"; note.textContent = "Fichier inaccessible pour le moment."; preview.replaceChildren(note); };
        if (isImage) { target.alt = `Aperçu : ${item.title}`; target.addEventListener("error", showError); }
        else { target.className = "file-link"; target.target = "_blank"; target.rel = "noopener"; target.textContent = item.fileType === "application/pdf" ? "Prévisualiser le PDF" : `Télécharger ${item.fileName || "le fichier"}`; }
        resolveFileUrl(item).then((url) => {
            if (preview.dataset.itemId !== item.id) return;   // une autre fiche a été ouverte entre-temps
            if (!url) return showError();
            if (isImage) target.src = url; else target.href = url;
            preview.replaceChildren(target);
            if (item.fileType === "application/pdf") {
                const embed = document.createElement("button"); embed.type = "button"; embed.className = "file-link"; embed.textContent = "Aperçu intégré";
                embed.addEventListener("click", () => { const frame = document.createElement("iframe"); frame.className = "pdf-frame"; frame.title = `Aperçu du PDF ${item.title}`; frame.src = url; embed.replaceWith(frame); });
                preview.append(embed);
            }
        });
    }
    readModal.classList.remove("hidden");
    $("close-read").focus();
}

function closeReadModal() {
    if (readModal.classList.contains("hidden")) return;
    readModal.classList.add("hidden");
    renderRecentlyViewed();
    const recentButton = readModalItem?.id
        ? [...recentlyViewedList.querySelectorAll(".recent-document-button")].find((button) => button.dataset.documentId === readModalItem.id)
        : null;
    const fallbackTarget = readModalReturnView === "timeline" ? btnTimeline : readModalReturnView === "dashboard" ? btnDashboard : recentButton || selectModeButton;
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

function setDisplayMode(mode) {
    displayMode = mode === "list" ? "list" : "grid";
    try { localStorage.setItem(DISPLAY_MODE_KEY, displayMode); } catch { /* La préférence reste utilisable pour cette session. */ }
    renderThemes();
}

async function signOutCurrentUser(message = "Connectez-vous pour accéder au tableau.") {
    unsubscribeItems?.(); unsubscribeItems = null; items = []; trashItems = []; render();
    firebaseSessionUserId = null; firebaseSessionRole = null;
    await firebaseSignOut(firebaseAuth); await supabase.auth.signOut();
    setAuthenticatedUi(null); setStatus(message);
}

function setView(view) {
    const selected = view === "timeline"
        ? "timeline"
        : view === "dashboard"
            ? "dashboard"
            : view === "settings"
                ? "settings"
            : "themes";

    btnTheme.classList.toggle("active", selected === "themes");
    btnTimeline.classList.toggle("active", selected === "timeline");
    btnDashboard.classList.toggle("active", selected === "dashboard");
    btnSettings.classList.toggle("active", selected === "settings");
    btnTheme.setAttribute("aria-current", selected === "themes" ? "page" : "false");
    btnTimeline.setAttribute("aria-current", selected === "timeline" ? "page" : "false");
    btnDashboard.setAttribute("aria-current", selected === "dashboard" ? "page" : "false");
    btnSettings.setAttribute("aria-current", selected === "settings" ? "page" : "false");

    viewThemes.classList.toggle("hidden", selected !== "themes");
    viewTimeline.classList.toggle("hidden", selected !== "timeline");
    viewDashboard.classList.toggle("hidden", selected !== "dashboard");
    viewSettings.classList.toggle("hidden", selected !== "settings");
    recentlyViewedSection.classList.toggle("hidden", selected !== "themes" || recentlyViewedList.childElementCount === 0);

    document.querySelector(".display-mode").classList.toggle("hidden", selected !== "themes");
    if (selected === "timeline") savePersonalPreferences();
    if (selected === "timeline" || staleViews.has(selected)) renderWhenVisible(selected);
}

btnTheme.addEventListener("click", () => setView("themes")); btnTimeline.addEventListener("click", () => setView("timeline")); btnDashboard.addEventListener("click", () => setView("dashboard")); btnSettings.addEventListener("click", () => setView("settings")); $("btn-add").addEventListener("click", () => openForm());

applyAppearance();

document.querySelectorAll('input[name="item-type"]').forEach((input) => input.addEventListener("change", toggleTypeFields));
searchInput.addEventListener("input", render);
clearSearchButton.addEventListener("click", () => { searchInput.value = ""; searchInput.focus(); render(); });
[themeFilter, tagFilter, collectionFilter, favoriteFilter, sortControl].forEach((control) => control.addEventListener("change", render));
gridViewButton.addEventListener("click", () => setDisplayMode("grid"));
listViewButton.addEventListener("click", () => setDisplayMode("list"));
selectModeButton.addEventListener("click", () => setSelectionMode(!selectionMode));
$("clear-selection").addEventListener("click", () => {
    selectedDocumentIds.clear();
    updateSelectionToolbar();
    renderThemes();
});
deleteSelectedButton.addEventListener("click", removeSelectedDocuments);
$("reset-filters").addEventListener("click", resetFilters);
$("read-copy-link").addEventListener("click", copyReadLink);
$("read-favorite").addEventListener("click", () => {
    if (!readModalItem || readModalItem.type !== "document") return;
    toggleFavorite(readModalItem);
    updateReadFavoriteButton();
});
$("doc-date").addEventListener("change", updateExpirationPreview); $("doc-retention").addEventListener("change", updateExpirationPreview);
$("close-form").addEventListener("click", () => closeFormIfConfirmed(formModal, docForm, docFormBaseline)); $("close-read").addEventListener("click", closeReadModal);
$("close-timeline-form").addEventListener("click", () => closeFormIfConfirmed(timelineFormModal, timelineForm, timelineFormBaseline)); $("cancel-timeline-form").addEventListener("click", () => closeFormIfConfirmed(timelineFormModal, timelineForm, timelineFormBaseline));
window.addEventListener("click", (event) => {
    if (event.target === formModal) closeFormIfConfirmed(formModal, docForm, docFormBaseline);
    if (event.target === readModal) closeReadModal();
    if (event.target === timelineFormModal) closeFormIfConfirmed(timelineFormModal, timelineForm, timelineFormBaseline);
    if (event.target === $("admin-users-modal")) $("admin-users-modal").classList.add("hidden");
});
window.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        const target = event.target;
        const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
        const modalOpen = [...document.querySelectorAll(".modal")].some((modal) => !modal.classList.contains("hidden"));
        if (!editing && !modalOpen) {
            event.preventDefault();
            searchInput.focus();
            searchInput.select();
        }
        return;
    }
    if (event.key === "Escape") {
        closeFormIfConfirmed(formModal, docForm, docFormBaseline); closeReadModal(); closeFormIfConfirmed(timelineFormModal, timelineForm, timelineFormBaseline); $("admin-users-modal").classList.add("hidden"); if (!$("password-modal").classList.contains("hidden")) closePasswordModal();
        return;
    }
    if (event.key !== "Tab" || readModal.classList.contains("hidden")) return;
    const focusable = [...readModal.querySelectorAll('button:not([disabled]):not(.hidden), a[href], input:not([disabled]):not(.hidden), [tabindex]:not([tabindex="-1"])')]
        .filter((element) => element.getClientRects().length > 0);
    if (!focusable.length) { event.preventDefault(); return; }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !readModal.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !readModal.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
    }
});

function itemOrExistingPublishedAt(id) { return items.find((item) => item.id === id)?.publishedAt || new Date().toISOString(); }

if (supabase) {
    supabase.auth.onAuthStateChange((event, session) => {
        window.setTimeout(async () => {
            if (event === "SIGNED_OUT" && !session && currentUser) {
                unsubscribeItems?.(); unsubscribeItems = null;
                items = []; trashItems = []; resolveFileUrl.clear(); firebaseSessionUserId = null; firebaseSessionRole = null;
                await firebaseSignOut(firebaseAuth);
                setAuthenticatedUi(null);
                setStatus("Votre session a été fermée. Connectez-vous pour accéder au tableau.");
                return;
            }
            if (!["SIGNED_IN", "TOKEN_REFRESHED", "USER_UPDATED"].includes(event) || !session || session.user.id === currentUser?.id) return;
            try {
                setAuthenticatedUi(session.user, await authGateway.loadProfile(session.user));
                await startFirestoreSession(session);
            } catch (error) {
                console.error("Changement de session impossible.");
                await signOutCurrentUser("La session a changé mais n’a pas pu être restaurée. Reconnectez-vous.");
            }
        }, 0);
    });
}

initialiseAuthentication();

const accountToggle = $("btn-account"), accountPanel = $("account-panel");
function setAccountMenu(open) { accountPanel.classList.toggle("hidden", !open); accountToggle.setAttribute("aria-expanded", String(open)); }
accountToggle.addEventListener("click", () => setAccountMenu(accountPanel.classList.contains("hidden")));
accountPanel.addEventListener("click", () => setAccountMenu(false));
document.addEventListener("click", (event) => {
    if (!event.target.closest(".account-menu")) setAccountMenu(false);
    if (!event.target.closest(".filters-menu")) $("filters-menu").removeAttribute("open");
});
document.addEventListener("keydown", (event) => { if (event.key === "Escape") { setAccountMenu(false); $("filters-menu").removeAttribute("open"); } });

$("timeline-zoom").addEventListener("change", () => updateTimelineView({ zoom: Number($("timeline-zoom").value) }));
$("timeline-grouping").addEventListener("change", () => updateTimelineView({ grouping: $("timeline-grouping").value }));
function leaveTimelineForm(next) {
    const item = items.find((entry) => entry.id === $("timeline-item-id").value);
    if (item && closeFormIfConfirmed(timelineFormModal, timelineForm, timelineFormBaseline)) next(item);
}
$("timeline-open-item").addEventListener("click", () => leaveTimelineForm((item) => openReadModal(item)));
$("timeline-edit-item").addEventListener("click", () => leaveTimelineForm((item) => openForm(item)));

document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const modal = [...document.querySelectorAll(".modal:not(.hidden)")].pop();
    if (!modal) return;
    const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((element) => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!modal.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});

// URL signées à durée limitée (1 h, renouvelées) : indispensable une fois le bucket passé en privé (docs/SECURITE.md).
const resolveFileUrl = createUrlResolver({ sign: async (path, ttl) => {
    const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, ttl);
    if (error) throw error;
    return data?.signedUrl;
} });

// --- Recherche dans le contenu des PDF (modules/pdftext.mjs) : extraction dans le navigateur, aucun service externe ---
const isPdfItem = (item) => item.type === "document" && item.filePath && !String(item.filePath).startsWith("padlet-files/") && (item.fileType === "application/pdf" || /\.pdf$/i.test(item.fileName || ""));
const foldedPdfCache = new WeakMap();
function foldedPdfText(item) {
    if (!item.pdfText) return "";
    if (!foldedPdfCache.has(item)) foldedPdfCache.set(item, ` ${normalizeSearchText(item.pdfText)}`);
    return foldedPdfCache.get(item);
}
function pdfSnippetFor(item) {
    const terms = normalizeSearchText(searchInput.value).trim().split(/\s+/).filter(Boolean);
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
// Toutes les écritures « merge » sur padletItems passent ici : les anciennes fiches avec « retentionMonths: null » (refusé par
// les règles Firestore, qui valident le document résultant) sont nettoyées au passage au lieu de bloquer l'écriture.
function mergeItem(id, data) {
    const stored = items.find((entry) => entry.id === id) || trashItems.find((entry) => entry.id === id) || {};
    const patch = { ...data };
    for (const key of nullFieldsToDelete(stored, data)) patch[key] = deleteField();
    return setDoc(doc(db, "padletItems", id), patch, { merge: true });
}
// Champs de répétition d'une échéance d'après le formulaire (erreur claire si la date de fin est incohérente).
function recurrenceFields(id) {
    const result = recurrenceFor({ every: $("deadline-recurrence").value, until: $("deadline-until").value }, $("doc-date").value);
    if (!result) return { recurrence: deleteField(), seriesId: deleteField(), occurrence: deleteField() };
    if (result.error) throw new Error(result.error);
    const stored = items.find((entry) => entry.id === id);
    return { recurrence: result.recurrence, seriesId: stored?.seriesId || id, occurrence: stored?.occurrence || 0 };
}
function pdfError(error, code, message) { const failure = new Error(message ?? error?.message ?? "erreur inconnue"); failure.code = code; failure.cause = error; return failure; }
async function indexPdfText(item) {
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
function updatePdfIndexSummary() {
    if (pdfIndexRunning) return;
    const summary = pdfIndexSummary(items.filter(isPdfItem));
    $("pdf-index-status").textContent = summary.total ? `${summary.total} PDF · ${summary.ok} indexé(s) · ${summary.empty} sans texte (scanné) · ${summary.todo} à indexer.` : "Aucun PDF.";
}
$("pdf-index-run").addEventListener("click", async () => {
    if (!requireAdmin() || !supabase) return;
    const status = $("pdf-index-status"), button = $("pdf-index-run"), todo = items.filter((item) => isPdfItem(item) && needsPdfIndexing(item));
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

// --- Écrans extraits dans ui/ : ils reçoivent les fonctions communes et l'état partagé (lecture et écriture) par ce contexte.
const uiContext = {
    applyAppearance,
    closeGuide,
    createEmpty,
    createStorageFilePath,
    displayTheme,
    documentItems,
    expirationDate,
    expirationLabel,
    filteredItems,
    formatMegabytes,
    isAdmin,
    isFavorite,
    localDateValue,
    mergeItem,
    normalizeSearchText,
    openReadModal,
    openTimelineForm,
    parseTimelineDate,
    refreshAdminFirestoreSession,
    refreshStorageUsage,
    removeSupabaseFile,
    render,
    renderMarkdownSummary,
    requireAdmin,
    resetFilters,
    savePersonalPreferences,
    setAccountMenu,
    setStatus,
    setView,
    signOutCurrentUser,
    sortDocuments,
    timelineDate,
    timelineTitle,
    updateReminders,
    get DISPLAY_MODE_KEY() { return DISPLAY_MODE_KEY; },
    get PERSONAL_PREFERENCE_DEFAULTS() { return PERSONAL_PREFERENCE_DEFAULTS; },
    get STORAGE_LIMIT_BYTES() { return STORAGE_LIMIT_BYTES; },
    get authGateway() { return authGateway; },
    get backupNotice() { return backupNotice; }, set backupNotice(value) { backupNotice = value; },
    get btnDashboard() { return btnDashboard; },
    get btnTimeline() { return btnTimeline; },
    get collectionFilter() { return collectionFilter; },
    get currentProfile() { return currentProfile; }, set currentProfile(value) { currentProfile = value; },
    get currentUser() { return currentUser; }, set currentUser(value) { currentUser = value; },
    get db() { return db; },
    get displayMode() { return displayMode; }, set displayMode(value) { displayMode = value; },
    get favoriteFilter() { return favoriteFilter; },
    get isPdfItem() { return isPdfItem; },
    get items() { return items; }, set items(value) { items = value; },
    get localPreferencesAvailable() { return localPreferencesAvailable; }, set localPreferencesAvailable(value) { localPreferencesAvailable = value; },
    get personalPreferences() { return personalPreferences; }, set personalPreferences(value) { personalPreferences = value; },
    get searchInput() { return searchInput; },
    get storageUsedBytes() { return storageUsedBytes; }, set storageUsedBytes(value) { storageUsedBytes = value; },
    get supabase() { return supabase; },
    get tagFilter() { return tagFilter; },
    get themeFilter() { return themeFilter; },
    get timelineAnchor() { return timelineAnchor; }, set timelineAnchor(value) { timelineAnchor = value; },
    get trashItems() { return trashItems; }, set trashItems(value) { trashItems = value; },
};
initTimeline(uiContext);
initDashboard(uiContext);
initSettings(uiContext);
