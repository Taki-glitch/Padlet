// Contrôle d'accessibilité en local (CI des pull requests) : le dépôt est servi tel quel, Firebase et Supabase remplacés par
// des faux modules (e2e/fakes) ; aucune donnée réelle, aucun accès réseau au backend.
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".", testMatch: "a11y.spec.mjs", timeout: 60000, retries: 0,
  use: { baseURL: "http://127.0.0.1:4173/" },
  webServer: { command: "python3 -m http.server 4173 --bind 127.0.0.1", cwd: "..", url: "http://127.0.0.1:4173/index.html", reuseExistingServer: true }
});
