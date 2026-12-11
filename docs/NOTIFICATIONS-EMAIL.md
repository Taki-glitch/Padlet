# Résumé hebdomadaire par e-mail

Chaque lundi à 7 h (heure UTC, 8 h à Paris en hiver), la fonction `weekly-digest` envoie aux adresses choisies :
- les échéances dépassées (non terminées) ;
- les échéances des 14 prochains jours ;
- les documents qui seront supprimés automatiquement dans les 30 prochains jours (durée de conservation).

Les fiches en corbeille sont ignorées. **Aucun e-mail n'est envoyé s'il n'y a rien à signaler** (sauf si `SEND_EMPTY_DIGEST` vaut `true`).

Le site ne peut pas envoyer d'e-mail lui-même et aucune clé ne doit être dans le navigateur : l'envoi passe par un service externe, appelé depuis la fonction Supabase.

## Choisir le service
| Service | Coût | Pourquoi |
|---|---|---|
| **Brevo** (recommandé) | gratuit jusqu'à 300 e-mails par jour | il suffit de vérifier **une adresse d'expéditeur** (pas besoin de nom de domaine) |
| Resend | gratuit jusqu'à 3 000 e-mails par mois | demande un nom de domaine vérifié pour écrire à d'autres que soi |

## Mise en place (une fois, environ 15 minutes)
1. **Brevo** : créer un compte, puis *Expéditeurs, domaines et IP dédiées* → ajouter et vérifier ton adresse d'expéditeur. Puis *SMTP & API* → *Clés API* → créer une clé.
2. **Supabase → Edge Functions → Secrets** : ajouter
   - `EMAIL_PROVIDER` = `brevo` (ou `resend`)
   - `EMAIL_API_KEY` = la clé créée à l'étape 1
   - `EMAIL_FROM` = `Padlet <ton-adresse-verifiee@exemple.fr>`
   - `EMAIL_TO` = la ou les adresses qui reçoivent le résumé, séparées par des virgules
   - (facultatif) `SITE_URL` si l'adresse du site change.
   Les secrets Firebase et `CRON_SECRET` existent déjà (utilisés par la purge, voir `supabase/migrations/20261211000002_cron_secret.sql`).
3. **Déployer la fonction** : Edge Functions → *Deploy a new function* → nom `weekly-digest` → coller tout le fichier `supabase/functions/weekly-digest/index.ts`. Décocher *Verify JWT* n'est pas nécessaire : la fonction vérifie elle-même la clé `service_role`.
4. **Essai sans envoi** : dans Edge Functions → `weekly-digest` → *Test*, en-tête `x-cron-secret: <valeur de CRON_SECRET>` et corps `{"dryRun": true}`. La réponse montre le texte qui serait envoyé.
5. **Planifier** : SQL Editor → coller et exécuter `supabase/migrations/20261211000001_schedule_weekly_digest.sql`.

Arrêter les e-mails : `select cron.unschedule('weekly-digest');` dans le SQL Editor.

## Ce qui n'est pas inclus
- Un e-mail par utilisateur avec ses propres préférences et un lien de désinscription : les comptes utilisent des adresses techniques (`…@auth.padlet.invalid`) sans vraie boîte mail ; il faudrait d'abord demander une adresse à chacun.
- Une alerte immédiate en cas d'échec de la purge (l'état reste visible dans « Santé du site »).
