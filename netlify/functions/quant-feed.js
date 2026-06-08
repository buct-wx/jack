const { freshnessState, json, missingEnv, stripSuffix, supabase } = require("./_quant-shared");

async function getLatestMarketState() {
  const rows = await supabase("market_state_snapshots?select=asof,payload,freshness,created_at&order=asof.desc&limit=1");
  const row = rows?.[0];
  if (!row) return null;
  return {
    asof: row.asof,
    ...row.payload,
    freshness: row.freshness || freshnessState(row.created_at),
  };
}

async function getNewsFeed() {
  const today = new Date().toISOString().slice(0, 10);
  const [hot, news, latest] = await Promise.all([
    supabase(`news_hot?select=rank,symbol,article_count,pulled_date&pulled_date=eq.${today}&order=rank.asc`),
    supabase(`news_daily?select=symbol,published_at,title,link,sentiment,pulled_date&pulled_date=eq.${today}&order=published_at.desc&limit=40`),
    supabase("news_daily?select=pulled_date,published_at&order=published_at.desc&limit=1"),
  ]);
  const latestRow = latest?.[0] || null;
  return {
    hot: hot || [],
    news: news || [],
    freshness: freshnessState(latestRow?.published_at || latestRow?.pulled_date || null, 12, 30),
  };
}

async function getTickerSnapshot(rawTicker) {
  const ticker = stripSuffix(rawTicker);
  const rows = await supabase(`ticker_card_snapshots?select=ticker,asof,snapshot,freshness,source_status,missing_sources,partial_data,updated_at&ticker=eq.${encodeURIComponent(ticker)}&limit=1`);
  const row = rows?.[0];
  if (!row) return null;
  return {
    ticker: row.ticker,
    asof: row.asof,
    partialData: row.partial_data,
    missingSources: row.missing_sources || [],
    freshness: row.freshness || freshnessState(row.updated_at),
    sourceStatus: row.source_status || {},
    ...row.snapshot,
  };
}

async function getOverview() {
  const [marketState, newsFeed, cards] = await Promise.all([
    getLatestMarketState(),
    getNewsFeed(),
    supabase("ticker_card_snapshots?select=ticker,asof,snapshot,freshness,source_status,missing_sources,partial_data,updated_at&order=updated_at.desc&limit=12"),
  ]);
  const snapshots = (cards || []).map((row) => ({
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
    cards: snapshots,
    freshness: {
      marketState: marketState?.freshness || freshnessState(null),
      news: newsFeed.freshness,
      cards: snapshots[0]?.freshness || freshnessState(null),
    },
  };
}

exports.handler = async function(event) {
  if (missingEnv()) {
    return json(500, { error: "Missing SUPABASE env for quant feed" });
  }
  try {
    const params = new URLSearchParams(event.queryStringParameters || {});
    const type = params.get("type");

    if (type === "news") {
      return json(200, await getNewsFeed(), "public, max-age=30, s-maxage=30");
    }
    if (type === "snapshot") {
      const ticker = params.get("ticker");
      if (!ticker) return json(400, { error: "missing ticker" });
      const snapshot = await getTickerSnapshot(ticker);
      if (!snapshot) return json(404, { error: "not found" });
      return json(200, snapshot, "public, max-age=30, s-maxage=30");
    }
    if (type === "overview") {
      return json(200, await getOverview(), "public, max-age=30, s-maxage=30");
    }
    return json(400, { error: "unsupported type" });
  } catch (error) {
    console.error("quant-feed error:", error);
    return json(500, { error: error.message || "quant-feed failed" });
  }
};
