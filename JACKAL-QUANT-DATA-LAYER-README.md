# JACKAL Quant Data Layer

This data layer follows the source-of-truth materials in `/Users/wangxiao/Desktop/files`.

## What is included

- `supabase/schema.sql`
- `supabase/cron.sql`
- `supabase/functions/_shared/helpers.ts`
- `supabase/functions/_shared/praams.ts`
- `supabase/functions/pull-news/index.ts`
- `supabase/functions/pull-calendar/index.ts`
- `supabase/functions/analyse/index.ts`
- `supabase/functions/feed/index.ts`
- `models/regress.py`
- `models/market_state.py`
- `jobs/publish_daily_quant.py`
- `jobs/publish_monthly_betas.py`
- `.github/workflows/quant-daily-models.yml`
- `.github/workflows/quant-monthly-betas.yml`
- `jackalquant-deploy/quant.html`

## Deploy

1. Enable `pg_cron` and `pg_net` in Supabase Dashboard.
2. Set secrets:

```bash
supabase secrets set EODHD_API_KEY=...
```

3. Set GitHub Actions secrets:

```bash
EODHD_API_KEY
FRED_API_KEY
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
JACKAL_TICKERS
```

4. Apply SQL in this order:

```bash
psql < supabase/schema.sql
psql < supabase/cron.sql
```

Notes:

- `supabase/schema.sql` is now the single bootstrap file for this project.
- It already includes the old `praams_cache.data -> scores` compatibility migration.
- You do not need to run a separate ad-hoc migration block anymore.
- `supabase/cron.sql` stays separate because you must replace `<project>` and `<token>` before running it.

5. Deploy functions:

```bash
supabase functions deploy pull-news --no-verify-jwt
supabase functions deploy pull-calendar --no-verify-jwt
supabase functions deploy analyse --no-verify-jwt
supabase functions deploy feed --no-verify-jwt
```

6. The scheduled chain is split by responsibility:

- `pg_cron` in Supabase pulls `news` and `calendar`.
- `quant-daily-models.yml` runs `market_state.py`, refreshes PRAAMS for the tracked tickers, and upserts `ticker_card_snapshots`.
- `quant-monthly-betas.yml` runs `regress.py`, stores `factor_beta_snapshots`, then rebuilds the ticker snapshots against the latest beta table.

## Manual test

```bash
curl -X POST https://<project>.functions.supabase.co/pull-news
curl -X POST https://<project>.functions.supabase.co/pull-calendar
curl "https://<project>.functions.supabase.co/feed?type=news"
curl "https://<project>.functions.supabase.co/feed?type=calendar&kind=earnings"
curl "https://<project>.functions.supabase.co/feed?type=overview"
curl "https://<project>.functions.supabase.co/feed?type=snapshot&ticker=NVDA"
curl "https://<project>.functions.supabase.co/analyse?ticker=NVDA"
```

## Daily call budget

- calendar: ~3 calls
- dividends merge: ~2 x watchlist
- news: ~10 x 36 ≈ 360 calls

This stays well below 100k calls/day.
