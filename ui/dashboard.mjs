// Écran « Tableau de bord » : indicateurs, calendrier mensuel, santé du site.
// Extrait de script.js : les fonctions communes et l'état partagé arrivent par initialisation (voir initDashboard dans script.js).
import { $ } from "./dom.mjs";
import { collection, doc, getDoc, getDocs, query, limit, where } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { dateLabel, daysUntil } from "../supabase/functions/_shared/expiration.mjs";
import { documentGaps } from "../modules/timeline.mjs";
import { pdfIndexSummary } from "../modules/pdftext.mjs";
import { themeCounts, largestFiles, overdueDeadlines, isDone } from "../modules/dashboard.mjs";
import { calendarEvents, monthGrid, shiftMonth } from "../modules/calendar.mjs";
import { backupReminder } from "../modules/reminders.mjs";
import { auditItems } from "../modules/schema.mjs";
import { sharingMigrationPlan, SHARING_ENFORCED } from "../modules/sharing.mjs";

let ctx;
let createEmpty, documentItems, expirationDate, expirationLabel, formatMegabytes, isAdmin, isFavorite, localDateValue, openReadModal, parseTimelineDate, refreshAdminFirestoreSession, render, resetFilters, setView, timelineDate, timelineTitle, updateReminders;

// --- Calendrier mensuel (tableau de bord) : échéances non terminées + expirations ---
let todayParts;
let calendarMonth;

function renderCalendar() {
    const grid = $("calendar-grid"), today = localDateValue(new Date());
    const model = monthGrid(calendarMonth.year, calendarMonth.month, calendarEvents(ctx.items), today);
    $("cal-label").textContent = model.label;
    // Lignes role="row" (affichage « contents » : la grille CSS reste à 7 colonnes) : un tableau ARIA exige des lignes.
    const row = (children) => { const element = document.createElement("div"); element.className = "calendar-row"; element.setAttribute("role", "row"); element.append(...children); return element; };
    const heads = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map((name) => { const head = document.createElement("div"); head.className = "calendar-head"; head.setAttribute("role", "columnheader"); head.textContent = name; return head; });
    const rows = [row(heads)];
    model.weeks.forEach((week) => rows.push(row(week.map((cell) => {
        const box = document.createElement("div"); box.className = `calendar-cell${cell.inMonth ? "" : " out"}${cell.today ? " today" : ""}`; box.setAttribute("role", "cell");
        const day = document.createElement("span"); day.className = "calendar-day"; day.textContent = String(cell.day); box.append(day);
        cell.events.forEach((event) => {
            const button = document.createElement("button"); button.type = "button"; button.className = "calendar-event";
            const prefix = event.kind === "expiry" ? "Expiration : " : event.inProgress ? "En cours : " : "Échéance : ";
            button.textContent = `${prefix}${event.title}`; button.title = `${dateLabel(event.date)} — ${prefix}${event.title}`;
            button.addEventListener("click", () => { const item = ctx.items.find((entry) => entry.id === event.id); if (item) openReadModal(item); });
            box.append(button);
        });
        return box;
    }))));
    grid.replaceChildren(...rows);
}

// --- Santé du site (administrateur) : dernière sauvegarde, dernière purge, PDF, partage, conformité des fiches ---
export async function refreshHealth() {
    if (!isAdmin()) return;
    const list = $("health-list"), button = $("health-refresh");
    button.disabled = true;
    const lines = [];
    try {
        await refreshAdminFirestoreSession();
        const backups = await getDocs(query(collection(ctx.db, "activityLog"), where("action", "==", "backup.create"), limit(30)));
        const times = backups.docs.map((entry) => entry.data()).filter((e) => e.result !== "failure" && e.at?.toMillis).map((e) => e.at.toMillis());
        const last = times.length ? Math.max(...times) : null;
        lines.push(`Dernière sauvegarde : ${last ? new Date(last).toLocaleString("fr-FR") : "aucune enregistrée au journal"}.`);
        ctx.backupNotice = backupReminder(last, Date.now());
    } catch (error) { lines.push("Dernière sauvegarde : lecture du journal impossible (règles Firestore à publier ?)."); }
    try {
        const purge = await getDoc(doc(ctx.db, "system", "lastPurge"));
        const p = purge.exists() ? purge.data() : null;
        lines.push(p ? `Dernière purge planifiée : ${p.ranAt?.toDate ? p.ranAt.toDate().toLocaleString("fr-FR") : "date inconnue"} (${p.deleted} supprimé(s)).` : "Dernière purge planifiée : aucune trace.");
    } catch (error) { lines.push("Dernière purge : lecture impossible."); }
    const pdf = pdfIndexSummary(ctx.items.filter(ctx.isPdfItem)), sharing = sharingMigrationPlan(ctx.items, ctx.trashItems), audit = auditItems([...ctx.items, ...ctx.trashItems]);
    lines.push(`PDF : ${pdf.total} · à indexer : ${pdf.todo}.`);
    lines.push(`Partage : ${sharing.counts.alreadyShared} partagée(s), ${sharing.counts.alreadyPrivate} non partagée(s), ${sharing.writes.length} à préparer. Filtre utilisateurs : ${SHARING_ENFORCED ? "actif" : "pas encore activé"}.`);
    lines.push(`Fiches : ${audit.counts.total} contrôlées, ${audit.counts.ruleProblems} avec un problème de règles, ${audit.counts.unknown} avec un champ inconnu.`);
    list.replaceChildren(...lines.map((text) => { const p = document.createElement("p"); p.textContent = text; return p; }));
    updateReminders();
    button.disabled = false;
}

function dashboardMetric(label, value, onClick) {
    const metric = document.createElement(onClick ? "button" : "article"); metric.className = "dashboard-metric";
    if (onClick) { metric.type = "button"; metric.addEventListener("click", onClick); }
    const name = document.createElement("span"); name.textContent = label;
    const amount = document.createElement("strong"); amount.textContent = value;
    metric.append(name, amount); return metric;
}

function renderDashboardList(container, entries, emptyMessage, detail, onOpen) {
    container.replaceChildren();
    if (!entries.length) { container.append(createEmpty(emptyMessage)); return; }
    const list = document.createElement("div"); list.className = "dashboard-list";
    entries.forEach((item) => {
        const row = document.createElement(onOpen ? "button" : "div"); row.className = "dashboard-list-item";
        if (onOpen) { row.type = "button"; row.addEventListener("click", () => onOpen(item)); }
        const title = document.createElement("strong"); title.textContent = item.type === "deadline" ? timelineTitle(item) || "Sans titre" : item.title || "Sans titre";
        const info = document.createElement("small"); info.textContent = detail(item);
        row.append(title, info); list.append(row);
    });
    container.append(list);
}

export function renderDashboard() {
    renderCalendar();
    $("health-panel").classList.toggle("hidden", !isAdmin());
    const documents = documentItems();
    const used = Number.isFinite(ctx.storageUsedBytes) ? ctx.storageUsedBytes : null;
    const remaining = used === null ? null : Math.max(0, ctx.STORAGE_LIMIT_BYTES - used);
    const incomplete = documents.filter((item) => documentGaps(item).length);
    const usedMetric = dashboardMetric("Espace utilisé", used === null ? "Indisponible" : `${formatMegabytes(used)} / ${formatMegabytes(ctx.STORAGE_LIMIT_BYTES)}`);
    if (used !== null) {
        const percent = Math.min(100, (used / ctx.STORAGE_LIMIT_BYTES) * 100);
        const bar = document.createElement("div"); bar.className = `storage-bar${percent >= 90 ? " full" : ""}`;
        bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", "Espace de stockage utilisé");
        bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100"); bar.setAttribute("aria-valuenow", String(Math.round(percent)));
        const fill = document.createElement("span"); fill.style.width = `${percent}%`; bar.append(fill); usedMetric.append(bar);
    }
    $("dashboard-metrics").replaceChildren(
        dashboardMetric("Documents", String(documents.length), () => { resetFilters(); setView("themes"); }),
        dashboardMetric("Éléments de la frise", String(ctx.items.length), () => { resetFilters(); setView("timeline"); }),
        dashboardMetric("Favoris", String(documents.filter((item) => isFavorite(item)).length), () => { resetFilters(); ctx.favoriteFilter.value = "favorites"; render(); setView("themes"); }),
        // Suivi de la saisie et du stockage : utile aux administrateurs seulement.
        ...(isAdmin() ? [
            dashboardMetric("À compléter", String(incomplete.length)),
            usedMetric,
            dashboardMetric("Espace restant", remaining === null ? "Indisponible" : formatMegabytes(remaining))
        ] : [])
    );
    const deadlines = ctx.items.filter((item) => item.type === "deadline" && !isDone(item) && parseTimelineDate(item))
        .filter((item) => { const days = daysUntil(timelineDate(item)); return days !== null && days >= 0 && days <= 30; })
        .sort((a, b) => timelineDate(a).localeCompare(timelineDate(b)));
    renderDashboardList($("dashboard-deadlines"), deadlines, "Aucune échéance dans les 30 prochains jours.", (item) => { const days = daysUntil(timelineDate(item)); return `${days === 0 ? "Aujourd’hui" : days === 1 ? "Demain" : `Dans ${days} jours`} · ${dateLabel(timelineDate(item))}`; }, openReadModal);
    const upcoming = documents.filter((item) => { const days = daysUntil(expirationDate(item)); return days !== null && days >= 0 && days <= 30; })
        .sort((a, b) => expirationDate(a).localeCompare(expirationDate(b)));
    renderDashboardList($("dashboard-expirations"), upcoming, "Aucun document n’expire dans les 30 prochains jours.", (item) => `${expirationLabel(item)} · ${dateLabel(expirationDate(item))}`, openReadModal);
    const recent = [...documents].sort((a, b) => String(b.publishedAt || b.date || "").localeCompare(String(a.publishedAt || a.date || ""))).slice(0, 5);
    renderDashboardList($("dashboard-recent"), recent, "Aucun document pour le moment.", (item) => `Document du ${dateLabel(item.date)} · ajouté le ${dateLabel(String(item.publishedAt || item.date || "").slice(0, 10))}`, openReadModal);
    const overdue = overdueDeadlines(ctx.items.filter((item) => item.type === "deadline" && !isDone(item)), localDateValue(new Date()), timelineDate);
    renderDashboardList($("dashboard-overdue"), overdue, "Aucune échéance dépassée ces 30 derniers jours.", (item) => `En retard de ${item.daysLate} jour${item.daysLate > 1 ? "s" : ""} · ${dateLabel(timelineDate(item))}`, null);
    renderDashboardList($("dashboard-themes"), themeCounts(documents).map((entry) => ({ type: "document", title: entry.title, count: entry.count })), "Aucun document pour le moment.", (entry) => `${entry.count} document${entry.count > 1 ? "s" : ""}`, null);
    renderDashboardList($("dashboard-largest"), largestFiles(documents), "Aucun fichier enregistré.", (item) => formatMegabytes(item.fileSize), openReadModal);
    renderDashboardList($("dashboard-incomplete"), incomplete.slice(0, 8), "Tous les documents sont complets.", (item) => `Sans ${documentGaps(item).join(", ")}`, openReadModal);
}

export function initDashboard(context) {
    ctx = context;
    ({ createEmpty, documentItems, expirationDate, expirationLabel, formatMegabytes, isAdmin, isFavorite, localDateValue, openReadModal, parseTimelineDate, refreshAdminFirestoreSession, render, resetFilters, setView, timelineDate, timelineTitle, updateReminders } = context);
    todayParts = () => { const [year, month] = localDateValue(new Date()).split("-").map(Number); return { year, month }; };
    calendarMonth = todayParts();
    $("cal-prev").addEventListener("click", () => { calendarMonth = shiftMonth(calendarMonth.year, calendarMonth.month, -1); renderCalendar(); });
    $("cal-next").addEventListener("click", () => { calendarMonth = shiftMonth(calendarMonth.year, calendarMonth.month, 1); renderCalendar(); });
    $("cal-today").addEventListener("click", () => { calendarMonth = todayParts(); renderCalendar(); });
    $("health-refresh").addEventListener("click", refreshHealth);
}
