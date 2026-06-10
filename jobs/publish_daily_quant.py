#!/usr/bin/env python3
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(ROOT / "models"))

from market_state import market_state, from_eodhd  # noqa: E402


DEFAULT_TICKERS = [
    "NVDA", "MSFT", "GOOGL", "AMZN", "META",
    "AMD", "AVGO", "TSM", "ASML", "PLTR",
]
PRAAMS_URL = "https://eodhd.com/api/mp/praams/analyse/equity/ticker/{ticker}"


def now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _as_dict(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return {}
        try:
            parsed = json.loads(text)
        except Exception:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _nested_text(value, *keys):
    cur = value
    for key in keys:
        cur = _as_dict(cur).get(key)
        if cur is None:
            return ""
    return cur if isinstance(cur, str) else ""


def env(name, default=None):
    value = os.environ.get(name, default)
    if value in (None, ""):
        raise RuntimeError(f"Missing environment variable: {name}")
    return value


class SupabaseRest:
    def __init__(self):
        self.base = env("SUPABASE_URL").rstrip("/")
        self.key = env("SUPABASE_SERVICE_ROLE_KEY")
        self.session = requests.Session()
        self.session.headers.update({
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
        })

    def select(self, table, params=None):
        res = self.session.get(f"{self.base}/rest/v1/{table}", params=params or {}, timeout=60)
        res.raise_for_status()
        return res.json()

    def insert(self, table, rows, prefer="return=representation"):
        headers = {"Prefer": prefer}
        res = self.session.post(f"{self.base}/rest/v1/{table}", headers=headers, json=rows, timeout=60)
        res.raise_for_status()
        if not res.text.strip():
            return []
        return res.json()

    def upsert(self, table, rows, on_conflict):
        headers = {
            "Prefer": "resolution=merge-duplicates,return=representation",
        }
        params = {"on_conflict": on_conflict}
        res = self.session.post(f"{self.base}/rest/v1/{table}", params=params, headers=headers, json=rows, timeout=60)
        res.raise_for_status()
        if not res.text.strip():
            return []
        return res.json()

    def update(self, table, params, payload):
        res = self.session.patch(f"{self.base}/rest/v1/{table}", params=params, json=payload, timeout=60)
        res.raise_for_status()
        if not res.text.strip():
            return []
        return res.json()


def ticker_list():
    raw = os.environ.get("JACKAL_TICKERS", "")
    if not raw.strip():
        return DEFAULT_TICKERS
    return [item.strip().upper().replace(".US", "") for item in raw.split(",") if item.strip()]


def tone_label(value):
    if value is None:
        return "缺失"
    if value >= 0.08:
        return "偏正面"
    if value <= -0.08:
        return "偏负面"
    return "喜忧参半"


def freshness_state(updated_at, warn_hours=24, stale_hours=48):
    if not updated_at:
        return {"updatedAt": None, "status": "missing", "label": "缺失", "ageHours": None}
    raw = updated_at.replace("Z", "+00:00")
    updated = datetime.fromisoformat(raw)
    if updated.tzinfo is None:
        updated = updated.replace(tzinfo=timezone.utc)
    age_hours = max(0.0, (datetime.now(timezone.utc) - updated).total_seconds() / 3600.0)
    if age_hours >= stale_hours:
        status = "stale"
        label = "已过期"
    elif age_hours >= warn_hours:
        status = "aging"
        label = "待刷新"
    else:
        status = "fresh"
        label = "最新"
    return {
        "updatedAt": updated_at,
        "status": status,
        "label": label,
        "ageHours": round(age_hours, 2),
    }


def strip_to_descriptive(ticker, payload):
    payload = _as_dict(payload)

    # Some older caches / fallback payloads are already in the descriptive shape.
    if payload.get("scores") and payload.get("ticker") and "item" not in payload:
        price_target = _as_dict(payload.get("priceTarget"))
        return {
            "ticker": str(payload.get("ticker") or ticker).replace(".US", ""),
            "name": payload.get("name"),
            "ratio": payload.get("ratio"),
            "scores": _as_dict(payload.get("scores")),
            "priceTarget": {
                "average": price_target.get("average", price_target.get("avg")),
                "min": price_target.get("min"),
                "max": price_target.get("max"),
                "currency": price_target.get("currency") or payload.get("currency"),
            },
            "readings": _as_dict(payload.get("readings")),
            "company": payload.get("company"),
            "fetchedAt": payload.get("fetchedAt") or payload.get("asOf") or now_iso(),
        }

    item = _as_dict(payload.get("item"))
    asset = _as_dict(item.get("asset"))
    scores = _as_dict(item.get("scores"))
    analyst_view = _as_dict(item.get("analystView"))
    price_target = _as_dict(analyst_view.get("priceTarget"))

    if not scores and not asset and not analyst_view:
        preview = json.dumps(payload, ensure_ascii=False)[:400]
        raise ValueError(f"unexpected PRAAMS payload shape for {ticker}: {preview}")

    return {
        "ticker": (asset.get("ticker") or ticker).replace(".US", ""),
        "name": asset.get("name"),
        "ratio": asset.get("ratio"),
        "scores": scores,
        "priceTarget": {
            "average": price_target.get("average"),
            "min": price_target.get("min"),
            "max": price_target.get("max"),
            "currency": analyst_view.get("currency"),
        },
        "readings": {
            "valuation": _nested_text(item.get("valuation"), "descriptionShort", "short"),
            "performance": _nested_text(item.get("performance"), "description", "short"),
            "profitability": _nested_text(item.get("profitability"), "description", "short"),
            "growthMom": _nested_text(item.get("growthMomentum"), "description", "short"),
            "dividends": _nested_text(item.get("dividend"), "description", "short"),
            "analystView": _nested_text(analyst_view.get("description"), "short") or (
                analyst_view.get("description") if isinstance(analyst_view.get("description"), str) else ""
            ),
        },
        "fetchedAt": now_iso(),
    }


def fetch_praams(ticker):
    api_key = env("EODHD_API_KEY")
    params = {"api_token": api_key, "fmt": "json"}
    res = requests.get(PRAAMS_URL.format(ticker=ticker), params=params, timeout=60)
    res.raise_for_status()
    try:
        payload = res.json()
    except Exception as exc:
        snippet = res.text[:400]
        raise ValueError(f"invalid PRAAMS JSON for {ticker}: {snippet}") from exc
    return strip_to_descriptive(ticker, payload)


def run_record(sb, model_name, cadence):
    payload = [{"model_name": model_name, "cadence": cadence, "status": "running", "details": {}}]
    rows = sb.insert("model_runs", payload)
    return rows[0]["id"]


def finish_record(sb, run_id, status, details):
    sb.update(
        "model_runs",
        {"id": f"eq.{run_id}"},
        {"status": status, "finished_at": now_iso(), "details": details},
    )


def latest_rows(rows, date_key):
    if not rows:
        return [], None
    latest = max(row.get(date_key) for row in rows if row.get(date_key))
    return [row for row in rows if row.get(date_key) == latest], latest


def fetch_news_state(sb):
    news_rows = sb.select(
        "news_daily",
        {
            "select": "symbol,published_at,title,link,sentiment,pulled_date",
            "order": "published_at.desc",
            "limit": "500",
        },
    )
    hot_rows = sb.select(
        "news_hot",
        {
            "select": "symbol,article_count,rank,pulled_date",
            "order": "pulled_date.desc,rank.asc",
            "limit": "200",
        },
    )
    recent_news, news_date = latest_rows(news_rows, "pulled_date")
    hot, hot_date = latest_rows(hot_rows, "pulled_date")

    tone_by_ticker = defaultdict(list)
    articles_by_ticker = defaultdict(list)
    for row in recent_news:
        ticker = (row.get("symbol") or "").replace(".US", "").upper()
        sentiment = row.get("sentiment") or {}
        pos = float(sentiment.get("pos") or 0.0)
        neg = float(sentiment.get("neg") or 0.0)
        tone_by_ticker[ticker].append(pos - neg)
        articles_by_ticker[ticker].append({
            "publishedAt": row.get("published_at"),
            "title": row.get("title"),
            "link": row.get("link"),
            "tone": tone_label(pos - neg),
        })

    tone_summary = {
        ticker: round(sum(values) / len(values), 4)
        for ticker, values in tone_by_ticker.items() if values
    }
    hot_map = {
        (row.get("symbol") or "").replace(".US", "").upper(): {
            "articleCount": row.get("article_count"),
            "rank": row.get("rank"),
            "pulledDate": row.get("pulled_date"),
        }
        for row in hot
    }
    return {
        "tone_by_ticker": tone_summary,
        "articles_by_ticker": {ticker: values[:3] for ticker, values in articles_by_ticker.items()},
        "hot_map": hot_map,
        "news_updated_at": max((row.get("published_at") for row in recent_news if row.get("published_at")), default=None),
        "news_pulled_date": news_date or hot_date,
    }


def fetch_latest_betas(sb):
    rows = sb.select(
        "factor_beta_snapshots",
        {
            "select": "vintage,as_of,payload,created_at",
            "order": "as_of.desc",
            "limit": "1",
        },
    )
    if not rows:
        return None
    row = rows[0]
    payload = row.get("payload") or {}
    return {
        "vintage": row.get("vintage"),
        "asOf": row.get("as_of"),
        "createdAt": row.get("created_at"),
        "betas": (payload.get("betas") or {}),
    }


def build_summary(ticker, price, praams, tone_value, market_state_payload):
    parts = []
    name = (praams or {}).get("name") or ticker
    change_pct = price.get("changePct")
    if change_pct is not None:
        direction = "回落" if change_pct < 0 else "走强"
        parts.append(f"{name} 当日 {direction} {abs(change_pct):.2f}%")
    ratio = (praams or {}).get("ratio")
    if ratio is not None:
        if ratio >= 6:
            parts.append("PRAAMS 回报/风险比偏强")
        elif ratio <= 3:
            parts.append("PRAAMS 回报/风险比偏弱")
        else:
            parts.append("PRAAMS 显示回报与风险大致均衡")
    if tone_value is not None:
        parts.append(f"媒体语气 {tone_label(tone_value)}")
    regime = (((market_state_payload or {}).get("composite") or {}).get("regime"))
    if regime:
        parts.append(f"板块状态 {regime}")
    return "，".join(parts[:4]) if parts else f"{ticker} 暂无足够数据。"


def build_snapshot_rows(tickers, close_df, volume_df, praams_map, news_state, beta_state, market_payload, market_freshness):
    rows = []
    updated_at = now_iso()
    for ticker in tickers:
        latest_close = float(close_df[ticker].dropna().iloc[-1]) if ticker in close_df.columns else None
        prev_close = float(close_df[ticker].dropna().iloc[-2]) if ticker in close_df.columns and len(close_df[ticker].dropna()) >= 2 else None
        latest_volume = float(volume_df[ticker].dropna().iloc[-1]) if ticker in volume_df.columns and not volume_df[ticker].dropna().empty else None
        change_pct = None
        if latest_close is not None and prev_close not in (None, 0):
            change_pct = ((latest_close / prev_close) - 1.0) * 100.0

        tone_value = news_state["tone_by_ticker"].get(ticker)
        praams = praams_map.get(ticker)
        beta_row = (beta_state or {}).get("betas", {}).get(ticker)
        hot_row = news_state["hot_map"].get(ticker)
        articles = news_state["articles_by_ticker"].get(ticker, [])
        market_composite = (market_payload or {}).get("composite") or {}
        divergence = (market_payload or {}).get("divergence") or {}

        source_status = {
            "price": freshness_state(updated_at, 24, 72),
            "news": freshness_state(news_state.get("news_updated_at") or news_state.get("news_pulled_date"), 18, 42),
            "praams": freshness_state((praams or {}).get("fetchedAt"), 24, 72),
            "betas": freshness_state((beta_state or {}).get("createdAt"), 24 * 31, 24 * 62),
            "marketState": market_freshness,
        }
        missing = [key for key, state in source_status.items() if state["status"] == "missing"]
        partial = bool(missing)
        overall_status = "fresh"
        if any(state["status"] == "stale" for state in source_status.values()):
            overall_status = "stale"
        elif any(state["status"] == "aging" for state in source_status.values()):
            overall_status = "aging"
        elif any(state["status"] == "missing" for state in source_status.values()):
            overall_status = "partial"

        snapshot = {
            "ticker": ticker,
            "name": (praams or {}).get("name") or ticker,
            "summary": build_summary(ticker, {"changePct": change_pct}, praams, tone_value, market_payload),
            "price": {
                "close": round(latest_close, 4) if latest_close is not None else None,
                "previousClose": round(prev_close, 4) if prev_close is not None else None,
                "changePct": round(change_pct, 3) if change_pct is not None else None,
                "volume": int(latest_volume) if latest_volume is not None else None,
            },
            "xray": {
                "ratio": (praams or {}).get("ratio"),
                "scores": (praams or {}).get("scores") or {},
                "readings": (praams or {}).get("readings") or {},
                "priceTarget": (praams or {}).get("priceTarget") or {},
            },
            "news": {
                "heat": hot_row,
                "tone": {
                    "value": tone_value,
                    "label": tone_label(tone_value),
                },
                "items": articles,
            },
            "marketState": {
                "regime": market_composite.get("regime"),
                "stress": market_composite.get("stress"),
                "divergence": divergence,
            },
            "betas": {
                "vintage": (beta_state or {}).get("vintage"),
                "asOf": (beta_state or {}).get("asOf"),
                "row": beta_row,
            },
        }

        rows.append({
            "ticker": ticker,
            "asof": (market_payload or {}).get("asof") or datetime.now(timezone.utc).date().isoformat(),
            "snapshot": snapshot,
            "freshness": {
                "updatedAt": updated_at,
                "status": overall_status,
                "label": {
                    "fresh": "最新",
                    "aging": "待刷新",
                    "stale": "已过期",
                    "partial": "部分缺失",
                }[overall_status],
            },
            "source_status": source_status,
            "missing_sources": missing,
            "partial_data": partial,
            "updated_at": updated_at,
        })
    return rows


def main():
    sb = SupabaseRest()
    tickers = ticker_list()

    run_id = run_record(sb, "daily_quant_snapshot", "daily")
    try:
        print(f"Pulling EOD history for {len(tickers)} tickers...")
        close_df, volume_df = from_eodhd(tickers, lookback_days=int(os.environ.get("JACKAL_LOOKBACK_DAYS", "120")))

        news_state = fetch_news_state(sb)
        tone = news_state["tone_by_ticker"]
        market_payload = market_state(close_df, volume_df, tone=tone if tone else None)
        market_freshness = freshness_state(now_iso(), 24, 72)

        praams_rows = []
        praams_map = {}
        for ticker in tickers:
            try:
                data = fetch_praams(ticker)
                praams_map[ticker] = data
                praams_rows.append({
                    "ticker": ticker,
                    "data": data,
                    "scores": data,
                    "fetched_at": data["fetchedAt"],
                })
            except Exception as exc:
                print(f"[warn] PRAAMS failed for {ticker}: {exc}")

        if praams_rows:
            sb.upsert("praams_cache", praams_rows, "ticker")

        market_asof = market_payload.get("asof") or datetime.now(timezone.utc).date().isoformat()
        sb.upsert("market_state_snapshots", [{
            "asof": market_asof,
            "payload": market_payload,
            "freshness": market_freshness,
            "created_at": now_iso(),
        }], "asof")

        beta_state = fetch_latest_betas(sb)
        snapshot_rows = build_snapshot_rows(tickers, close_df, volume_df, praams_map, news_state, beta_state, market_payload, market_freshness)
        sb.upsert("ticker_card_snapshots", snapshot_rows, "ticker")

        finish_record(sb, run_id, "success", {
            "tickers": tickers,
            "asof": market_asof,
            "snapshotCount": len(snapshot_rows),
            "praamsCount": len(praams_rows),
            "marketStateMode": market_payload.get("mode"),
        })
        print(json.dumps({"ok": True, "snapshots": len(snapshot_rows), "asof": market_asof}, ensure_ascii=False))
    except Exception as exc:
        finish_record(sb, run_id, "failed", {"error": str(exc)})
        raise


if __name__ == "__main__":
    main()
