import { createServiceClient, freshnessState, json, stripSuffix } from "../_shared/helpers.ts";
import { fetchPraamsAnalyse, stripToDescriptive } from "../_shared/praams.ts";

const MAX_AGE_MS = 24 * 60 * 60 * 1000;

Deno.serve(async (req) => {
  const sb = createServiceClient();
  const ticker = stripSuffix(new URL(req.url).searchParams.get("ticker") || "");
  if (!ticker) return json({ error: "missing ticker" }, { status: 400 });

  const [{ data: cached }, { data: snapshot }] = await Promise.all([
    sb.from("praams_cache").select("ticker,scores,fetched_at").eq("ticker", ticker).maybeSingle(),
    sb.from("ticker_card_snapshots")
      .select("ticker,asof,snapshot,freshness,source_status,missing_sources,partial_data,updated_at")
      .eq("ticker", ticker)
      .maybeSingle(),
  ]);

  let payload = cached?.scores;
  let fetchedAt = cached?.fetched_at || null;

  if (!payload || !fetchedAt || Date.now() - new Date(fetchedAt).getTime() >= MAX_AGE_MS) {
    const descriptive = stripToDescriptive(ticker, await fetchPraamsAnalyse(ticker));
    await sb.from("praams_cache").upsert(
      { ticker, data: descriptive, scores: descriptive, fetched_at: new Date().toISOString() },
      { onConflict: "ticker" },
    );
    payload = descriptive;
    fetchedAt = descriptive.fetchedAt;
  }

  return json({
    ticker,
    analysis: payload,
    snapshot: snapshot
      ? {
        ticker: snapshot.ticker,
        asof: snapshot.asof,
        partialData: snapshot.partial_data,
        missingSources: snapshot.missing_sources || [],
        freshness: snapshot.freshness || freshnessState(snapshot.updated_at),
        sourceStatus: snapshot.source_status || {},
        ...snapshot.snapshot,
      }
      : null,
    freshness: {
      analysis: freshnessState(fetchedAt, 24, 72),
      snapshot: snapshot?.freshness || freshnessState(snapshot?.updated_at || null),
    },
  });
});
