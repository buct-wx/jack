import { AI_POOL, buildEodhdUrl, createServiceClient, eodhdKey, fetchJson, json, sleep, stripSuffix } from "../_shared/helpers.ts";

const TOP_N = 20;
const ARTICLES_PER = 15;
const LOOKBACK_DAYS = 2;
const KEEP_DAYS = 14;

Deno.serve(async () => {
  eodhdKey();
  const sb = createServiceClient();
  const today = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10);

  const perSymbol: { symbol: string; articles: any[] }[] = [];
  const failures: { symbol: string; error: string }[] = [];
  for (const symbol of AI_POOL) {
    try {
      const url = buildEodhdUrl("/api/news", { s: symbol, from, limit: 50 });
      const arr = await fetchJson<any[]>(url);
      perSymbol.push({ symbol, articles: Array.isArray(arr) ? arr : [] });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`pull-news failed for ${symbol}: ${message}`);
      failures.push({ symbol, error: message });
      perSymbol.push({ symbol, articles: [] });
    }
    await sleep(120);
  }

  const ranked = perSymbol
    .map((row) => ({ symbol: row.symbol, count: row.articles.length, articles: row.articles }))
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_N);

  const hotRows = ranked.map((row, index) => ({
    pulled_date: today,
    symbol: stripSuffix(row.symbol),
    code: row.symbol,
    article_count: row.count,
    rank: index + 1,
  }));
  await sb.from("news_hot").upsert(hotRows, { onConflict: "pulled_date,symbol" });

  let stored = 0;
  for (const row of ranked) {
    const symbol = stripSuffix(row.symbol);
    const rows = row.articles
      .slice(0, ARTICLES_PER)
      .filter((item: any) => item?.link)
      .map((item: any) => ({
        id: item.link,
        symbol,
        published_at: item.date ?? null,
        title: item.title ?? "",
        link: item.link,
        sentiment: item.sentiment ?? null,
        pulled_date: today,
      }));
    if (rows.length) {
      await sb.from("news_daily").upsert(rows, { onConflict: "id" });
      stored += rows.length;
    }
  }

  const cutoff = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  await sb.from("news_daily").delete().lt("pulled_date", cutoff);
  await sb.from("news_hot").delete().lt("pulled_date", cutoff);

  return json({
    ok: true,
    date: today,
    poolSize: AI_POOL.length,
    ranked: hotRows.length,
    nonEmptySymbols: ranked.filter((row) => row.count > 0).length,
    articles: stored,
    failures,
  });
});
