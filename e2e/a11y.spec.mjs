// Accessibilité (axe-core) des écrans principaux, sur le dépôt servi en local avec un faux backend (voir a11y.config.mjs).
// Échoue sur les violations « serious » et « critical » (contraste, libellés manquants, rôles ARIA invalides…).
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";

const fake = (name) => readFileSync(new URL(`./fakes/${name}`, import.meta.url), "utf8");
async function open(page, { role = "", theme = "light", width = 1280 } = {}) {
  await page.setViewportSize({ width, height: 900 });
  await page.route(/gstatic\.com\/firebasejs\/[^/]+\/firebase-(app|auth|firestore)\.js$/, (route) => route.fulfill({ contentType: "text/javascript", body: fake(`firebase-${route.request().url().match(/firebase-(app|auth|firestore)\.js$/)[1]}.mjs`) }));
  await page.route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@[^/]+\/\+esm$/, (route) => route.fulfill({ contentType: "text/javascript", body: fake("supabase.mjs") }));
  await page.addInitScript(([r, t]) => { localStorage.clear(); if (r) localStorage.setItem("fake-role", r); if (r) { localStorage.setItem("padlet-personal-preferences:v1:u-test", JSON.stringify({ theme: t })); localStorage.setItem("padlet-guide-seen:u-test", "1"); } }, [role, theme]);
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("index.html");
  return errors;
}
async function audit(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = violations.filter((v) => ["serious", "critical"].includes(v.impact));
  const report = blocking.map((v) => `${v.id} (${v.impact}) : ${v.help} → ${v.nodes.slice(0, 4).map((n) => `${n.target.join(" ")} [${(n.any[0]?.message || "").slice(0, 110)}]`).join(" | ")}`).join("\n");
  expect(report, `${label} : violations d’accessibilité`).toBe("");
}

test("connexion", async ({ page }) => {
  const errors = await open(page);
  await expect(page.locator("#auth-username")).toBeVisible();
  await audit(page, "page de connexion");
  expect(errors).toEqual([]);
});

for (const [role, theme] of [["admin", "light"], ["user", "light"], ["admin", "dark"]]) {
  test(`écrans principaux (${role}, thème ${theme})`, async ({ page }) => {
    const errors = await open(page, { role, theme });
    await expect(page.locator(".doc-card").first()).toBeVisible();
    await audit(page, `Documents (${role}, ${theme})`);
    await page.click("#btn-timeline"); await page.waitForTimeout(300);
    await audit(page, `Frise (${role}, ${theme})`);
    await page.click("#btn-dashboard"); await page.waitForTimeout(300);
    await audit(page, `Tableau de bord (${role}, ${theme})`);
    await page.click("#btn-account"); await page.click("#btn-settings"); await page.waitForTimeout(300);
    await audit(page, `Paramètres (${role}, ${theme})`);
    expect(errors).toEqual([]);
  });
}

test("téléphone : frise en liste et navigation au clavier", async ({ page }) => {
  const errors = await open(page, { role: "user", width: 390 });
  await expect(page.locator(".doc-card").first()).toBeVisible();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.className), "le premier Tab mène au lien d'évitement").toContain("skip-link");
  await page.click("#btn-timeline");
  await expect(page.locator(".timeline-list > li").first()).toBeVisible();
  await audit(page, "Frise mobile");
  // « Suivant » après un défilement manuel : part de l'élément visible, pas du dernier saut.
  await page.locator(".timeline-list > li").last().scrollIntoViewIfNeeded();
  await page.click("#tl-next");
  await page.waitForTimeout(600);
  const lastVisible = await page.locator(".timeline-list > li").last().evaluate((li) => { const r = li.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight; });
  expect(lastVisible, "après défilement jusqu'à la fin, « Suivant » ne doit pas revenir en arrière").toBeTruthy();
  expect(errors).toEqual([]);
});
