import { createClient } from "jsr:@supabase/supabase-js@2";

export const AI_POOL: string[] = [
  "NVDA.US","AVGO.US","AMD.US","TSM.US","ASML.US","MU.US","MRVL.US","ARM.US","QCOM.US","SMCI.US",
  "TXN.US","LRCX.US","AMAT.US","KLAC.US","ANET.US","DELL.US","CRDO.US",
  "MSFT.US","GOOGL.US","META.US","AMZN.US","ORCL.US","PLTR.US","NOW.US","CRWD.US","SNOW.US","DDOG.US","PANW.US",
  "VRT.US","CEG.US","VST.US","TLN.US","OKLO.US","GEV.US","ETN.US","PWR.US",
];

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

export function createServiceClient() {
  return createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"));
}

export function eodhdKey() {
  return requireEnv("EODHD_API_KEY");
}

export async function fetchJson<T>(url: string, init: RequestInit = {}, timeoutMs = 30000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("timeout"), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`${res.status} ${await res.text()}`);
    }
    return await res.json() as T;
  } finally {
    clearTimeout(timer);
  }
}

export function json(body: unknown, init: ResponseInit = {}) {
  return Response.json(body, {
    ...init,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(init.headers || {}),
    },
  });
}

export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export function plusDays(date: Date, days: number) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripSuffix(symbol: string) {
  return symbol.replace(/\.[A-Z]+$/i, "");
}

export function buildEodhdUrl(path: string, params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  search.set("api_token", eodhdKey());
  search.set("fmt", "json");
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  return `https://eodhd.com${path}?${search.toString()}`;
}

export function toneLabel(sentiment?: { pos?: number; neg?: number }) {
  if (!sentiment) return "neutral";
  const delta = Number(sentiment.pos || 0) - Number(sentiment.neg || 0);
  if (delta >= 0.08) return "positive";
  if (delta <= -0.08) return "negative";
  return "neutral";
}

export function freshnessState(updatedAt?: string | null, warnHours = 24, staleHours = 48) {
  if (!updatedAt) {
    return {
      updatedAt: null,
      ageHours: null,
      status: "missing",
      label: "缺失",
    };
  }
  const ageMs = Date.now() - new Date(updatedAt).getTime();
  const ageHours = Math.max(0, ageMs / (1000 * 60 * 60));
  const status = ageHours >= staleHours ? "stale" : ageHours >= warnHours ? "aging" : "fresh";
  return {
    updatedAt,
    ageHours: Number(ageHours.toFixed(2)),
    status,
    label: status === "fresh" ? "最新" : status === "aging" ? "待刷新" : "已过期",
  };
}

export function compact<T>(rows: Array<T | null | undefined>) {
  return rows.filter((row): row is T => Boolean(row));
}
