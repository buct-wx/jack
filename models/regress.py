#!/usr/bin/env python3
"""
regress.py  —  JACKAL 量化 · monthly factor-beta engine
=======================================================
Computes, for every ticker in the universe, its sensitivity (beta) to 3
orthogonal macro factors, then ships a stamped JSON table for the website's
KV store. Runs once a month (GitHub Action / any scheduler). NOT per reader.

Pipeline
--------
1. Universe   : curated seed (megacaps + AI/科技 clusters + sector anchors + ETFs),
                optionally unioned with reader-entered tickers (--extra file).
2. Prices     : EODHD /api/eod/{T}.US -> adjusted_close (split/div corrected).
3. Factors    : FRED  real 10y yield (DFII10), HY OAS (BAMLH0A0HYM2),
                broad USD index (DTWEXBGS).  *verify USD series id, see CONFIG*
4. Transforms : weekly (Fri) non-overlapping log returns for stocks;
                weekly first-differences for factors (Δpp for yields/OAS,
                Δlog for USD).  Same transform feeds regression AND the shock,
                so units stay self-consistent per factor.
5. Estimate   : multivariate OLS  r_i = a + Σ_f β_{i,f}·Δf + ε   -> β, t, R², VIF.
6. Shrinkage  : Vasicek — pull each β toward its sector mean in proportion to
                its estimation uncertainty (raw OLS betas are poor predictors).
7. Gates      : keep if enough obs, R²≥floor, VIF≤cap, ≥1 factor |t|≥tmin;
                else flag low_confidence; fetch fail / too-short -> no_data.
8. Output     : { "AAPL": {"real":-4.1,"hy":-1.8,"usd":-0.6,"r2":0.31,
                           "n":104,"flag":"ok"}, ... } + metadata, stamped.

SECURITY: keys come from env only (EODHD_API_KEY, FRED_API_KEY). Never hard-code.
          Optional ingest: CF_INGEST_URL + CF_INGEST_TOKEN env to POST to KV worker.

Usage
-----
  EODHD_API_KEY=... FRED_API_KEY=... python regress.py --years 2.2 --out betas.json
  python regress.py --selftest          # offline math verification, no network
"""

from __future__ import annotations
import os, sys, json, time, argparse, datetime as dt
import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------
# CONFIG
# ----------------------------------------------------------------------------
FRED_SERIES = {
    "real": "DFII10",          # 10y TIPS real yield (percent)
    "hy":   "BAMLH0A0HYM2",    # ICE BofA US HY OAS (percent)
    "usd":  "DTWEXBGS",        # Nominal Broad USD Index — VERIFY id on FRED;
}                              # swap to an EODHD forex series if preferred.

# How each FRED factor's weekly change is defined (identical in regression & the
# weekly shock). 'diff'=Δlevel, 'logret'=Δlog. SPY is a price series (own return).
FACTOR_TRANSFORM = {"real": "diff", "hy": "diff", "usd": "logret"}
MARKET_TICKER  = "SPY"                       # market/risk factor, fetched from EODHD
FACTORS        = ["spy", "usd", "hy", "real"]  # 'real' is computed but RETIRED (receipt)
ACTIVE_FACTORS = ["spy", "usd", "hy"]          # used by the website read AND the gates
# Live finding (2y weekly): SPY (market/risk) dominates; USD survives as a residual
# dollar leg (real for global-revenue semis); HY confirms risk-appetite. Real-yield
# beta ≈ 0 at weekly horizon, so it is stored for transparency but NOT used in the read.

WEEK_RULE   = "W-FRI"   # weekly grid, Friday close
BETA_YEARS  = 2.0       # estimation window (~104 weekly obs)
MIN_OBS     = 60        # below this -> no_data
R2_FLOOR    = 0.10
T_MIN       = 1.5       # need >=1 factor with |t| >= T_MIN to be "ok"
VIF_CAP     = 5.0
MIN_GROUP   = 3         # sector group needs >= this many names to form a prior

EODHD_BASE = "https://eodhd.com/api/eod/{tk}?api_token={key}&fmt=json&period=d&from={frm}"
FRED_BASE  = "https://api.stlouisfed.org/fred/series/observations?series_id={sid}&api_key={key}&file_type=json&observation_start={frm}"

# ----------------------------------------------------------------------------
# SEED UNIVERSE  (self-grows from reader tickers; this is just day-one coverage)
# ticker -> GICS-ish sector group (used only to form shrinkage priors)
# ----------------------------------------------------------------------------
SECTOR = {
 # Info Tech / semis / software
 "NVDA":"Tech","AMD":"Tech","AVGO":"Tech","MU":"Tech","QCOM":"Tech","TXN":"Tech",
 "AMAT":"Tech","LRCX":"Tech","KLAC":"Tech","ADI":"Tech","MRVL":"Tech","INTC":"Tech",
 "SMCI":"Tech","ARM":"Tech","TSM":"Tech","ASML":"Tech","MSFT":"Tech","AAPL":"Tech",
 "ORCL":"Tech","CRM":"Tech","ADBE":"Tech","NOW":"Tech","CSCO":"Tech","IBM":"Tech",
 "ACN":"Tech","INTU":"Tech","PLTR":"Tech","SNOW":"Tech","DDOG":"Tech","PANW":"Tech",
 "CRWD":"Tech","ANET":"Tech","DELL":"Tech",
 # Communication services
 "GOOGL":"Comm","GOOG":"Comm","META":"Comm","NFLX":"Comm","DIS":"Comm","TMUS":"Comm",
 "VZ":"Comm","T":"Comm","CMCSA":"Comm","ROKU":"Comm","RBLX":"Comm",
 # Consumer discretionary
 "AMZN":"Disc","TSLA":"Disc","HD":"Disc","MCD":"Disc","NKE":"Disc","LOW":"Disc",
 "SBUX":"Disc","BKNG":"Disc","ABNB":"Disc","GM":"Disc","F":"Disc",
 # Consumer staples
 "WMT":"Staples","COST":"Staples","PG":"Staples","KO":"Staples","PEP":"Staples",
 "PM":"Staples","MO":"Staples","MDLZ":"Staples","CL":"Staples","KHC":"Staples",
 # Financials
 "BRK.B":"Fin","JPM":"Fin","V":"Fin","MA":"Fin","BAC":"Fin","WFC":"Fin","GS":"Fin",
 "MS":"Fin","AXP":"Fin","BLK":"Fin","SCHW":"Fin","C":"Fin","COIN":"Fin","HOOD":"Fin",
 "PYPL":"Fin","SPGI":"Fin",
 # Health care
 "LLY":"Health","UNH":"Health","JNJ":"Health","ABBV":"Health","MRK":"Health",
 "TMO":"Health","ABT":"Health","DHR":"Health","PFE":"Health","AMGN":"Health",
 "ISRG":"Health","GILD":"Health","VRTX":"Health","CRSP":"Health",
 # Industrials
 "GE":"Ind","CAT":"Ind","RTX":"Ind","HON":"Ind","UNP":"Ind","BA":"Ind","DE":"Ind",
 "LMT":"Ind","ETN":"Ind","GEV":"Ind","VRT":"Ind","PWR":"Ind","BE":"Ind",
 # Energy
 "XOM":"Energy","CVX":"Energy","COP":"Energy","SLB":"Energy","EOG":"Energy",
 "MPC":"Energy","OXY":"Energy","CCJ":"Energy",
 # Utilities (incl AI-power)
 "NEE":"Util","SO":"Util","DUK":"Util","CEG":"Util","VST":"Util","NRG":"Util",
 "OKLO":"Util","AEP":"Util",
 # Materials / Real estate
 "LIN":"Mat","SHW":"Mat","FCX":"Mat","APD":"Mat","NEM":"Mat",
 "PLD":"RE","AMT":"RE","EQIX":"RE","WELL":"RE","O":"RE",
 # ETFs (regressed as their own series; grouped together)
 "SPY":"ETF","QQQ":"ETF","VOO":"ETF","VTI":"ETF","IWM":"ETF","SMH":"ETF",
 "SOXX":"ETF","XLK":"ETF","XLF":"ETF","XLE":"ETF","DIA":"ETF",
}
SEED_UNIVERSE = list(SECTOR.keys())

def eodhd_symbol(tk: str) -> str:
    """EODHD uses '-' for share classes (BRK.B -> BRK-B) and a .US suffix."""
    return tk.replace(".", "-") + ".US"

# ----------------------------------------------------------------------------
# I/O  (network) — isolated so the math below is testable offline
# ----------------------------------------------------------------------------
def fetch_eod(tk: str, key: str, frm: str, retries: int = 3) -> pd.Series | None:
    import requests
    url = EODHD_BASE.format(tk=eodhd_symbol(tk), key=key, frm=frm)
    for a in range(retries):
        try:
            r = requests.get(url, timeout=30)
            if r.status_code != 200:
                time.sleep(1.0 * (a + 1)); continue
            rows = r.json()
            if not rows:
                return None
            df = pd.DataFrame(rows)
            df["date"] = pd.to_datetime(df["date"])
            s = pd.to_numeric(df.set_index("date")["adjusted_close"], errors="coerce").dropna()
            return s if len(s) else None
        except Exception:
            time.sleep(1.0 * (a + 1))
    return None

def fetch_fred(sid: str, key: str, frm: str, retries: int = 3) -> pd.Series | None:
    import requests
    url = FRED_BASE.format(sid=sid, key=key, frm=frm)
    for a in range(retries):
        try:
            r = requests.get(url, timeout=30)
            if r.status_code != 200:
                time.sleep(1.0 * (a + 1)); continue
            obs = r.json().get("observations", [])
            idx, val = [], []
            for o in obs:
                v = o.get("value", ".")
                if v in (".", "", None):          # FRED missing-value marker
                    continue
                idx.append(pd.to_datetime(o["date"])); val.append(float(v))
            s = pd.Series(val, index=idx).sort_index()
            return s if len(s) else None
        except Exception:
            time.sleep(1.0 * (a + 1))
    return None

# ----------------------------------------------------------------------------
# TRANSFORMS  (pure)
# ----------------------------------------------------------------------------
def weekly_logret(adj_close: pd.Series) -> pd.Series:
    """Daily adjusted close -> non-overlapping weekly (Fri) log returns."""
    w = adj_close.resample(WEEK_RULE).last().dropna()
    return np.log(w / w.shift(1)).dropna()

def weekly_factor_change(level: pd.Series, transform: str) -> pd.Series:
    w = level.resample(WEEK_RULE).last().dropna()
    if transform == "logret":
        return np.log(w / w.shift(1)).dropna()
    return w.diff().dropna()                       # 'diff' = Δlevel (pp)

def build_factor_panel(levels: dict[str, pd.Series], spy_ret: pd.Series) -> pd.DataFrame:
    cols = {f: weekly_factor_change(levels[f], FACTOR_TRANSFORM[f]) for f in ("real", "hy", "usd")}
    cols["spy"] = spy_ret                          # market factor = SPY weekly log return
    return pd.DataFrame(cols).dropna()[FACTORS]

# ----------------------------------------------------------------------------
# ESTIMATION  (pure)
# ----------------------------------------------------------------------------
def estimate(y: pd.Series, X: pd.DataFrame):
    """Multivariate OLS y ~ const + X. Returns betas, t-stats, R², VIF, se, n."""
    import statsmodels.api as sm
    df = pd.concat([y.rename("y"), X], axis=1, join="inner").dropna()
    n = len(df)
    if n < MIN_OBS:
        return None
    Xc = sm.add_constant(df[FACTORS])
    res = sm.OLS(df["y"], Xc).fit()
    betas = {f: float(res.params[f]) for f in FACTORS}
    tvals = {f: float(res.tvalues[f]) for f in FACTORS}
    se    = {f: float(res.bse[f]) for f in FACTORS}
    vif   = compute_vif(df[FACTORS])
    return {"beta": betas, "t": tvals, "se": se, "r2": float(res.rsquared),
            "vif": vif, "n": n}

def compute_vif(X: pd.DataFrame) -> dict[str, float]:
    """VIF per factor = 1/(1-R²) of regressing that factor on the others.
    Catches the collinearity that R² alone hides."""
    import statsmodels.api as sm
    out = {}
    for f in FACTORS:
        others = [c for c in FACTORS if c != f]
        r2 = sm.OLS(X[f], sm.add_constant(X[others])).fit().rsquared
        out[f] = float(1.0 / (1.0 - r2)) if r2 < 0.999999 else float("inf")
    return out

# ----------------------------------------------------------------------------
# SHRINKAGE  (Vasicek, cross-sectional, per factor per sector)  (pure)
# ----------------------------------------------------------------------------
def shrink(raw: dict[str, dict], sectors: dict[str, str]) -> dict[str, dict]:
    """β_shrunk = (1-w)·β_raw + w·prior,  w = se² / (se² + τ²_group).
    Noisy estimates (large se) pulled hard to the sector mean; tight ones trusted.
    Falls back to a global prior when a sector group is too small."""
    names = [t for t, r in raw.items() if r is not None]
    for f in FACTORS:
        # group betas
        by_group: dict[str, list[float]] = {}
        for t in names:
            by_group.setdefault(sectors.get(t, "Other"), []).append(raw[t]["beta"][f])
        global_vals = [raw[t]["beta"][f] for t in names]
        global_mu  = float(np.mean(global_vals)) if global_vals else 0.0
        global_tau2 = float(np.var(global_vals, ddof=1)) if len(global_vals) > 1 else 0.0
        for t in names:
            g = sectors.get(t, "Other")
            vals = by_group.get(g, [])
            if len(vals) >= MIN_GROUP:
                mu, tau2 = float(np.mean(vals)), float(np.var(vals, ddof=1))
            else:
                mu, tau2 = global_mu, global_tau2
            se2 = raw[t]["se"][f] ** 2
            w = se2 / (se2 + tau2) if (se2 + tau2) > 0 else 0.0
            raw[t].setdefault("beta_shrunk", {})[f] = (1 - w) * raw[t]["beta"][f] + w * mu
    return raw

# ----------------------------------------------------------------------------
# GATES  (pure)
# ----------------------------------------------------------------------------
def gate(rec: dict | None) -> str:
    if rec is None:
        return "no_data"
    if rec["n"] < MIN_OBS:
        return "no_data"
    if any(not np.isfinite(rec["vif"][f]) or rec["vif"][f] > VIF_CAP for f in ACTIVE_FACTORS):
        return "low_confidence"          # residual collinearity among active factors
    if rec["r2"] < R2_FLOOR:
        return "low_confidence"
    if max(abs(rec["t"][f]) for f in ACTIVE_FACTORS) < T_MIN:
        return "low_confidence"          # no active factor meaningfully explains it
    return "ok"

# ----------------------------------------------------------------------------
# MAIN
# ----------------------------------------------------------------------------
def run(years: float, out_path: str, extra: list[str], post: bool):
    eod_key  = os.environ.get("EODHD_API_KEY")
    fred_key = os.environ.get("FRED_API_KEY")
    if not eod_key or not fred_key:
        sys.exit("Set EODHD_API_KEY and FRED_API_KEY in the environment.")

    frm = (dt.date.today() - dt.timedelta(days=int(365 * years + 30))).isoformat()

    print("Fetching factors from FRED ...")
    levels = {}
    for f, sid in FRED_SERIES.items():
        s = fetch_fred(sid, fred_key, frm)
        if s is None:
            sys.exit(f"FRED factor {f} ({sid}) failed — aborting (no fabricated data).")
        levels[f] = s
    print(f"Fetching market factor {MARKET_TICKER} from EODHD ...")
    spy_px = fetch_eod(MARKET_TICKER, eod_key, frm)
    if spy_px is None:
        sys.exit(f"Market factor {MARKET_TICKER} failed — aborting.")
    spy_ret = weekly_logret(spy_px)
    Xpanel = build_factor_panel(levels, spy_ret)
    print(f"  factor panel: {len(Xpanel)} weekly obs, {Xpanel.index[0].date()}..{Xpanel.index[-1].date()}")

    universe = sorted(set(SEED_UNIVERSE) | set(extra))
    print(f"Regressing {len(universe)} tickers ...")
    raw: dict[str, dict] = {}
    for i, tk in enumerate(universe, 1):
        if tk == MARKET_TICKER:                    # market proxy vs itself is singular
            raw[tk] = {"beta": {"spy": 1.0, "usd": 0.0, "hy": 0.0, "real": 0.0},
                       "t":   {f: (99.0 if f == "spy" else 0.0) for f in FACTORS},
                       "se":  {f: 1e-6 for f in FACTORS},
                       "vif": {f: 1.0 for f in FACTORS}, "r2": 1.0, "n": len(Xpanel)}
        else:
            px = fetch_eod(tk, eod_key, frm)
            raw[tk] = estimate(weekly_logret(px), Xpanel) if px is not None else None
        if i % 25 == 0:
            print(f"  {i}/{len(universe)}")
        time.sleep(0.08)                  # gentle on the rate limit

    shrink(raw, SECTOR)

    table = {}
    for tk in universe:
        rec, flag = raw[tk], gate(raw[tk])
        if flag == "no_data" or rec is None:
            table[tk] = {"flag": "no_data"}
            continue
        b = rec.get("beta_shrunk", rec["beta"])
        table[tk] = {**{f: round(b[f], 4) for f in FACTORS},
                     "r2": round(rec["r2"], 3), "n": rec["n"], "flag": flag}

    payload = {
        "vintage": dt.date.today().strftime("beta_%Y-%m"),
        "as_of": dt.date.today().isoformat(),
        "window_years": years,
        "factors": FACTORS,
        "active_factors": ACTIVE_FACTORS,
        "retired_factors": ["real"],
        "market_ticker": MARKET_TICKER,
        "factor_series": FRED_SERIES,
        "factor_transform": FACTOR_TRANSFORM,
        "gates": {"min_obs": MIN_OBS, "r2_floor": R2_FLOOR, "t_min": T_MIN, "vif_cap": VIF_CAP},
        "method": "weekly multivariate OLS on SPY(market)+USD+HY(+real, retired); Vasicek shrinkage to sector mean. Read uses active_factors only.",
        "betas": table,
    }
    with open(out_path, "w") as fh:
        json.dump(payload, fh, indent=2)
    ok = sum(1 for v in table.values() if v["flag"] == "ok")
    lc = sum(1 for v in table.values() if v["flag"] == "low_confidence")
    nd = sum(1 for v in table.values() if v["flag"] == "no_data")
    print(f"Wrote {out_path}: ok={ok} low_confidence={lc} no_data={nd}")

    if post:
        ingest_url = os.environ.get("CF_INGEST_URL")
        ingest_tok = os.environ.get("CF_INGEST_TOKEN")
        if not ingest_url or not ingest_tok:
            print("  (skip POST: CF_INGEST_URL / CF_INGEST_TOKEN not set)")
        else:
            import requests
            r = requests.post(ingest_url, headers={"Authorization": f"Bearer {ingest_tok}"},
                              json=payload, timeout=30)
            print(f"  POST -> {r.status_code}")

# ----------------------------------------------------------------------------
# SELF-TEST  (offline; verifies the math recovers known betas)
# ----------------------------------------------------------------------------
def selftest():
    rng = np.random.default_rng(7)
    n = 160
    idx = pd.date_range("2023-01-06", periods=n, freq=WEEK_RULE)
    mkt  = rng.normal(0, 0.02, n)                    # market (SPY) weekly return
    real = rng.normal(0, 0.10, n)
    usd  = 0.3 * real + rng.normal(0, 0.8, n)        # mild real/usd link, as in reality
    hy   = rng.normal(0, 0.15, n)
    X = pd.DataFrame({"spy": mkt, "usd": usd, "hy": hy, "real": real}, index=idx)

    true = {"NVDA": {"spy": 2.0, "usd": -0.4, "hy": -3.0, "real": -7.0},
            "KO":   {"spy": 0.5, "usd": -0.1, "hy":  0.2, "real":  0.6}}
    raw = {}
    for tk, b in true.items():
        y = sum(b[f] * X[f] for f in FACTORS) + rng.normal(0, 0.01, n)
        raw[tk] = estimate(pd.Series(np.asarray(y), index=idx), X)

    print("=== estimate recovers known betas ===")
    ok = True
    for tk, b in true.items():
        est = raw[tk]["beta"]
        for f in FACTORS:
            err = abs(est[f] - b[f])
            tol = {"spy": 0.6, "usd": 0.3, "hy": 0.4, "real": 0.6}[f]
            flag = "OK" if err < tol else "OFF"
            if flag == "OFF": ok = False
            print(f"  {tk:5} {f:5} true {b[f]:+.2f}  est {est[f]:+.2f}  |err| {err:.2f} t={raw[tk]['t'][f]:+.1f} {flag}")
    print("  R²:", {tk: round(raw[tk]['r2'],3) for tk in true})

    print("=== shrinkage pulls a noisy estimate toward peers ===")
    sectors = {"NVDA":"Tech","KO":"Staples"}
    for k in ("AMD","AVGO","MU","QCOM"):
        sectors[k] = "Tech"
        b = {"spy": rng.normal(2.0,0.2), "usd": rng.normal(-0.5,0.1),
             "hy": rng.normal(-3,0.3), "real": rng.normal(-6,0.4)}
        y = sum(b[f] * X[f] for f in FACTORS) + rng.normal(0, 0.01, n)
        raw[k] = estimate(pd.Series(np.asarray(y), index=idx), X)
    raw["NVDA"]["se"]["real"] = 5.0   # pretend the rate beta was very uncertain
    before = raw["NVDA"]["beta"]["real"]
    shrink(raw, sectors)
    after = raw["NVDA"]["beta_shrunk"]["real"]
    peers = np.mean([raw[k]["beta"]["real"] for k in ("AMD","AVGO","MU","QCOM")])
    print(f"  NVDA real beta  raw {before:+.2f} -> shrunk {after:+.2f}  (tech peer mean {peers:+.2f})")
    moved = abs(after - peers) < abs(before - peers)
    print("  shrunk toward peers:", "OK" if moved else "OFF")

    print("=== gates ===")
    print("  NVDA:", gate(raw["NVDA"]), "| KO:", gate(raw["KO"]), "| None:", gate(None))
    print("\nSELF-TEST", "PASSED" if (ok and moved) else "FAILED")

# ----------------------------------------------------------------------------
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--years", type=float, default=BETA_YEARS)
    ap.add_argument("--out", default="betas.json")
    ap.add_argument("--extra", default="", help="path to JSON list of reader tickers")
    ap.add_argument("--post", action="store_true", help="POST result to CF_INGEST_URL")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        selftest()
    else:
        extra = []
        if a.extra and os.path.exists(a.extra):
            extra = json.load(open(a.extra))
        run(a.years, a.out, extra, a.post)
