// Test de fumée du site publié (workflow .github/workflows/e2e-smoke.yml, lancé après chaque déploiement GitHub Pages) :
// la page de connexion charge, affiche le formulaire, sans erreur JavaScript ni blocage par la CSP, et expose le manifeste.
// Aucune connexion, aucune donnée.
import { test, expect } from "@playwright/test";

test("la page se charge et affiche la connexion sans erreur JavaScript", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && /Content Security Policy|Refused to/i.test(message.text())) errors.push(`CSP : ${message.text()}`); });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  await page.goto("./");
  await expect(page).toHaveTitle(/Padlet/);
  await expect(page.locator("#auth-username")).toBeVisible();
  await expect(page.locator("#auth-password")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const violations = await page.evaluate(() => window.__cspViolations);
  expect(violations, `bloqué par la CSP : ${violations.join(" | ")}`).toEqual([]);
  expect(errors, `erreurs JavaScript : ${errors.join(" | ")}`).toEqual([]);
});

test("le manifeste et les icônes sont servis sous /Padlet/", async ({ request }) => {
  const manifest = await request.get("manifest.webmanifest");
  expect(manifest.ok()).toBeTruthy();
  const json = await manifest.json();
  expect(json.start_url).toBe("./");
  for (const icon of json.icons) expect((await request.get(icon.src)).ok(), icon.src).toBeTruthy();
});

test("affichage mobile : le formulaire de connexion reste utilisable", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("./");
  await expect(page.locator("#auth-username")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow, "défilement horizontal inattendu").toBeFalsy();
});
