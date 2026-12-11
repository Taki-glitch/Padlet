// Seuils Lighthouse (performance, accessibilité, bonnes pratiques) pour le rapport JSON produit par le workflow
// « Test de fumée (site publié) ». Usage : node scripts/check-lighthouse.mjs rapport.json
// Seuils volontairement prudents (la mesure varie d'un passage à l'autre) : ils servent à repérer une vraie dégradation.
import { readFileSync, appendFileSync } from "node:fs";

export const THRESHOLDS = { performance: 0.7, accessibility: 0.9, "best-practices": 0.85 };

export function evaluate(report, thresholds = THRESHOLDS) {
    return Object.entries(thresholds).map(([id, min]) => {
        const score = report?.categories?.[id]?.score;
        return { id, min, score: typeof score === "number" ? score : null, ok: typeof score === "number" && score >= min };
    });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
    const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const results = evaluate(report);
    const lines = results.map((r) => `| ${r.id} | ${r.score === null ? "absent" : Math.round(r.score * 100)} | ${Math.round(r.min * 100)} | ${r.ok ? "✅" : "❌"} |`);
    const summary = ["### Lighthouse (page de connexion)", "| Catégorie | Score | Minimum | |", "|---|---|---|---|", ...lines].join("\n");
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
    const failed = results.filter((r) => !r.ok);
    if (failed.length) { console.error(`::error::Lighthouse sous le seuil : ${failed.map((r) => r.id).join(", ")}`); process.exit(1); }
}
