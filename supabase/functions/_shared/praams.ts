import { buildEodhdUrl, fetchJson, stripSuffix } from "./helpers.ts";

type PraamsResponse = {
  item?: {
    asset?: { ticker?: string; name?: string; ratio?: number };
    scores?: Record<string, number>;
    analystView?: {
      currency?: string;
      priceTarget?: { average?: number; min?: number; max?: number };
      description?: { short?: string; long?: string };
    };
    valuation?: { descriptionShort?: { short?: string; long?: string } };
    performance?: { description?: { short?: string; long?: string } };
    profitability?: { description?: { short?: string } };
    growthMomentum?: { description?: { short?: string } };
    dividend?: { description?: { short?: string } };
    keyFactors?: unknown;
  };
};

export type DescriptivePraams = {
  ticker: string;
  name: string | null;
  ratio: number | null;
  scores: Record<string, number>;
  priceTarget: { average: number | null; min: number | null; max: number | null; currency: string | null };
  readings: Record<string, string>;
  fetchedAt: string;
};

export async function fetchPraamsAnalyse(ticker: string): Promise<PraamsResponse> {
  const norm = stripSuffix(ticker);
  const url = buildEodhdUrl(`/api/mp/praams/analyse/equity/ticker/${norm}`, {});
  return await fetchJson<PraamsResponse>(url);
}

export function stripToDescriptive(ticker: string, payload: PraamsResponse): DescriptivePraams {
  const item = payload.item || {};
  const scores = item.scores || {};
  const analystView = item.analystView || {};
  const priceTarget = analystView.priceTarget || {};
  return {
    ticker: stripSuffix(item.asset?.ticker || ticker),
    name: item.asset?.name || null,
    ratio: typeof item.asset?.ratio === "number" ? item.asset.ratio : null,
    scores,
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
