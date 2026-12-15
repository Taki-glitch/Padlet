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
import { getFirestore, collection, doc, setDoc, deleteField, onSnapshot, query, where } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getAuth, getIdTokenResult, signInWithCustomToken, signOut as firebaseSignOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./supabase-config.js";
import { readPersonalPreferences, writePersonalPreferences } from "./modules/preferences.mjs";
import { createAuthGateway, hasAdminRole, normalizeUsername } from "./modules/auth.mjs";
import { PartialDocumentDeletionError } from "./modules/data.mjs";
import { splitTrash } from "./modules/trash.mjs";
import { createUrlResolver } from "./modules/files.mjs";
import { APP_VERSION } from "./modules/version.mjs";
import { buildCalendarEvents, buildIcs } from "./modules/ics.mjs";
import { nullFieldsToDelete } from "./modules/rules-check.mjs";
import { reminderSummary, reminderMessage } from "./modules/reminders.mjs";
import { toCsv, ITEM_COLUMNS } from "./modules/csv.mjs";
import { needsMfaChallenge, verifiedTotpFactor } from "./modules/mfa.mjs";
import { guideSteps, guideSeenKey } from "./modules/guide.mjs";
import { trashChanges, SHARING_ENFORCED } from "./modules/sharing.mjs";
import { $ } from "./ui/dom.mjs";
import { initModalFocusReturn } from "./ui/modal.mjs";
import { initTimeline, timelineDate, timelineTitle, parseTimelineDate, updateTimelineView, renderTimeline } from "./ui/timeline.mjs";
import { initDashboard, refreshHealth, renderDashboard } from "./ui/dashboard.mjs";
import { initSettings, updateSharingSummary, askMfaCode, closePasswordModal, expirationDate, expirationLabel, renderAdminExpirationReview, renderTrash, logActivity, downloadFile } from "./ui/settings.mjs";
import { initLibrary, renderSavedSearches, renderThemes, createEmpty, sortDocuments, createTagButtons } from "./ui/library.mjs";
import { initRead, openFromHash, openReadModal, closeReadModal } from "./ui/read.mjs";
import { initForms, closeFormIfConfirmed, openTimelineForm, openForm, canonicalTheme, removeSupabaseFile } from "./ui/forms.mjs";
import { initPdf, foldedPdfText, pdfSnippetFor, indexPdfText, updatePdfIndexSummary } from "./ui/pdf.mjs";
import { initFrench, updateFrenchStats } from "./ui/french.mjs";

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

let docFormBaseline = "";
let timelineFormBaseline = "";
let selectionMode = false;
const selectedDocumentIds = new Set();
const STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024; // quota Supabase (offre Free : 1 Go). Adaptez-le si vous changez d'offre.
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
    // Rôle exposé au CSS : les éléments « .admin-only » (stockage, suivi de saisie…) sont masqués aux utilisateurs.
    document.body.dataset.role = isAdmin() ? "admin" : "user";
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
    $("btn-help").classList.toggle("hidden", !user);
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
            // Message technique utile aux administrateurs ; les utilisateurs n'ont rien à lire quand tout va bien.
            setStatus(isAdmin() ? `${items.length} élément${items.length > 1 ? "s" : ""} synchronisé${items.length > 1 ? "s" : ""}.` : "");
            openFromHash();
            updatePdfIndexSummary();
            updateFrenchStats();
            renderSavedSearches();
            updateSharingSummary();
            maybeShowGuide();
            updateReminders();
            if (isAdmin() && !healthChecked) { healthChecked = true; refreshHealth(); }
        },
        (error) => { console.error("Écoute Firestore interrompue :", error?.code, error); recoverFirestoreListener(error); });
    await refreshStorageUsage();
}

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
$("btn-help").addEventListener("click", openGuide);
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
    const collections = organizationOptions(documents.flatMap((item) => formatTags(item.collections)));
    updateSelectOptions(collectionFilter, collections);
    // Un filtre sans aucun choix possible n'est qu'un menu vide de plus : on le masque.
    tagFilter.closest(".filter-control").classList.toggle("hidden", !tags.length && !tagFilter.value);
    collectionFilter.closest(".filter-control").classList.toggle("hidden", !collections.length && !collectionFilter.value);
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
            item.title, item.summary, item.description, item.tags, item.collections, item.theme, item.content, item.frSummary, item.frKeywords,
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
    // Le tri par défaut n'est pas un critère : on ne l'affiche que s'il a été changé.
    if (sortControl.value !== "date-desc") criteria.push({ label: `Tri : ${selectedSort?.textContent || sortControl.value}`, clear: () => { sortControl.value = "date-desc"; } });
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
    // Recherche et filtres ne servent qu'aux documents et à la frise : masqués sur le tableau de bord et les paramètres.
    $("main-content").dataset.view = selected;
    if (selected === "timeline") savePersonalPreferences();
    if (selected === "timeline" || staleViews.has(selected)) renderWhenVisible(selected);
}

btnTheme.addEventListener("click", () => setView("themes")); btnTimeline.addEventListener("click", () => setView("timeline")); btnDashboard.addEventListener("click", () => setView("dashboard")); btnSettings.addEventListener("click", () => setView("settings")); $("btn-add").addEventListener("click", () => openForm());

applyAppearance();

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
    // Tabulation dans une fenêtre ouverte : gérée plus bas pour toutes les fenêtres (.modal), y compris la lecture.
});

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
// Admin : signature directe (politique Storage réservée aux admins). Utilisateur : fonction « document-url », qui ne signe
// que les fichiers d'une fiche partagée. Tant que la fonction n'est pas déployée (404 ou réseau), repli sur la signature directe.
async function signDirect(path, ttl) {
    const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, ttl);
    if (error) throw error;
    return data?.signedUrl;
}
async function signThroughFunction(path, ttl) {
    const { data: { session } = {} } = await supabase.auth.getSession();
    const { data, error } = await supabase.functions.invoke("document-url", { body: { path, ttl }, headers: session ? { Authorization: `Bearer ${session.access_token}` } : {} });
    if (!error) return data?.signedUrl;
    const status = error.context?.status;
    if (status === 404 || error.name === "FunctionsFetchError" || error.name === "FunctionsRelayError") return signDirect(path, ttl);
    throw error;
}
const resolveFileUrl = createUrlResolver({ sign: (path, ttl) => (isAdmin() ? signDirect(path, ttl) : signThroughFunction(path, ttl)), onError: (error, path) => console.warn(`URL signée impossible pour « ${path} » :`, error?.message || error) });

// --- Recherche dans le contenu des PDF (modules/pdftext.mjs) : extraction dans le navigateur, aucun service externe ---
const isPdfItem = (item) => item.type === "document" && item.filePath && !String(item.filePath).startsWith("padlet-files/") && (item.fileType === "application/pdf" || /\.pdf$/i.test(item.fileName || ""));

// Toutes les écritures « merge » sur padletItems passent ici : les anciennes fiches avec « retentionMonths: null » (refusé par
// les règles Firestore, qui valident le document résultant) sont nettoyées au passage au lieu de bloquer l'écriture.
function mergeItem(id, data) {
    const stored = items.find((entry) => entry.id === id) || trashItems.find((entry) => entry.id === id) || {};
    const patch = { ...data };
    for (const key of nullFieldsToDelete(stored, data)) patch[key] = deleteField();
    return setDoc(doc(db, "padletItems", id), patch, { merge: true });
}

// --- Écrans extraits dans ui/ : ils reçoivent les fonctions communes et l'état partagé (lecture et écriture) par ce contexte.
const uiContext = {
    applyAppearance,
    canonicalTheme,
    closeGuide,
    closeReadModal,
    createEmpty,
    createStorageFilePath,
    createTagButtons,
    displayTheme,
    documentItems,
    expirationDate,
    expirationLabel,
    filteredItems,
    formatMegabytes,
    formatTags,
    highlightSearchTerms,
    indexPdfText,
    isAdmin,
    isFavorite,
    localDateValue,
    mergeItem,
    normalizeOrganizationValue,
    normalizeSearchText,
    openForm,
    openReadModal,
    openTimelineForm,
    organizationOptions,
    parseTimelineDate,
    pdfSnippetFor,
    refreshAdminFirestoreSession,
    refreshStorageUsage,
    rememberRecentlyViewed,
    removeItem,
    removeSupabaseFile,
    render,
    renderMarkdownSummary,
    renderRecentlyViewed,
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
    toggleDocumentSelection,
    toggleFavorite,
    updateReminders,
    get authGateway() { return authGateway; },
    get backupNotice() { return backupNotice; }, set backupNotice(value) { backupNotice = value; },
    get btnDashboard() { return btnDashboard; },
    get btnTimeline() { return btnTimeline; },
    get collectionFilter() { return collectionFilter; },
    get currentProfile() { return currentProfile; }, set currentProfile(value) { currentProfile = value; },
    get currentUser() { return currentUser; }, set currentUser(value) { currentUser = value; },
    get db() { return db; },
    get DISPLAY_MODE_KEY() { return DISPLAY_MODE_KEY; },
    get displayMode() { return displayMode; }, set displayMode(value) { displayMode = value; },
    get docForm() { return docForm; },
    get docFormBaseline() { return docFormBaseline; }, set docFormBaseline(value) { docFormBaseline = value; },
    get favoriteFilter() { return favoriteFilter; },
    get formModal() { return formModal; },
    get gridViewButton() { return gridViewButton; },
    get isPdfItem() { return isPdfItem; },
    get items() { return items; }, set items(value) { items = value; },
    get itemsCollection() { return itemsCollection; },
    get listViewButton() { return listViewButton; },
    get localPreferencesAvailable() { return localPreferencesAvailable; }, set localPreferencesAvailable(value) { localPreferencesAvailable = value; },
    get noteLoadedFor() { return noteLoadedFor; }, set noteLoadedFor(value) { noteLoadedFor = value; },
    get PERSONAL_PREFERENCE_DEFAULTS() { return PERSONAL_PREFERENCE_DEFAULTS; },
    get personalPreferences() { return personalPreferences; }, set personalPreferences(value) { personalPreferences = value; },
    get readModal() { return readModal; },
    get recentlyViewedList() { return recentlyViewedList; },
    get resolveFileUrl() { return resolveFileUrl; },
    get searchInput() { return searchInput; },
    get selectedDocumentIds() { return selectedDocumentIds; },
    get selectionMode() { return selectionMode; }, set selectionMode(value) { selectionMode = value; },
    get selectModeButton() { return selectModeButton; },
    get sortControl() { return sortControl; },
    get STORAGE_LIMIT_BYTES() { return STORAGE_LIMIT_BYTES; },
    get storageUsedBytes() { return storageUsedBytes; }, set storageUsedBytes(value) { storageUsedBytes = value; },
    get supabase() { return supabase; },
    get tagFilter() { return tagFilter; },
    get themeFilter() { return themeFilter; },
    get timelineAnchor() { return timelineAnchor; }, set timelineAnchor(value) { timelineAnchor = value; },
    get timelineForm() { return timelineForm; },
    get timelineFormBaseline() { return timelineFormBaseline; }, set timelineFormBaseline(value) { timelineFormBaseline = value; },
    get timelineFormModal() { return timelineFormModal; },
    get trashItems() { return trashItems; }, set trashItems(value) { trashItems = value; },
    get viewDashboard() { return viewDashboard; },
    get viewThemes() { return viewThemes; },
    get viewTimeline() { return viewTimeline; },
};
initTimeline(uiContext);
initDashboard(uiContext);
initSettings(uiContext);
initLibrary(uiContext);
initRead(uiContext);
initForms(uiContext);
initPdf(uiContext);
initFrench(uiContext);
initModalFocusReturn();

// Application installable et ouverture sans réseau (sw.js). Uniquement sur le site publié (https), pas en local,
// pour ne jamais servir une ancienne copie pendant le développement.
if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch((error) => console.warn("Service worker non enregistré :", error?.message || error)); });
}
