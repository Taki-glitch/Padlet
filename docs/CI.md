# Contrôles automatiques (GitHub Actions)

**État au 2026-12-10 : `.github/workflows/ci.yml` et `.github/workflows/rules-emulator.yml` sont présents.** Vérifier un premier passage vert dans l'onglet *Actions* avant de configurer la protection de branche.

Le workflow `.github/workflows/ci.yml` s'exécute à chaque pull request et à chaque push sur `main` (Node 22, aucun secret, aucun déploiement).

| Étape | Commande | Ce qu'elle détecte |
|---|---|---|
| Syntaxe | `node scripts/check-syntax.mjs` | erreur de syntaxe dans un `.js`/`.mjs` |
| Imports | `node scripts/check-imports.mjs` | import relatif ou `src`/`href` vers un fichier absent, mauvaise casse, mauvaise extension (`.js` au lieu de `.mjs`), chemin absolu, dossier `_` sans `.nojekyll` |
| Versions | `node scripts/check-pinned.mjs` | bibliothèque CDN en version flottante (`@2`, `@latest`) côté navigateur (erreur) ou Edge Functions (avertissement) |
| Noms non définis | `npx eslint script.js ui modules supabase/functions/_shared` (`eslint.config.mjs`) | variable ou fonction oubliée lors d'un déplacement de code |
| Tests | `node --test tests/*.mjs` | tests unitaires |

Les imports `https://`, `npm:` et les modules nus (Deno) ne sont pas traités comme des fichiers locaux. Les Edge Functions `.ts` sont vérifiées pour la **syntaxe seulement** (types retirés, imports `https://` non résolus ; Node ≥ 22.13).

**Bloquer la fusion d'une pull request en échec :** GitHub → *Settings → Branches → Add rule* sur `main` → cocher *Require status checks to pass* → choisir `verify`. (Réglage GitHub à faire manuellement.)

En cas d'échec, ouvrez l'onglet *Actions* de la pull request : le fichier, la ligne et l'import fautifs sont indiqués.

## Test de fumée du site publié
`.github/workflows/e2e-smoke.yml` s'exécute après chaque déploiement GitHub Pages réussi (et à la demande depuis l'onglet *Actions*). Il ouvre la page de connexion publiée dans Chromium et échoue sur une erreur JavaScript ou un blocage par la CSP. **Si ce test échoue juste après une fusion**, le site publié est cassé : faire un revert de la PR fautive (ou, pour la CSP, retirer la balise meta de `index.html`).

## Règles Firestore sur l'émulateur
Le workflow `.github/workflows/rules-emulator.yml` exécute `tests-rules/` sur l'émulateur Firebase, sans donnée réelle, manuellement ou lors d'une pull request qui modifie les règles. Le rendre bloquant après un premier passage vert.

En local : `npm install --no-save firebase-tools@13 @firebase/rules-unit-testing@3 firebase@10`, puis dans `tests-rules/` : `npx firebase emulators:exec --only firestore --project padlet-rules-test "node --test firestore-rules.test.mjs"` (Java 21 requis).
