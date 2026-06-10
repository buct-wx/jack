import { createServiceClient, freshnessState, json, stripSuffix, todayUtc } from "../_shared/helpers.ts";
import { fetchPraamsAnalyse, stripToDescriptive } from "../_shared/praams.ts";

async function analyseTicker(sb: ReturnType<typeof createServiceClient>, rawTicker: string) {
  const ticker = stripSuffix(rawTicker);
  const { data: cached } = await sb
    .from("praams_cache")
    .select("ticker,scores,fetched_at")
    .eq("ticker", ticker)
    .maybeSingle();

  if (cached?.scores && cached?.fetched_at) {
    const age = Date.now() - new Date(cached.fetched_at).getTime();
    if (age < 24 * 60 * 60 * 1000) {
      return { payload: cached.scores, fetchedAt: cached.fetched_at };
    }
  }

  const descriptive = stripToDescriptive(ticker, await fetchPraamsAnalyse(ticker));
  await sb.from("praams_cache").upsert(
    { ticker, data: descriptive, scores: descriptive, fetched_at: new Date().toISOString() },
    { onConflict: "ticker" },
  );
  return { payload: descriptive, fetchedAt: descriptive.fetchedAt };
}

async function getLatestMarketState(sb: ReturnType<typeof createServiceClient>) {
  const { data, error } = await sb
    .from("market_state_snapshots")
    .select("asof,payload,freshness,created_at")
    .order("asof", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    asof: data.asof,
    ...data.payload,
    freshness: data.freshness || freshnessState(data.created_at),
  };
}

async function getTickerSnapshot(sb: ReturnType<typeof createServiceClient>, rawTicker: string) {
  const ticker = stripSuffix(rawTicker);
  const { data, error } = await sb
    .from("ticker_card_snapshots")
    .select("ticker,asof,snapshot,freshness,source_status,missing_sources,partial_data,updated_at")
    .eq("ticker", ticker)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    ticker: data.ticker,
    asof: data.asof,
    partialData: data.partial_data,
    missingSources: data.missing_sources || [],
    freshness: data.freshness || freshnessState(data.updated_at),
    sourceStatus: data.source_status || {},
    ...data.snapshot,
  };
}

async function getNewsFeed(sb: ReturnType<typeof createServiceClient>) {
  const today = todayUtc();
  const [{ data: hot }, { data: news }, { data: latestNews }] = await Promise.all([
    sb.from("news_hot").select("rank,symbol,article_count,pulled_date").eq("pulled_date", today).order("rank", { ascending: true }),
    sb.from("news_daily").select("symbol,published_at,title,link,sentiment,pulled_date").eq("pulled_date", today).order("published_at", { ascending: false }).limit(40),
    sb.from("news_daily").select("pulled_date,published_at").order("published_at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  return {
    hot: hot || [],
    news: news || [],
    freshness: freshnessState(latestNews?.published_at || latestNews?.pulled_date || null, 12, 30),
  };
}

async function getOverview(sb: ReturnType<typeof createServiceClient>) {
  const [marketState, newsFeed, snapshots] = await Promise.all([
    getLatestMarketState(sb),
    getNewsFeed(sb),
    sb.from("ticker_card_snapshots")
      .select("ticker,asof,snapshot,freshness,source_status,missing_sources,partial_data,updated_at")
      .order("updated_at", { ascending: false })
      .limit(12),
  ]);

  const cards = (snapshots.data || []).map((row) => ({
    ticker: row.ticker,
    asof: row.asof,
    partialData: row.partial_data,
    missingSources: row.missing_sources || [],
    freshness: row.freshness || freshnessState(row.updated_at),
    sourceStatus: row.source_status || {},
    ...row.snapshot,
  }));

  return {
    marketState,
    news: newsFeed.news,
    hot: newsFeed.hot,
    cards,
    freshness: {
      marketState: marketState?.freshness || freshnessState(null),
      news: newsFeed.freshness,
      cards: freshnessState(cards[0]?.freshness?.updatedAt || null),
    },
  };
}

Deno.serve(async (req) => {
  const sb = createServiceClient();
  const url = new URL(req.url);
  const type = url.searchParams.get("type");

  if (type === "calendar") {
    const kind = url.searchParams.get("kind");
    if (!kind) return json({ error: "missing kind" }, { status: 400 });
    const { data, error } = await sb
      .from("calendar_cache")
      .select("payload,fetched_at")
      .eq("type", kind)
      .maybeSingle();
    if (error) return json({ error: error.message }, { status: 500 });
    return json({
      data: data?.payload || {},
      freshness: freshnessState(data?.fetched_at || null, 24, 72),
    });
  }

  if (type === "news") {
    return json(await getNewsFeed(sb));
  }

  if (type === "analyse") {
    const ticker = url.searchParams.get("ticker");
    if (!ticker) return json({ error: "missing ticker" }, { status: 400 });
    const analysis = await analyseTicker(sb, ticker);
    const snapshot = await getTickerSnapshot(sb, ticker);
    return json({
      ticker: stripSuffix(ticker),
      analysis: analysis.payload,
      snapshot,
      freshness: {
        analysis: freshnessState(analysis.fetchedAt || null, 24, 72),
        snapshot: snapshot?.freshness || freshnessState(null),
      },
      partialData: Boolean(snapshot?.partialData),
      missingSources: snapshot?.missingSources || [],
    });
  }

  if (type === "snapshot") {
    const ticker = url.searchParams.get("ticker");
    if (!ticker) return json({ error: "missing ticker" }, { status: 400 });
    const snapshot = await getTickerSnapshot(sb, ticker);
    if (!snapshot) return json({ error: "not found" }, { status: 404 });
    return json(snapshot);
  }

  if (type === "overview") {
    return json(await getOverview(sb));
  }

  return json({ error: "unsupported type" }, { status: 400 });
});
