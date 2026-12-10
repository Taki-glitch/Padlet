// Analyse statique du code du navigateur (CI : .github/workflows/ci.yml). Objectif principal : aucun nom non défini
// (une variable oubliée lors d'un déplacement de code ne se voit sinon qu'au clic, dans le navigateur).
import globals from "globals";

export default [
    { ignores: ["supabase/functions/**/*.ts", "e2e/**", "tests-rules/**"] },
    {
        files: ["script.js", "ui/**/*.mjs", "modules/**/*.mjs", "supabase/functions/_shared/**/*.mjs"],
        languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.browser } },
        rules: { "no-undef": "error", "no-redeclare": "error", "no-const-assign": "error", "no-import-assign": "error", "no-dupe-keys": "error" }
    }
];
