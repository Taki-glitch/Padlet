-- Planification : la purge (et le résumé e-mail s'il est planifié) s'authentifient par un secret dédié, CRON_SECRET,
-- envoyé dans l'en-tête x-cron-secret. Raison : sur les projets récents, la clé fournie aux Edge Functions
-- (SUPABASE_SERVICE_ROLE_KEY, nouveau format sb_secret_…) n'est plus l'ancienne clé service_role rangée dans le coffre → 401.
-- Prérequis :
--   1) secret de coffre « cron_secret » : select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'cron_secret');
--   2) même valeur dans Edge Functions → Secrets, sous le nom CRON_SECRET.
-- L'en-tête Authorization (ancienne clé service_role, un JWT valide) reste envoyé : la passerelle Supabase l'exige si « Verify JWT » est actif.
select cron.unschedule(jobid) from cron.job where jobname = 'purge-expired-documents-daily';
select cron.schedule(
  'purge-expired-documents-daily',
  '15 0 * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/purge-expired-documents',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'),
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
      ),
      body := '{}'::jsonb
    );
  $job$
);
