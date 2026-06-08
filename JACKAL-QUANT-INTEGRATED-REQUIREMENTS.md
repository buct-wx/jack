# JACKAL Quant Integrated Requirements

## 1. Purpose

This document integrates:

- the current product direction from the JACKAL handoff files
- the latest conversation requirements about automatic financial-data refresh
- the current repository reality in `/Users/wangxiao/Desktop/jackalquant-deploy`

Its goal is to define the next-stage product and engineering plan for a financial research site that:

- fetches fresh stock/news/market data from one upstream API
- stores both raw and processed results in Supabase
- runs existing Python model logic on a schedule
- renders up-to-date ticker cards and market views on the website

## 2. Current Project Reality

### Existing repo capabilities

- Frontend is currently a Netlify-deployed static site with serverless functions.
- Publish directory is `jackalquant-deploy/`.
- Netlify functions live under `netlify/functions/`.
- Supabase is already part of the toolchain and the repo already contains SQL migration-style files.
- The current site structure is content-heavy and manually curated; the new quant product needs a live data layer.

### Existing business assets outside this repo

- A single upstream API already exists and can return financial data including price, news, and related market information.
- Model logic already exists in Python.
- Some output JSON snapshots already exist.
- Judgment text such as summary states, positive/negative/mixed labels, and other interpretations are not manual copywriting; they come from fixed rules and model thresholds.

## 3. Product Goal

Build a daily refreshed Chinese financial research experience where a user can enter a ticker and receive a structured card based on the newest available data.

The product is descriptive, not advisory:

- no buy/sell recommendations
- no fabricated data
- clear separation between raw facts, model outputs, and media-tone labels

## 4. Core User Experience

### Primary user flow

1. User lands on the site and sees the latest market refresh time.
2. User searches a ticker.
3. The system loads the latest processed record for that ticker from Supabase.
4. The website renders a research card composed of:
   - latest market data
   - latest news-derived signals
   - model-generated labels
   - structured narrative summary
   - data freshness information

### What the ticker card must contain

- Ticker identity: name, ticker, sector, exchange
- Data freshness: latest refresh timestamp, source coverage, last successful sync
- Market snapshot: latest price, daily move, volume, recent range
- News and tone block: major recent headlines, media tone, notable shifts
- Model output block: fixed-threshold labels such as positive, negative, mixed, stress, divergence, etc.
- Narrative summary block: compact human-readable summary generated from model logic
- Risk and interpretation block: what is happening, what is changing, what is missing

## 5. Functional Requirements

### A. Scheduled data ingestion

The system must automatically fetch new data every day at fixed times.

Minimum required schedules:

- market prices: daily after the target market close
- news: at least daily, optionally more frequently
- company/event/fundamental data: daily or weekly depending on volatility
- model refresh: immediately after raw-data ingestion finishes

### B. Supabase as the source of truth

Supabase should store:

- raw upstream payloads for audit/debug
- normalized market/news/fundamental records
- model outputs
- final frontend-ready ticker card payloads
- job logs and sync status

Frontend should read from Supabase-backed endpoints or curated JSON generated from Supabase, not directly from the upstream API.

### C. Automated model execution

The existing Python model logic should run as part of the refresh pipeline.

Responsibilities:

- read the latest normalized data
- apply threshold logic
- generate summary labels and structured interpretations
- write outputs back to Supabase

### D. Frontend auto-update behavior

The website must show the latest synced data without manual content editing.

Requirements:

- search results must come from the latest stored ticker snapshot
- ticker pages/cards must display freshness status
- if a ticker has partial data, the UI should degrade gracefully instead of fabricating output

## 6. Recommended System Architecture

### Recommended split

- Netlify: frontend delivery and lightweight API proxy endpoints if needed
- Supabase: database, storage, read APIs, operational tables
- Scheduled runner: the orchestration layer that triggers the upstream fetch + Python models

### Recommended scheduler choice

Because the existing business logic already lives in Python, the best default is:

- use a scheduled runner that can execute Python directly

Recommended order:

1. GitHub Actions scheduled workflow or a dedicated cron runner
2. Supabase cron only for lightweight triggering/webhook orchestration
3. Netlify scheduled functions only for light Node-based tasks, not as the primary Python model runner

This avoids forcing Python model logic into a runtime that does not fit it well.

## 7. Data Pipeline

### Daily pipeline

1. Trigger scheduled job
2. Pull latest data from the universal API
3. Store raw responses in Supabase raw tables
4. Normalize into queryable domain tables
5. Run Python model scripts on the fresh dataset
6. Generate ticker-level derived outputs
7. Upsert a frontend-ready `ticker_card_snapshot`
8. Record job success/failure and freshness metadata

### Failure rules

- one ticker failing should not stop the full batch
- one data domain failing should mark partial freshness, not invent values
- all failures must be logged with source, ticker, and timestamp

## 8. Suggested Supabase Data Model

### Raw layer

- `raw_market_payloads`
- `raw_news_payloads`
- `raw_fundamental_payloads`
- `raw_sync_runs`

### Normalized layer

- `tickers`
- `daily_prices`
- `ticker_news`
- `ticker_fundamentals`
- `ticker_events`

### Derived/model layer

- `ticker_model_outputs`
- `ticker_signal_labels`
- `ticker_card_snapshots`
- `market_state_snapshots`

### Ops layer

- `sync_jobs`
- `sync_job_items`
- `data_freshness_status`

## 9. Frontend Information Architecture

### Page structure

#### 1. Home / Market Desk

- top navigation
- search bar as the primary interaction
- latest refresh timestamp
- market overview modules
- featured watchlist cards
- recent market-state summary

#### 2. Ticker Search Result / Ticker Card View

- sticky search row at top
- primary ticker hero with price and status badges
- two-column content area on desktop
- stacked single-column layout on mobile

Recommended desktop layout:

- left column: summary, model interpretation, major drivers
- right column: quick stats, freshness, recent headlines, risk labels

#### 3. Optional Detail Tabs

- Overview
- News
- Signals
- Fundamentals
- Timeline

These can be progressive enhancements after the first version of the card is stable.

## 10. UI Planning Principles

### Visual direction

The UI should stay aligned with the existing JACKAL tone:

- research terminal feel, not retail-trading hype
- restrained editorial Chinese finance aesthetic
- high signal density with clear hierarchy
- strong timestamping and provenance cues

### Card design priorities

- emphasize freshness and interpretability over decoration
- show source confidence and missing-data states clearly
- separate raw metrics from interpreted labels
- never let summary text appear detached from supporting data

### Key UI components

- global search input
- data freshness badge
- ticker status badge cluster
- summary panel
- factor/model panel
- news/tone list
- quick-stat table
- sync status footer

## 11. Scope for Version 1

### Must-have

- ticker search
- daily automated ingestion
- Supabase storage for raw + processed data
- Python model execution on fresh data
- frontend ticker card rendering from Supabase data
- freshness timestamp and graceful missing-data handling

### Should-have

- watchlist/home dashboard
- multi-ticker comparison cards
- manual admin trigger for a sync run
- sync health monitoring page

### Later

- intra-day refresh modes
- personalized saved tickers
- richer event timelines
- multilingual narrative variants

## 12. Engineering Structure to Add Next

Recommended additions to this repo:

- `docs/` or root-level product docs for this quant system
- `jobs/` or `pipelines/` for scheduled Python ingestion/model scripts
- `supabase/` for schema and function definitions related to the quant product
- `netlify/functions/` endpoints for frontend-safe reads if direct client reads are not desired

Suggested functional split:

- Python job: fetch + normalize + model + write
- Netlify function: read-only frontend aggregation or search API
- Frontend: render latest `ticker_card_snapshots`

## 13. Open Questions Before Implementation

- What exact schedule should be used for each market/data domain?
- Does the universal API return all needed fields in one response or multiple domain endpoints?
- Will search cover only a fixed supported ticker universe or any ticker on demand?
- Should frontend query Supabase directly, or through Netlify functions as a policy layer?
- How should summaries be regenerated for partial data days?

## 14. Immediate Next Build Steps

1. Receive the latest code, JSON, and Python model files.
2. Finalize Supabase schema for raw, normalized, and derived tables.
3. Implement one end-to-end daily sync job for a limited ticker set.
4. Generate one canonical `ticker_card_snapshot`.
5. Build the frontend search + card UI against that snapshot shape.
6. Add job logging, partial-failure handling, and freshness indicators.

## 15. Definition of Done for the First Usable Version

The first usable version is complete when:

- a scheduled job runs automatically every day
- fresh upstream market/news data lands in Supabase
- Python model logic produces derived labels and summary fields
- the website search loads the newest ticker card from Supabase
- the UI shows when the data was last refreshed
- failures do not cause fake values or broken pages
