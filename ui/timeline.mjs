// Écran « Frise » : rendu, navigation (début, fin, aujourd'hui, période), glisser pour défiler.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initTimeline dans script.js).
import { $ } from "./dom.mjs";
import { dateLabel } from "../supabase/functions/_shared/expiration.mjs";
import { timelineGroup } from "../modules/timeline.mjs";
import { indexForDate, centerScroll, currentIndex, stepTarget, closestToCenter } from "../modules/timeline-nav.mjs";

let ctx;
let createEmpty, displayTheme, filteredItems, isAdmin, localDateValue, openReadModal, openTimelineForm, render, renderMarkdownSummary, resetFilters, setStatus;
let timelineNav = null;
let isDragging = false;
let dragStartX = 0;
let startScrollLeft = 0;
let timelineDragTarget = null;
let suppressTimelineClick = false;
let timelineContainer;
let timelineScroll;

// --- Navigation dans la frise (graphique ou liste) : début, fin, aujourd'hui, période précédente/suivante, aller à une date.
function createTimelineList(dated, grouping) {
    const wrapper = document.createElement("div"); wrapper.className = "timeline-list-view";
    let list = null, lastKey = null;
    const today = localDateValue(new Date()), next = dated.findIndex((item) => timelineDate(item) >= today);
    dated.forEach((item, index) => {
        const group = timelineGroup(timelineDate(item), grouping);
        if (!list || (group && group.key !== lastKey)) {
            if (group) { const heading = document.createElement("h3"); heading.className = "timeline-list-heading"; heading.textContent = group.label; wrapper.append(heading); }
            list = document.createElement("ol"); list.className = "timeline-list"; list.setAttribute("aria-label", group ? group.label : "Éléments de la frise"); wrapper.append(list);
            lastKey = group?.key ?? null;
        }
        const li = document.createElement("li"); li.dataset.date = timelineDate(item);
        li.style.setProperty("--marker-color", categoryColor(item));
        li.classList.toggle("is-past", next >= 0 ? index < next : true);
        if (index === next) { li.classList.add("is-next"); const flag = document.createElement("span"); flag.className = "timeline-today-flag"; flag.textContent = "Aujourd’hui"; li.append(flag); }
        const time = document.createElement("time"); time.className = "visually-hidden"; time.dateTime = timelineDate(item); time.textContent = dateLabel(timelineDate(item));
        const card = createTimelineEntry(item); card.style.setProperty("--marker-color", categoryColor(item));
        li.append(time, card); list.append(li);
    });
    // Tout est passé : le repère « Aujourd'hui » se place après le dernier élément.
    if (dated.length && next < 0) { const end = document.createElement("p"); end.className = "timeline-today-flag timeline-today-end"; end.textContent = "Aujourd’hui"; wrapper.append(end); }
    return wrapper;
}

function timelineCurrentIndex() {
    if (!timelineNav) return -1;
    if (timelineNav.mode === "track") return currentIndex(timelineScroll.scrollLeft, timelineNav.column, timelineScroll.clientWidth, timelineNav.dates.length);
    // Liste : on repart de ce qui est à l'écran (l'utilisateur a pu faire défiler la page à la main depuis le dernier saut).
    const rects = [...timelineContainer.querySelectorAll(".timeline-list > li")].map((li) => li.getBoundingClientRect());
    const visible = closestToCenter(rects.map((rect) => rect.top), rects.map((rect) => rect.bottom), window.innerHeight / 2);
    return visible >= 0 ? visible : timelineNav.index;
}

function timelineJump(index) {
    if (!timelineNav || index < 0) { setStatus("Aucun élément daté à atteindre.", true); return; }
    timelineNav.index = index;
    if (timelineNav.mode === "track") timelineScroll.scrollTo({ left: centerScroll(index, timelineNav.column, timelineScroll.clientWidth), behavior: "smooth" });
    else { const target = timelineContainer.querySelectorAll(".timeline-list > li")[index]; target?.scrollIntoView({ block: "center", behavior: "smooth" }); target?.querySelector("button")?.focus({ preventScroll: true }); }
}

function timelineStep(direction) {
    if (!timelineNav) { setStatus("Aucun élément daté à atteindre.", true); return; }
    timelineJump(stepTarget({ starts: timelineNav.starts, index: timelineCurrentIndex(), direction, column: timelineNav.column, viewport: timelineScroll.clientWidth, count: timelineNav.dates.length }));
}

export function timelineDate(item) { return item.timelineDate || item.date; }

export function timelineTitle(item) { return item.timelineTitle || item.title; }

export function timelineBaseContent(item) { return item.type === "document" ? (item.summary || "") : (item.description || ""); }

export function timelineContent(item) { return item.timelineContent || timelineBaseContent(item); }

export function parseTimelineDate(item) {
    const value = timelineDate(item);
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(`${value}T12:00:00`);
    return Number.isNaN(date.getTime()) || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ? null : date;
}

function sortTimelineByDate(a, b) { return (parseTimelineDate(a)?.getTime() ?? Infinity) - (parseTimelineDate(b)?.getTime() ?? Infinity); }

function createTimelineEntry(item) {
    const card = document.createElement("article");
    card.className = `timeline-entry${item.type === "deadline" ? " deadline" : " document"}`;
    const markerColor = item.type === "deadline" ? item.timelineColor || item.color || "" : "";
    if (markerColor) card.style.setProperty("--marker-color", markerColor);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "timeline-entry-open";
    open.setAttribute("aria-label", `${isAdmin() ? "Personnaliser" : "Ouvrir"} ${item.type === "deadline" ? "l’événement" : "le document"} ${timelineTitle(item) || "sans titre"}${parseTimelineDate(item) ? `, ${dateLabel(timelineDate(item))}` : ""}`);
    const activate = () => (isAdmin() ? openTimelineForm(item) : openReadModal(item));
    open.addEventListener("click", activate);
    card.addEventListener("click", (event) => { if (!suppressTimelineClick && !event.target.closest("button, a, input, select, textarea")) activate(); });
    const marker = document.createElement("span"); marker.className = "timeline-entry-marker"; marker.setAttribute("aria-hidden", "true");
    const kind = document.createElement("span"); kind.className = "timeline-kind"; kind.textContent = item.type === "deadline" ? "Échéance" : "Document";
    const title = document.createElement("strong"); title.className = "timeline-entry-title"; title.textContent = timelineTitle(item) || "Sans titre";
    const time = document.createElement("time");
    const date = parseTimelineDate(item);
    if (date) { time.dateTime = timelineDate(item); time.textContent = dateLabel(timelineDate(item)); }
    else time.textContent = "Date non renseignée";
    open.append(marker, kind, title, time);
    const contentValue = timelineContent(item);
    if (contentValue) { const content = document.createElement("div"); content.className = "timeline-content"; renderMarkdownSummary(content, contentValue); card.append(content); }
    if (item.type === "document" && item.theme) {
        const metadata = document.createElement("span"); metadata.className = "timeline-document-meta";
        metadata.textContent = displayTheme(item.theme);
        card.append(metadata);
    }
    card.prepend(open);
    return card;
}

function categoryLabel(item) { return item.type === "deadline" ? "Échéances" : displayTheme(item.theme) || "Sans thème"; }

function categoryColor(item) {
    if (item.timelineColor) return item.timelineColor;
    if (item.type === "deadline") return item.color || "#f97316";
    const palette = ["#4f46e5", "#0891b2", "#16a34a", "#d97706", "#db2777", "#7c3aed", "#0d9488", "#dc2626", "#2563eb", "#65a30d"];
    let hash = 0;
    for (const char of categoryLabel(item)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return palette[hash % palette.length];
}

function timelineViewState() {
    const state = (timelineViewState.value ||= { userId: null, zoom: 100, grouping: "none", list: false });
    const userId = ctx.currentUser?.id || null;
    if (state.userId !== userId) {
        state.userId = userId; state.zoom = 100; state.grouping = "none"; state.list = false;
        try {
            const stored = JSON.parse(localStorage.getItem(`padlet-timeline-view:${userId}`) || "{}");
            if ([25, 50, 75, 100, 125].includes(stored.zoom)) state.zoom = stored.zoom;
            if (["none", "month", "year", "theocratic"].includes(stored.grouping)) state.grouping = stored.grouping;
            state.list = stored.list === true;
        } catch { /* préférences illisibles : valeurs par défaut */ }
    }
    $("timeline-zoom").value = String(state.zoom); $("timeline-grouping").value = state.grouping; $("timeline-list").checked = state.list;
    return state;
}

export function updateTimelineView(changes) {
    const state = Object.assign(timelineViewState(), changes);
    try { if (state.userId) localStorage.setItem(`padlet-timeline-view:${state.userId}`, JSON.stringify({ zoom: state.zoom, grouping: state.grouping, list: state.list })); } catch { /* stockage indisponible */ }
    renderTimeline();
}

export function renderTimeline() {
    timelineContainer.replaceChildren();
    timelineNav = null;
    const view = timelineViewState();
    const column = { 25: 96, 50: 150, 75: 200, 100: 250, 125: 310 }[view.zoom] || 250;
    const dated = [], undated = [];
    filteredItems().forEach((item) => (parseTimelineDate(item) ? dated : undated).push(item));
    dated.sort(sortTimelineByDate);
    if (!dated.length && !undated.length) {
        const hasCriteria = Boolean(ctx.searchInput.value.trim() || ctx.themeFilter.value || ctx.tagFilter.value || ctx.collectionFilter.value || ctx.favoriteFilter.value);
        timelineContainer.append(createEmpty(hasCriteria ? "Aucun élément ne correspond à vos critères. Réinitialisez les filtres pour tout afficher." : "Votre frise apparaîtra ici."));
        return;
    }
    timelineNav = null;
    // Téléphone : la frise horizontale n'affiche qu'une carte à la fois ; la liste verticale est plus lisible.
    const compact = window.matchMedia("(max-width: 700px)").matches;
    if (dated.length && (view.list || compact)) {
        timelineContainer.append(createTimelineList(dated, view.grouping));
        timelineNav = { mode: "list", dates: dated.map(timelineDate), starts: [], column, index: Math.max(0, indexForDate(dated.map(timelineDate), localDateValue(new Date()))) };
    } else if (dated.length) {
        const track = document.createElement("div"); track.className = `tl-track tl-zoom-${view.zoom}`; track.style.setProperty("--tl-col", `${column}px`);
        const colors = new Map(), groups = [], today = localDateValue(new Date());
        dated.forEach((item, index) => {
            const color = categoryColor(item), above = index % 2 === 0, label = categoryLabel(item);
            if (!colors.has(label)) colors.set(label, color);
            const card = createTimelineEntry(item); card.style.setProperty("--marker-color", color);
            if (timelineDate(item) < today) card.classList.add("is-past");
            const slot = document.createElement("div"); slot.className = `tl-slot ${above ? "above" : "below"}`;
            slot.style.gridColumn = String(index + 1); slot.style.gridRow = above ? "1" : "3"; slot.append(card);
            const dot = document.createElement("div"); dot.className = "tl-dot";
            dot.style.gridColumn = String(index + 1); dot.style.gridRow = "2"; dot.style.setProperty("--marker-color", color);
            track.append(slot, dot);
            const group = timelineGroup(timelineDate(item), view.grouping);
            if (group) { const last = groups[groups.length - 1]; if (last && last.key === group.key) last.count += 1; else groups.push({ ...group, start: index, count: 1 }); }
        });
        groups.forEach((group, index) => {
            if (index > 0) { const separator = document.createElement("div"); separator.className = "tl-sep"; separator.setAttribute("aria-hidden", "true"); separator.style.gridColumn = String(group.start + 1); separator.style.gridRow = "1 / span 4"; track.append(separator); }
            const heading = document.createElement("h3"); heading.className = "tl-group-label"; heading.textContent = `${group.label} (${group.count})`;
            heading.style.gridColumn = `${group.start + 1} / span ${group.count}`; heading.style.gridRow = "4"; track.append(heading);
        });
        const legend = document.createElement("ul"); legend.className = "tl-legend"; legend.setAttribute("aria-label", "Légende des couleurs");
        colors.forEach((color, label) => {
            const li = document.createElement("li"); li.style.setProperty("--c", color);
            const option = [...ctx.themeFilter.options].find((entry) => entry.value && entry.textContent === label);
            if (option) {
                // Vrai bouton dans l'élément de liste (un <li role="button"> casse la sémantique de liste pour les lecteurs d'écran).
                const button = document.createElement("button"); button.type = "button"; button.className = "tl-legend-filter"; button.textContent = label;
                button.title = `Filtrer sur le thème « ${label} »`; li.classList.add("is-filter");
                button.addEventListener("click", () => { ctx.themeFilter.value = option.value; render(); setStatus(`Filtre appliqué : thème « ${label} ». « Tout afficher » le retire.`); });
                li.append(button);
            } else li.textContent = label;
            legend.append(li);
        });
        let next = dated.findIndex((item) => timelineDate(item) >= today);
        // Repère « Aujourd'hui » : trait vertical entre le dernier élément passé et le premier à venir.
        const marker = document.createElement("div"); marker.className = "tl-today"; marker.setAttribute("aria-hidden", "true");
        marker.style.gridColumn = String(next < 0 ? dated.length : next + 1); marker.style.gridRow = "1 / span 3";
        if (next < 0) marker.classList.add("at-end");
        // Tout est à venir : le repère se place dans une marge ajoutée avant la première carte (sinon il la recouvre).
        if (next === 0) { marker.classList.add("at-start"); track.classList.add("starts-today"); }
        const markerLabel = document.createElement("span"); markerLabel.textContent = "Aujourd’hui"; marker.append(markerLabel);
        track.append(marker);
        timelineContainer.append(track, legend);
        if (next < 0) next = dated.length - 1;
        timelineScroll.scrollLeft = centerScroll(next, column, timelineScroll.clientWidth);
        timelineNav = { mode: "track", dates: dated.map(timelineDate), starts: groups.map((group) => group.start), column, index: next };
    }
    renderUndatedItems(undated);
}

function renderUndatedItems(items) {
    if (!items.length) return;
    const section = document.createElement("section"); section.className = "timeline-undated";
    const heading = document.createElement("h2"); heading.textContent = `Dates non fiables ou absentes (${items.length})`;
    const list = document.createElement("div"); list.className = "timeline-group-items";
    items.forEach((item) => list.append(createTimelineEntry(item)));
    section.append(heading, list); timelineContainer.append(section);
}

export function initTimeline(context) {
    ctx = context;
    ({ createEmpty, displayTheme, filteredItems, isAdmin, localDateValue, openReadModal, openTimelineForm, render, renderMarkdownSummary, resetFilters, setStatus } = context);
    timelineContainer = $("timeline-container");
    timelineScroll = $("timeline-scroll");
    window.matchMedia("(max-width: 700px)").addEventListener("change", () => { if (!ctx.viewTimeline.classList.contains("hidden")) renderTimeline(); });
    $("tl-start").addEventListener("click", () => timelineJump(timelineNav?.dates.length ? 0 : -1));
    $("tl-end").addEventListener("click", () => timelineJump(timelineNav?.dates.length ? timelineNav.dates.length - 1 : -1));
    $("tl-today").addEventListener("click", () => timelineJump(timelineNav ? indexForDate(timelineNav.dates, localDateValue(new Date())) : -1));
    $("tl-prev").addEventListener("click", () => timelineStep(-1));
    $("tl-next").addEventListener("click", () => timelineStep(1));
    $("tl-go").addEventListener("click", () => {
        const value = $("tl-date").value;
        if (!value) { setStatus("Choisissez une date.", true); return; }
        timelineJump(timelineNav ? indexForDate(timelineNav.dates, value) : -1);
    });
    $("tl-all").addEventListener("click", () => { resetFilters(); render(); setStatus("Tous les éléments sont affichés."); });
    $("timeline-list").addEventListener("change", () => updateTimelineView({ list: $("timeline-list").checked }));
    timelineScroll.addEventListener("mousedown", (event) => {
        if (event.button !== 0 || event.target.closest("button, a, input, select, textarea")) return;
        timelineDragTarget = event.target.closest(".timeline-line-scroll") || timelineScroll;
        dragStartX = event.pageX;
        startScrollLeft = timelineDragTarget.scrollLeft;
        isDragging = false;
    });
    window.addEventListener("mousemove", (event) => {
        if (!timelineDragTarget) return;
        const distance = event.pageX - dragStartX;
        if (Math.abs(distance) > 4) {
            isDragging = true;
            timelineDragTarget.classList.add("dragging");
            event.preventDefault();
            timelineDragTarget.scrollLeft = startScrollLeft - distance;
        }
    });
    window.addEventListener("mouseup", () => {
        if (!timelineDragTarget) return;
        timelineDragTarget.classList.remove("dragging");
        if (isDragging) {
            suppressTimelineClick = true;
            window.setTimeout(() => { suppressTimelineClick = false; }, 50);
        }
        timelineDragTarget = null;
        isDragging = false;
    });
    timelineScroll.addEventListener("click", (event) => {
        if (!suppressTimelineClick || !event.target.closest(".timeline-entry-open, .timeline-edit")) return;
        event.preventDefault(); event.stopImmediatePropagation();
    }, true);
}
