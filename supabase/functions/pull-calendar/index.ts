import { AI_POOL, buildEodhdUrl, createServiceClient, fetchJson, json, plusDays, stripSuffix, todayUtc } from "../_shared/helpers.ts";

type EarningsPayload = { earnings?: unknown[] };
type IposPayload = { ipos?: unknown[] };
type SplitsPayload = { splits?: unknown[] };
type DividendCalendarPayload = { data?: Array<{ date: string; symbol: string }> };
type DividendAmountPayload = Array<{ date?: string; value?: number; currency?: string }>;

async function fetchDividendRows(symbol: string, from: string, to: string) {
  const calendarUrl = buildEodhdUrl("/api/calendar/dividends", {
    "filter[symbol]": symbol,
    "filter[date_from]": from,
    "filter[date_to]": to,
    "page[limit]": 100,
  });
  const actionsUrl = buildEodhdUrl(`/api/div/${symbol}`, { from, to });
  const [calendar, actions] = await Promise.all([
    fetchJson<DividendCalendarPayload>(calendarUrl),
    fetchJson<DividendAmountPayload>(actionsUrl),
  ]);
  const actionMap = new Map((actions || []).map((row) => [row.date, row]));
  return (calendar.data || []).map((row) => {
    const action = actionMap.get(row.date);
    return {
      date: row.date,
      symbol: row.symbol,
      amount: typeof action?.value === "number" ? action.value : null,
      currency: action?.currency || null,
    };
  });
}

Deno.serve(async () => {
  const sb = createServiceClient();
  const start = new Date(`${todayUtc()}T00:00:00Z`);
  const from = start.toISOString().slice(0, 10);
  const to = plusDays(start, 14).toISOString().slice(0, 10);

  const summary = {
    ok: true,
    counts: { earnings: 0, ipos: 0, splits: 0, dividends: 0 },
    errors: [] as string[],
  };

  const tasks = [
    {
      type: "earnings",
      fetcher: () => fetchJson<EarningsPayload>(buildEodhdUrl("/api/calendar/earnings", { from, to })),
      count: (payload: EarningsPayload) => payload.earnings?.length || 0,
    },
    {
      type: "ipos",
      fetcher: () => fetchJson<IposPayload>(buildEodhdUrl("/api/calendar/ipos", { from, to })),
      count: (payload: IposPayload) => payload.ipos?.length || 0,
    },
    {
      type: "splits",
      fetcher: () => fetchJson<SplitsPayload>(buildEodhdUrl("/api/calendar/splits", { from, to })),
      count: (payload: SplitsPayload) => payload.splits?.length || 0,
    },
  ] as const;

  for (const task of tasks) {
    try {
      const payload = await task.fetcher();
      summary.counts[task.type] = task.count(payload as never);
      await sb.from("calendar_cache").upsert(
        { type: task.type, payload, fetched_at: new Date().toISOString() },
        { onConflict: "type" },
      );
    } catch (error) {
      summary.ok = false;
      summary.errors.push(`${task.type}: ${String(error)}`);
    }
  }

  try {
    const merged = [];
    for (const symbol of AI_POOL) {
      try {
        merged.push(...await fetchDividendRows(symbol, from, to));
      } catch (error) {
        summary.ok = false;
        summary.errors.push(`dividends:${symbol}: ${String(error)}`);
      }
    }
    summary.counts.dividends = merged.length;
    await sb.from("calendar_cache").upsert(
      { type: "dividends", payload: { data: merged, from, to }, fetched_at: new Date().toISOString() },
      { onConflict: "type" },
    );
  } catch (error) {
    summary.ok = false;
    summary.errors.push(`dividends: ${String(error)}`);
  }

  return json(summary);
});
