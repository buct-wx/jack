#!/usr/bin/env python3
"""
market_state.py — JACKAL Quant multi-factor "market-state" engine.

WHAT THIS IS
------------
A *descriptive* (not predictive, not advice) scoring engine for the AI-sector
universe. It ingests PRICE ACTION + VOLUME (+ optional news tone) over a trailing
window and produces:
  - per-factor raw values and trailing z-scores,
  - a composite STRESS score (in sigma units; higher = more risk-off),
  - a regime label (走强 / 中性 / 承压 …),
  - a narrative-vs-price DIVERGENCE flag (media tone sign vs price sign).

This replaces the front-end threshold rule (priceRead/divergence in the React app)
with an actual factor model. The front-end is meant to *read this engine's JSON
output*, not re-derive the logic.

HARD RULES
----------
- NO fabrication. Any factor whose inputs are missing is returned as None and
  EXCLUDED from the composite (weights renormalized over available factors), with
  an explicit availability flag. The data source is never invented.
- Two modes, chosen by how much history is supplied:
    * 'trailing_z'      : >= MIN_HIST trading days of close+volume -> full model,
                          including the realized-vol and volume factors.
    * 'static_reference': only a single cross-section (one day) -> the time-series
                          factors are null; a COARSE cross-sectional read is produced
                          from documented constants and clearly flagged as such.
- All weights, orientations and thresholds are explicit and live in CONFIG below.

DATA
----
Live: EODHD EOD API (daily close+volume), the same vendor regress.py uses
(set EODHD_API_KEY). Offline: pass a close panel + volume panel (DataFrames or CSVs).

Returns are log returns. Z-scores standardize the LATEST value of a daily statistic
against the trailing distribution of that same statistic (no look-ahead).
"""

from __future__ import annotations
import json, math, sys, os
import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------- CONFIG
MIN_HIST = 20          # trading days required for trailing_z mode
VOL_FAST = 5           # realized-vol fast window (days)
MOM_WINDOW = 20        # momentum lookback (days)
SEVERE_DOWN = -0.05    # single-name "severe down" threshold (-5%)
WINSOR = 3.0           # winsorize z-scores at +/- this many sigma
CORE = ("NVDA", "AVGO", "AMD")   # bellwether names for the severe-core override

# Composite weights (trailing_z mode). Oriented so each contributes to STRESS (+ = risk-off).
WEIGHTS = {
    "ret":        0.30,   # contribution = -ret_z      (down move => stress)
    "breadth":    0.20,   # contribution = +breadth_z  (more names down => stress)
    "severe":     0.15,   # contribution = +severe_z   (more -5% names => stress)
    "vol_exp":    0.15,   # contribution = +vol_exp_z  (vol expansion => stress)
    "vol_weak":   0.10,   # contribution = volume_z * (down? +1 : -1)  (distribution vs accumulation)
    "mom":        0.10,   # contribution = -mom_z       (negative momentum => stress)
}
# Static-reference weights (single cross-section only). Documented coarse scales.
STATIC_WEIGHTS = {"ret": 0.45, "breadth": 0.30, "severe": 0.25}
STATIC_SCALE = {"ret_pct_per_unit": 1.5, "breadth_per_unit": 0.25, "severe_per_unit": 0.25}

REGIME_BANDS = [   # (lower_bound_inclusive, label)  evaluated high->low
    (1.0,  "承压 (risk-off)"),
    (0.4,  "偏承压"),
    (-0.4, "中性"),
    (-1.0, "偏走强"),
    (-99., "走强 (risk-on)"),
]

# ----------------------------------------------------------------------------- helpers
def _winsor(x, k=WINSOR):
    if x is None or not np.isfinite(x):
        return None
    return float(max(-k, min(k, x)))

def _z_latest(series: pd.Series):
    """z-score of the latest value vs the trailing distribution (excludes latest from stats? no:
    standard practice uses full window incl latest; we use full window mean/std)."""
    s = series.dropna()
    if len(s) < MIN_HIST:
        return None
    mu, sd = s.iloc[:-1].mean(), s.iloc[:-1].std(ddof=1)   # reference = history before latest
    if sd is None or not np.isfinite(sd) or sd == 0:
        return None
    return _winsor((s.iloc[-1] - mu) / sd)

def log_returns(close: pd.DataFrame) -> pd.DataFrame:
    return np.log(close / close.shift(1))

# ----------------------------------------------------------------------------- factor computation
def compute_factors(close: pd.DataFrame, volume: pd.DataFrame | None, tone: dict | None = None):
    """close, volume: DataFrames indexed by date (ascending), columns=tickers.
    tone: optional {ticker: media_tone_value in [-1,1]} (latest)."""
    out = {"mode": None, "asof": str(close.index[-1].date()) if len(close) else None,
           "n_days": int(len(close)), "n_names": int(close.shape[1]), "factors": {}, "availability": {}}
    rets = log_returns(close)
    last = rets.iloc[-1].dropna()                       # latest cross-section of returns
    if last.empty:
        raise ValueError("no returns on latest date")

    # --- cross-sectional raw (always computable from >=1 day) ---
    breadth_down = float((last < 0).mean())
    severe_frac  = float((last <= SEVERE_DOWN).mean())
    xs_median    = float(last.median())
    xs_disp      = float(last.std(ddof=1)) if last.size > 1 else None
    core_ret     = {c: (float(last[c]) if c in last.index else None) for c in CORE}
    out["factors"]["cross_section"] = {
        "breadth_down": round(breadth_down, 3),
        "severe_down_frac": round(severe_frac, 3),
        "xs_median_ret": round(xs_median, 4),
        "xs_dispersion": (round(xs_disp, 4) if xs_disp is not None else None),
        "core_returns": {k: (round(v, 4) if v is not None else None) for k, v in core_ret.items()},
    }

    enough = len(close) >= MIN_HIST
    out["mode"] = "trailing_z" if enough else "static_reference"

    # daily statistic series (for trailing z)
    daily_breadth = (rets < 0).mean(axis=1)
    daily_severe  = (rets <= SEVERE_DOWN).mean(axis=1)
    daily_median  = rets.median(axis=1)

    if enough:
        ret_z     = _z_latest(daily_median)
        breadth_z = _z_latest(daily_breadth)
        severe_z  = _z_latest(daily_severe)

        # realized vol expansion: fast realized vol vs its own trailing series
        rv_fast = daily_median.rolling(VOL_FAST).std(ddof=1)
        vol_exp_z = _z_latest(rv_fast)

        # volume: aggregate log-volume vs trailing
        if volume is not None and volume.shape[1] > 0:
            agg_logvol = np.log(volume.sum(axis=1).replace(0, np.nan))
            volume_z = _z_latest(agg_logvol)
        else:
            volume_z = None

        # momentum: trailing cumulative return series, z of latest
        cum = rets.sum(axis=1).rolling(MOM_WINDOW).sum() / max(1, close.shape[1])
        mom_z = _z_latest(cum)

        out["factors"]["timeseries"] = {
            "ret_z": ret_z, "breadth_z": breadth_z, "severe_z": severe_z,
            "vol_exp_z": vol_exp_z, "volume_z": volume_z, "mom_z": mom_z,
        }
        out["availability"] = {
            "ret_z": ret_z is not None, "breadth_z": breadth_z is not None,
            "severe_z": severe_z is not None, "vol_exp_z": vol_exp_z is not None,
            "volume_z": volume_z is not None, "mom_z": mom_z is not None,
        }
    else:
        out["factors"]["timeseries"] = {k: None for k in
            ["ret_z", "breadth_z", "severe_z", "vol_exp_z", "volume_z", "mom_z"]}
        out["availability"] = {k: False for k in out["factors"]["timeseries"]}
        out["availability"]["note"] = ("single cross-section only; time-series factors "
                                        "(vol, volume, momentum) require an EODHD EOD history feed")

    # --- divergence (media tone vs price), independent of the stress composite ---
    out["divergence"] = _divergence(tone, xs_median)
    return out


def _divergence(tone: dict | None, xs_median: float):
    if not tone:
        return {"available": False, "note": "no media-tone input"}
    vals = [v for v in tone.values() if v is not None]
    if not vals:
        return {"available": False, "note": "empty media-tone input"}
    tone_mean = float(np.mean(vals))
    tone_sign = 1 if tone_mean > 0.02 else (-1 if tone_mean < -0.02 else 0)
    price_sign = 1 if xs_median > 0.001 else (-1 if xs_median < -0.001 else 0)
    if tone_sign > 0 and price_sign < 0:
        label = "叙事与价格背离：媒体语气偏正，价格下跌"
    elif tone_sign < 0 and price_sign < 0:
        label = "负面叙事与价格共振"
    elif tone_sign > 0 and price_sign > 0:
        label = "叙事与价格一致（偏强）"
    elif tone_sign < 0 and price_sign > 0:
        label = "坏消息被消化，价格反弹"
    else:
        label = "无明显方向"
    return {"available": True, "tone_mean": round(tone_mean, 4),
            "tone_sign": tone_sign, "price_sign": price_sign, "label": label,
            "diverging": bool(tone_sign * price_sign < 0)}


# ----------------------------------------------------------------------------- composite + regime
def composite(factors: dict):
    mode = factors["mode"]
    if mode == "trailing_z":
        ts = factors["factors"]["timeseries"]
        xs_med = factors["factors"]["cross_section"]["xs_median_ret"]
        contrib = {}
        if ts["ret_z"]     is not None: contrib["ret"]     = -ts["ret_z"]
        if ts["breadth_z"] is not None: contrib["breadth"] = +ts["breadth_z"]
        if ts["severe_z"]  is not None: contrib["severe"]  = +ts["severe_z"]
        if ts["vol_exp_z"] is not None: contrib["vol_exp"] = +ts["vol_exp_z"]
        if ts["volume_z"]  is not None: contrib["vol_weak"] = ts["volume_z"] * (1.0 if xs_med < 0 else -1.0)
        if ts["mom_z"]     is not None: contrib["mom"]     = -ts["mom_z"]
        w = {k: WEIGHTS[k] for k in contrib}
        wsum = sum(w.values())
        if wsum == 0:
            return {"method": "trailing_z", "stress": None, "regime": "数据不足",
                    "used_factors": [], "weights_renormalized": {}}
        score = sum(contrib[k] * (w[k] / wsum) for k in contrib)
    else:  # static_reference
        cs = factors["factors"]["cross_section"]
        ret_term     = -(cs["xs_median_ret"] * 100) / STATIC_SCALE["ret_pct_per_unit"]
        breadth_term = (cs["breadth_down"] - 0.5) / STATIC_SCALE["breadth_per_unit"]
        severe_term  = (cs["severe_down_frac"]) / STATIC_SCALE["severe_per_unit"]
        terms = {"ret": ret_term, "breadth": breadth_term, "severe": severe_term}
        contrib = {k: _winsor(v) for k, v in terms.items()}
        wsum = sum(STATIC_WEIGHTS.values())
        score = sum(contrib[k] * (STATIC_WEIGHTS[k] / wsum) for k in contrib)
        w = STATIC_WEIGHTS

    regime = next(lbl for lb, lbl in REGIME_BANDS if score >= lb)
    return {"method": mode, "stress": round(float(score), 3), "regime": regime,
            "used_factors": list(contrib.keys()),
            "factor_contributions": {k: round(float(v), 3) for k, v in contrib.items()},
            "weights_renormalized": {k: round(w[k] / sum(w[c] for c in contrib), 3) for k in contrib}}


def market_state(close: pd.DataFrame, volume: pd.DataFrame | None = None, tone: dict | None = None):
    f = compute_factors(close, volume, tone)
    f["composite"] = composite(f)
    f["disclaimer"] = ("描述性指标，非预测、非投资建议。STRESS 为多因子合成的相对状态分（sigma），"
                       "正=偏 risk-off。背离单独评估。")
    return f


# ----------------------------------------------------------------------------- IO: live + offline
def from_eodhd(tickers, lookback_days=120, api_key=None):
    """Pull daily close+volume from EODHD EOD API (same vendor as regress.py)."""
    import urllib.request, datetime as dt
    api_key = api_key or os.environ.get("EODHD_API_KEY")
    if not api_key:
        raise RuntimeError("EODHD_API_KEY not set; cannot pull live data")
    start = (dt.date.today() - dt.timedelta(days=int(lookback_days * 1.7))).isoformat()
    closes, vols = {}, {}
    for t in tickers:
        sym = t if "." in t else f"{t}.US"
        url = (f"https://eodhd.com/api/eod/{sym}?from={start}&period=d&fmt=json&api_token={api_key}")
        with urllib.request.urlopen(url, timeout=30) as r:
            rows = json.load(r)
        s = pd.Series({row["date"]: row["adjusted_close"] for row in rows})
        v = pd.Series({row["date"]: row["volume"] for row in rows})
        closes[t.replace(".US", "")] = s; vols[t.replace(".US", "")] = v
    close = pd.DataFrame(closes); close.index = pd.to_datetime(close.index); close = close.sort_index()
    volume = pd.DataFrame(vols); volume.index = pd.to_datetime(volume.index); volume = volume.sort_index()
    return close.tail(lookback_days), volume.tail(lookback_days)


def cross_section_from_changes(change_p: dict, volume: dict | None = None, asof="today"):
    """Build a SINGLE-DAY panel from a snapshot of percent-changes (e.g., EODHD realtime).
    change_p: {ticker: pct_change}. Produces 2-row close panel (prevClose=100 -> close) so that
    log-return == the given pct change; triggers static_reference mode (no real history)."""
    idx = pd.to_datetime([pd.Timestamp("2000-01-01"), pd.Timestamp(pd.Timestamp.today().date()) if asof=="today" else pd.Timestamp(asof)])
    closes = {}
    for t, p in change_p.items():
        prev = 100.0
        closes[t] = [prev, prev * math.exp(p / 100.0)]
    close = pd.DataFrame(closes, index=idx)
    vol = None
    if volume:
        vol = pd.DataFrame({t: [np.nan, volume.get(t, np.nan)] for t in change_p}, index=idx)
    return close, vol


# ----------------------------------------------------------------------------- selftest
def _synthetic(scenario, n=80, names=8, seed=0):
    rng = np.random.default_rng(seed)
    cols = ["NVDA", "AVGO", "AMD", "MSFT", "GOOGL", "AMZN", "META", "TSM"][:names]
    base = rng.normal(0.0005, 0.012, size=(n, len(cols)))     # calm history
    vol = rng.lognormal(mean=16, sigma=0.25, size=(n, len(cols)))
    if scenario == "crash":      # last day: broad, severe, high-vol, volume spike
        base[-1, :] = rng.normal(-0.07, 0.01, size=len(cols))
        vol[-1, :] *= 3.0
    elif scenario == "calm_up":
        base[-1, :] = rng.normal(0.006, 0.004, size=len(cols))
    elif scenario == "diverge":  # price down moderately
        base[-1, :] = rng.normal(-0.04, 0.01, size=len(cols))
        vol[-1, :] *= 2.0
    close = pd.DataFrame(100 * np.exp(np.cumsum(base, axis=0)), columns=cols,
                         index=pd.bdate_range("2026-01-01", periods=n))
    volume = pd.DataFrame(vol, columns=cols, index=close.index)
    return close, volume


def selftest():
    ok = True
    print("== market_state selftest ==")

    # 1) crash day -> 承压 / risk-off, volume factor present
    c, v = _synthetic("crash", seed=1)
    s = market_state(c, v, tone={k: 0.06 for k in c.columns})   # tone positive while price crashes
    comp = s["composite"]
    print(f"[crash]   mode={s['mode']} stress={comp['stress']} regime={comp['regime']} "
          f"vol_factor={'volume_z' in s['availability'] and s['availability']['volume_z']} "
          f"divergence={s['divergence']['label']}")
    ok &= (comp["method"] == "trailing_z")
    ok &= (comp["stress"] is not None and comp["stress"] >= 0.8)          # clearly risk-off
    ok &= ("vol_weak" in comp["used_factors"])                            # volume factor actually used
    ok &= (s["divergence"]["diverging"] is True)                          # tone+ vs price- => divergence

    # 2) calm up day -> not risk-off
    c, v = _synthetic("calm_up", seed=2)
    s = market_state(c, v, tone={k: 0.05 for k in c.columns})
    comp = s["composite"]
    print(f"[calm_up] mode={s['mode']} stress={comp['stress']} regime={comp['regime']} "
          f"divergence={s['divergence']['label']}")
    ok &= (comp["stress"] is not None and comp["stress"] <= 0.4)
    ok &= (s["divergence"]["diverging"] is False)

    # 3) volume factor genuinely moves the score (ablation)
    c, v = _synthetic("diverge", seed=3)
    s_full = market_state(c, v, tone={k: 0.06 for k in c.columns})
    s_novol = market_state(c, None, tone={k: 0.06 for k in c.columns})
    dv = s_full["composite"]["stress"] - s_novol["composite"]["stress"]
    print(f"[ablation] with-volume={s_full['composite']['stress']} "
          f"no-volume={s_novol['composite']['stress']} delta={round(dv,3)} "
          f"(volume spike on a down day should raise stress)")
    ok &= (dv > 0)                                                        # volume spike on down day -> more stress
    ok &= (s_novol["availability"]["volume_z"] is False)

    # 4) single cross-section -> static_reference, time-series null, no fabrication
    close1, vol1 = cross_section_from_changes(
        {"NVDA": -6.2, "AVGO": -7.9, "AMD": -10.9, "MSFT": -2.7, "GOOGL": -1.0,
         "AMZN": -3.1, "META": -5.5, "TSM": -6.7})
    s = market_state(close1, vol1, tone={"x": 0.06})
    comp = s["composite"]
    print(f"[xsect]   mode={s['mode']} stress={comp['stress']} regime={comp['regime']} "
          f"vol_z={s['factors']['timeseries']['volume_z']} (must be None)")
    ok &= (s["mode"] == "static_reference")
    ok &= (s["factors"]["timeseries"]["volume_z"] is None)                # not fabricated
    ok &= (comp["stress"] is not None and comp["stress"] >= 0.8)          # broad -6% day reads risk-off

    print("RESULT:", "PASS" if ok else "FAIL")
    return ok


# ----------------------------------------------------------------------------- CLI
if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(0 if selftest() else 1)
    if "--snapshot" in sys.argv:
        # demo: run on the real 2026-06-08 AI snapshot (cross-section only)
        i = sys.argv.index("--snapshot")
        path = sys.argv[i + 1]
        snap = json.load(open(path))
        chg = {k.replace(".US", ""): v["change_p"] for k, v in snap.items()}
        vol = {k.replace(".US", ""): v.get("volume") for k, v in snap.items()}
        close, volume = cross_section_from_changes(chg, vol, asof="2026-06-08")
        # media tone from sentiments not passed here; divergence left unavailable unless given
        print(json.dumps(market_state(close, volume), ensure_ascii=False, indent=2))
        sys.exit(0)
    print(__doc__)
    print("usage: python market_state.py --selftest | --snapshot realtime_price_raw_by_ticker.json")
