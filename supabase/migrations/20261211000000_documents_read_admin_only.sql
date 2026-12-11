-- Lecture directe du bucket « documents » réservée aux administrateurs.
-- Avant : tout compte connecté pouvait lire n'importe quel fichier via l'API Storage s'il en connaissait le chemin.
-- Après : un utilisateur ordinaire obtient le lien d'un fichier par l'Edge Function « document-url », qui vérifie
-- qu'une fiche partagée (shared == true, hors corbeille) pointe vers ce fichier.
-- ORDRE : 1) déployer la fonction document-url ; 2) publier le site (fusion sur main) ; 3) seulement ensuite, appliquer ceci.
-- Profite de l'occasion pour retirer « Allow uploads » (envoi ouvert à tous, créé à la main dans la console), s'il existe encore.
-- Le compteur d'espace utilise documents_storage_usage() (security definer) : il continue de fonctionner.
-- Retour arrière : drop policy "Admins may read documents" on storage.objects;
--   create policy "Authenticated read documents" on storage.objects for select to authenticated using (bucket_id = 'documents');
drop policy if exists "Allow uploads" on storage.objects;
drop policy if exists "Authenticated read documents" on storage.objects;
drop policy if exists "Admins may read documents" on storage.objects;

create policy "Admins may read documents"
on storage.objects for select to authenticated
using (
  bucket_id = 'documents'
  and exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  )
);

-- Vérification (doit lister uniquement les trois politiques « Admins may … ») :
-- select policyname, cmd, roles from pg_policies where schemaname = 'storage' and tablename = 'objects';
