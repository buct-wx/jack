const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const EODHD_API_KEY = process.env.EODHD_API_KEY || "";

function json(statusCode, body, cacheControl = "no-store") {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "Access-Control-Allow-Origin": "*",
    },
    body: JSON.stringify(body),
  };
}

function missingEnv() {
  return !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY;
}

function stripSuffix(symbol) {
  return String(symbol || "").trim().toUpperCase().replace(/\.[A-Z]+$/i, "");
}

function freshnessState(updatedAt, warnHours = 24, staleHours = 48) {
  if (!updatedAt) {
    return { updatedAt: null, ageHours: null, status: "missing", label: "缺失" };
  }
  const updated = new Date(updatedAt);
  const ageHours = Math.max(0, (Date.now() - updated.getTime()) / (1000 * 60 * 60));
  const status = ageHours >= staleHours ? "stale" : ageHours >= warnHours ? "aging" : "fresh";
  return {
    updatedAt,
    ageHours: Number(ageHours.toFixed(2)),
    status,
    label: status === "fresh" ? "最新" : status === "aging" ? "待刷新" : "已过期",
  };
}

async function supabase(path, init = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  }
  if (res.status === 204) return null;
  return await res.json();
}

async function fetchPraamsAnalyse(ticker) {
  if (!EODHD_API_KEY) throw new Error("Missing EODHD_API_KEY");
  const norm = stripSuffix(ticker);
  const url = new URL(`https://eodhd.com/api/mp/praams/analyse/equity/ticker/${norm}`);
  url.searchParams.set("api_token", EODHD_API_KEY);
  url.searchParams.set("fmt", "json");
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`EODHD ${res.status}: ${await res.text()}`);
  }
  return await res.json();
}

function stripToDescriptive(ticker, payload) {
  const item = payload?.item || {};
  const asset = item.asset || {};
  const analystView = item.analystView || {};
  const priceTarget = analystView.priceTarget || {};
  return {
    ticker: stripSuffix(asset.ticker || ticker),
    name: asset.name || null,
    ratio: typeof asset.ratio === "number" ? asset.ratio : null,
    scores: item.scores || {},
    priceTarget: {
      average: typeof priceTarget.average === "number" ? priceTarget.average : null,
      min: typeof priceTarget.min === "number" ? priceTarget.min : null,
      max: typeof priceTarget.max === "number" ? priceTarget.max : null,
      currency: analystView.currency || null,
    },
    readings: {
      valuation: item.valuation?.descriptionShort?.short || "",
      performance: item.performance?.description?.short || "",
      profitability: item.profitability?.description?.short || "",
      growthMom: item.growthMomentum?.description?.short || "",
      dividends: item.dividend?.description?.short || "",
      analystView: analystView.description?.short || "",
    },
    fetchedAt: new Date().toISOString(),
  };
}

async function getCachedAnalysis(ticker) {
  const rows = await supabase(`praams_cache?select=ticker,scores,fetched_at&ticker=eq.${encodeURIComponent(ticker)}&limit=1`);
  return rows?.[0] || null;
}

async function upsertAnalysis(ticker, descriptive) {
  await supabase("praams_cache?on_conflict=ticker", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{
      ticker,
      scores: descriptive,
      fetched_at: descriptive.fetchedAt,
    }]),
  });
}

async function ensureAnalysis(rawTicker) {
  const ticker = stripSuffix(rawTicker);
  const cached = await getCachedAnalysis(ticker);
  if (cached?.scores && cached?.fetched_at) {
    const age = Date.now() - new Date(cached.fetched_at).getTime();
    if (age < 24 * 60 * 60 * 1000) {
      return { payload: cached.scores, fetchedAt: cached.fetched_at };
    }
  }
  const descriptive = stripToDescriptive(ticker, await fetchPraamsAnalyse(ticker));
  await upsertAnalysis(ticker, descriptive);
  return { payload: descriptive, fetchedAt: descriptive.fetchedAt };
}

module.exports = {
  json,
  missingEnv,
  stripSuffix,
  freshnessState,
  supabase,
  ensureAnalysis,
};
