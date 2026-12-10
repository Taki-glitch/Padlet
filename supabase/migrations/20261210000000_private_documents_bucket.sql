-- Bucket « documents » privé : un fichier ne s'ouvre plus avec un simple lien public.
-- L'application affiche déjà les fichiers via des URL signées d'une heure (createSignedUrl), calculées depuis filePath,
-- et n'enregistre plus d'URL publique dans les nouvelles fiches.
-- À appliquer APRÈS le déploiement du site qui contient ce changement (sinon les anciennes versions ouvertes
-- continueraient d'enregistrer des URL publiques devenues inutilisables, sans gravité : filePath reste la référence).
-- Limite restante : tout compte connecté peut toujours lire tous les fichiers via l'API Storage (politique
-- « Authenticated read documents »). Seule la connaissance du chemin, non montrée pour les fiches non partagées, l'en empêche.
-- Retour arrière : update storage.buckets set public = true where id = 'documents';
update storage.buckets set public = false where id = 'documents';
