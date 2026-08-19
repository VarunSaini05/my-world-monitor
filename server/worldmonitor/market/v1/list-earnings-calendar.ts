import type {
  ServerContext,
  ListEarningsCalendarRequest,
  ListEarningsCalendarResponse,
  EarningsEntry,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';
import { UPSTREAM_TIMEOUT_MS } from './_shared';
import { CHROME_UA } from '../../../_shared/constants';

const SEED_CACHE_KEY = 'market:earnings-calendar:v1';

export async function listEarningsCalendar(
  _ctx: ServerContext,
  _req: ListEarningsCalendarRequest,
): Promise<ListEarningsCalendarResponse> {
  try {
    const cached = await getCachedJson(SEED_CACHE_KEY, true) as { earnings?: EarningsEntry[]; unavailable?: boolean } | null;
    if (!cached?.earnings?.length) throw new Error('earnings cache miss');

    const entries: EarningsEntry[] = cached.earnings.map(e => ({
      symbol: e.symbol ?? '',
      company: e.company ?? '',
      date: e.date ?? '',
      hour: e.hour ?? '',
      epsEstimate: e.epsEstimate ?? 0,
      revenueEstimate: e.revenueEstimate ?? 0,
      epsActual: e.epsActual ?? 0,
      revenueActual: e.revenueActual ?? 0,
      hasActuals: e.hasActuals ?? false,
      surpriseDirection: e.surpriseDirection ?? '',
    }));

    const dates = entries.map(e => e.date).filter(Boolean).sort();
    const fromDate = dates[0] ?? '';
    const toDate = dates[dates.length - 1] ?? '';

    return { earnings: entries, fromDate, toDate, total: entries.length, unavailable: false };
  } catch {
    const apiKey = process.env.FINNHUB_API_KEY;
    if (!apiKey) return { earnings: [], fromDate: '', toDate: '', total: 0, unavailable: true };

    try {
      const from = new Date();
      const to = new Date(from);
      to.setDate(to.getDate() + 14);
      const date = (value: Date) => value.toISOString().slice(0, 10);
      const response = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${date(from)}&to=${date(to)}`, {
        headers: { Accept: 'application/json', 'User-Agent': CHROME_UA, 'X-Finnhub-Token': apiKey },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (!response.ok) return { earnings: [], fromDate: '', toDate: '', total: 0, unavailable: true };
      const raw = await response.json() as { earningsCalendar?: Array<Record<string, unknown>> };
      const earnings = (raw.earningsCalendar ?? [])
        .filter((entry) => typeof entry.symbol === 'string')
        .slice(0, 100)
        .map((entry) => {
          const epsEstimate = typeof entry.epsEstimate === 'number' ? entry.epsEstimate : null;
          const epsActual = typeof entry.epsActual === 'number' ? entry.epsActual : null;
          return {
            symbol: String(entry.symbol),
            company: String(entry.name ?? entry.symbol),
            date: String(entry.date ?? ''),
            hour: String(entry.hour ?? ''),
            epsEstimate,
            revenueEstimate: typeof entry.revenueEstimate === 'number' ? entry.revenueEstimate : null,
            epsActual,
            revenueActual: typeof entry.revenueActual === 'number' ? entry.revenueActual : null,
            hasActuals: epsActual !== null,
            surpriseDirection: epsActual !== null && epsEstimate !== null
              ? epsActual > epsEstimate ? 'beat' : epsActual < epsEstimate ? 'miss' : ''
              : '',
          } satisfies EarningsEntry;
        });
      return { earnings, fromDate: date(from), toDate: date(to), total: earnings.length, unavailable: earnings.length === 0 };
    } catch {
      return { earnings: [], fromDate: '', toDate: '', total: 0, unavailable: true };
    }
  }
}
