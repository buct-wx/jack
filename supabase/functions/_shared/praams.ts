import { buildEodhdUrl, fetchJson, stripSuffix } from "./helpers.ts";

type PraamsResponse = {
  ticker?: string;
  name?: string;
  ratio?: number;
  scores?: Record<string, number>;
  priceTarget?: { average?: number; avg?: number; min?: number; max?: number; currency?: string };
  readings?: Record<string, string>;
  fetchedAt?: string;
  asOf?: string;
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

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return {};
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

function nestedText(value: unknown, ...keys: string[]): string {
  let current: unknown = value;
  for (const key of keys) {
    current = asRecord(current)[key];
    if (current == null) return "";
  }
  return typeof current === "string" ? current : "";
}

export async function fetchPraamsAnalyse(ticker: string): Promise<PraamsResponse> {
  const norm = stripSuffix(ticker);
  const url = buildEodhdUrl(`/api/mp/praams/analyse/equity/ticker/${norm}`, {});
  return await fetchJson<PraamsResponse>(url);
}

export function stripToDescriptive(ticker: string, payload: PraamsResponse): DescriptivePraams {
  const root = asRecord(payload);

  if (root.scores && root.ticker && !root.item) {
    const priceTarget = asRecord(root.priceTarget);
    return {
      ticker: stripSuffix(String(root.ticker || ticker)),
      name: typeof root.name === "string" ? root.name : null,
      ratio: typeof root.ratio === "number" ? root.ratio : null,
      scores: asRecord(root.scores) as Record<string, number>,
      priceTarget: {
        average: typeof priceTarget.average === "number"
          ? priceTarget.average
          : typeof priceTarget.avg === "number"
          ? priceTarget.avg
          : null,
        min: typeof priceTarget.min === "number" ? priceTarget.min : null,
        max: typeof priceTarget.max === "number" ? priceTarget.max : null,
        currency: typeof priceTarget.currency === "string" ? priceTarget.currency : null,
      },
      readings: asRecord(root.readings) as Record<string, string>,
      fetchedAt: typeof root.fetchedAt === "string"
        ? root.fetchedAt
        : typeof root.asOf === "string"
        ? root.asOf
        : new Date().toISOString(),
    };
  }

  const item = asRecord(root.item);
  const asset = asRecord(item.asset);
  const scores = asRecord(item.scores);
  const analystView = asRecord(item.analystView);
  const priceTarget = asRecord(analystView.priceTarget);

  return {
    ticker: stripSuffix(typeof asset.ticker === "string" ? asset.ticker : ticker),
    name: typeof asset.name === "string" ? asset.name : null,
    ratio: typeof asset.ratio === "number" ? asset.ratio : null,
    scores: scores as Record<string, number>,
    priceTarget: {
      average: typeof priceTarget.average === "number" ? priceTarget.average : null,
      min: typeof priceTarget.min === "number" ? priceTarget.min : null,
      max: typeof priceTarget.max === "number" ? priceTarget.max : null,
      currency: typeof analystView.currency === "string" ? analystView.currency : null,
    },
    readings: {
      valuation: nestedText(item.valuation, "descriptionShort", "short"),
      performance: nestedText(item.performance, "description", "short"),
      profitability: nestedText(item.profitability, "description", "short"),
      growthMom: nestedText(item.growthMomentum, "description", "short"),
      dividends: nestedText(item.dividend, "description", "short"),
      analystView: nestedText(analystView.description, "short")
        || (typeof analystView.description === "string" ? analystView.description : ""),
    },
    fetchedAt: new Date().toISOString(),
  };
}
