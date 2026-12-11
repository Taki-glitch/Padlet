# Sécurité du stockage et des données (phase 5)

## Inventaire (vérifié dans le code)
- `fileUrl` (URL publique) est **écrit** à l'envoi et **lu à un seul endroit** : l'aperçu de la modale de lecture. Il est désormais remplacé par une **URL signée** (1 h, mise en cache, renouvelée) calculée à partir de `filePath` ; `fileUrl` ne sert plus que de repli (anciens fichiers Firebase, signature impossible).
- `filePath` (chemin Storage) est la référence durable : sauvegarde, corbeille, purge, cohérence.
- Aucune URL signée n'est enregistrée dans Firestore.
- Dépendances externes : Firebase 10.14.1 (gstatic, épinglé), supabase-js (jsDelivr, **maintenant épinglé en 2.45.4**), Edge Functions : `esm.sh/@supabase/supabase-js@2.45.4` (**épinglé depuis la phase 7** ; redéploiement à faire).

## Ce qui est appliqué dans le code
- **Envoi** (navigateur) : 50 Mo max, extensions autorisées (`ALLOWED_EXTENSIONS` dans `modules/files.mjs`), et contrôle de la **signature du contenu** pour pdf, png, jpg, gif, webp et formats Office/zip. Le MIME déclaré par le navigateur n'est pas utilisé.
- **Serveur** : `supabase/migrations/20261023000000_documents_bucket_limits.sql` impose 50 Mio par fichier dans le bucket. Retour arrière dans le fichier.
- **Firestore** : `validItem` dans `firestore.rules` limite types et tailles des champs, seulement s'ils sont présents (anciennes fiches compatibles). Suppression et écriture restent réservées aux admins.
- **CI** : `scripts/check-pinned.mjs` refuse une bibliothèque du navigateur en version flottante.

## Ce qui n'est PAS fait (et pourquoi)
- **Bucket encore public en production** : la migration `20261210000000_private_documents_bucket.sql` le rend privé (première étape, voir ci-dessous) mais elle n'est appliquée qu'à la main.
- **Liste de types MIME côté serveur** : sans inventaire de vos fichiers existants, une liste risquerait de bloquer des envois légitimes. Faites d'abord l'inventaire (requête ci-dessous). Un contrôle de contenu serveur demanderait une Edge Function dédiée.
- **CSP** : appliquée depuis la version « Non publié » (balise meta de `index.html`, voir docs/CSP.md). Pas de mode « rapport seul » possible : vérifier la console après déploiement.
- **Règles Storage non testées** : les règles Firestore sont testées sur l’émulateur (`tests-rules/`, workflow « Règles Firestore ») ; les politiques Storage se vérifient à la main dans Supabase.

## Inventaire des fichiers existants (SQL Editor, lecture seule)
```sql
select coalesce(metadata->>'mimetype','?') as mime, lower(regexp_replace(name,'^.*\.','')) as extension,
       count(*) as fichiers, round(sum((metadata->>'size')::bigint)/1048576.0,1) as mo
from storage.objects where bucket_id = 'documents' group by 1,2 order by 3 desc;
```
Ajoutez à `ALLOWED_EXTENSIONS` toute extension légitime absente de la liste avant de déployer.

## Passage du bucket en privé

**Première étape préparée (à appliquer à la main)** : depuis cette version, les nouvelles fiches n'enregistrent plus d'URL publique (`fileUrl` vide) et la restauration non plus ; l'application n'utilise que des URL signées. La migration `supabase/migrations/20261210000000_private_documents_bucket.sql` passe ensuite le bucket en privé : un lien direct ne s'ouvre plus **sans compte**. Ordre : déployer le site, vérifier aperçus et PDF avec un compte admin et un compte ordinaire, puis appliquer la migration (SQL Editor). Retour arrière dans le fichier.

**Contrôle d'accès par fiche (1.0.0)** : l'Edge Function `document-url` valide la session Supabase, relit le rôle dans `profiles`, cherche dans Firestore une fiche dont `filePath` (ou l'ancienne URL publique) désigne ce fichier, puis signe une URL d'une heure. Admin : toujours. Utilisateur : seulement si une fiche `shared == true`, hors corbeille, existe ; sinon réponse 403 identique qu'il existe ou non une fiche privée. Le navigateur des utilisateurs ordinaires passe par cette fonction ; celui des admins signe directement (sauvegarde, restauration, réconciliation inchangées).

La migration `20261211000000_documents_read_admin_only.sql` retire ensuite la lecture `authenticated` générale (« Authenticated read documents ») au profit de « Admins may read documents », et supprime « Allow uploads ». **Ordre** : 1) déployer `document-url` ; 2) fusionner (le site se publie) ; 3) vérifier avec un compte ordinaire qu'un document partagé s'ouvre ; 4) appliquer la migration ; 5) revérifier. Si la fonction n'est pas déployée (404), le site se replie sur la signature directe : rien ne casse avant l'étape 4.

Retour arrière : rétablir la politique de lecture précédente (texte dans la migration), puis si nécessaire `update storage.buckets set public = true where id = 'documents';`. Les URL signées déjà distribuées expirent selon leur TTL. Aucun objet n'est supprimé ni aucun chemin réécrit.

## CSP proposée à l'origine (la version appliquée est dans index.html, voir docs/CSP.md)
```
default-src 'self'; script-src 'self' https://www.gstatic.com https://cdn.jsdelivr.net;
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://<projet>.supabase.co;
connect-src 'self' https://<projet>.supabase.co https://*.googleapis.com https://*.firebaseio.com;
frame-src https://<projet>.supabase.co; object-src 'none'; base-uri 'self'; form-action 'self'
```
Étapes : ajouter la balise `<meta http-equiv="Content-Security-Policy" content="…">` sur une branche, ouvrir le site avec la console, corriger chaque violation signalée (script en ligne éventuel : ajouter son hash), tester connexion, envoi, aperçu et frise, puis fusionner.
