-- Résumé hebdomadaire par e-mail (Edge Function weekly-digest), chaque lundi à 7 h (heure UTC, soit 8 h à Paris en hiver).
-- Prérequis : la fonction weekly-digest déployée et ses secrets EMAIL_* renseignés (voir docs/NOTIFICATIONS-EMAIL.md).
-- Réutilise les secrets Vault project_url et service_role_key déjà créés pour la purge.
-- Retour arrière : select cron.unschedule('weekly-digest');
select cron.schedule(
  'weekly-digest',
  '0 7 * * 1',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/weekly-digest',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')
      ),
      body := '{}'::jsonb
    );
  $job$
);
