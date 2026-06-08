const { ensureAnalysis, freshnessState, json, missingEnv, stripSuffix, supabase } = require("./_quant-shared");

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

exports.handler = async function(event) {
  if (missingEnv()) {
    return json(500, { error: "Missing SUPABASE env for quant analyse" });
  }
  try {
    const params = new URLSearchParams(event.queryStringParameters || {});
    const ticker = stripSuffix(params.get("ticker"));
    if (!ticker) return json(400, { error: "missing ticker" });

    const [analysis, snapshot] = await Promise.all([
      ensureAnalysis(ticker),
      getTickerSnapshot(ticker),
    ]);

    return json(200, {
      ticker,
      analysis: analysis.payload,
      snapshot,
      freshness: {
        analysis: freshnessState(analysis.fetchedAt || null, 24, 72),
        snapshot: snapshot?.freshness || freshnessState(null),
      },
      partialData: Boolean(snapshot?.partialData),
      missingSources: snapshot?.missingSources || [],
    }, "public, max-age=30, s-maxage=30");
  } catch (error) {
    console.error("quant-analyse error:", error);
    return json(500, { error: error.message || "quant-analyse failed" });
  }
};
