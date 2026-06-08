select cron.schedule(
  'pull-calendar-daily',
  '0 22 * * *',
  $$
  select net.http_post(
    url     := 'https://<project>.functions.supabase.co/pull-calendar',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer <token>'
    ),
    body    := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'pull-news-daily',
  '0 22 * * *',
  $$
  select net.http_post(
    url     := 'https://<project>.functions.supabase.co/pull-news',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer <token>'
    ),
    body    := '{}'::jsonb
  );
  $$
);

-- Trading-days-only variant:
-- '0 22 * * 1-5'

-- Python model chain lives in GitHub Actions:
--   quant-daily-models.yml   -> market_state.py + ticker_card_snapshots
--   quant-monthly-betas.yml  -> regress.py + factor_beta_snapshots + snapshot rebuild
