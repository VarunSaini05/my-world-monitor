import type {
  ServerContext,
  GetMarketBreadthHistoryRequest,
  GetMarketBreadthHistoryResponse,
  BreadthSnapshot,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';
import { UPSTREAM_TIMEOUT_MS } from './_shared';
import { CHROME_UA } from '../../../_shared/constants';

const SEED_CACHE_KEY = 'market:breadth-history:v1';

interface SeedEntry {
  date: string;
  pctAbove20d: number | null;
  pctAbove50d: number | null;
  pctAbove200d: number | null;
}

interface SeedPayload {
  updatedAt: string;
  current: {
    pctAbove20d: number | null;
    pctAbove50d: number | null;
    pctAbove200d: number | null;
  };
  history: SeedEntry[];
}

function emptyUnavailable(): GetMarketBreadthHistoryResponse {
  return {
    updatedAt: '',
    history: [],
    unavailable: true,
  };
}

function nullToUndefined(v: number | null | undefined): number | undefined {
  return v == null ? undefined : v;
}

export async function getMarketBreadthHistory(
  _ctx: ServerContext,
  _req: GetMarketBreadthHistoryRequest,
): Promise<GetMarketBreadthHistoryResponse> {
  try {
    const raw = await getCachedJson(SEED_CACHE_KEY, true) as SeedPayload | null;
    if (!raw?.current || !Array.isArray(raw.history) || raw.history.length === 0) {
      throw new Error('breadth cache miss');
    }

    // Preserve missing readings as undefined (proto `optional` → JSON omits
    // the field) so a partial seed failure can be distinguished from a real
    // 0% breadth reading in the UI. Panel treats undefined as "missing".
    const history: BreadthSnapshot[] = raw.history.map((e) => ({
      date: e.date,
      pctAbove20d: nullToUndefined(e.pctAbove20d),
      pctAbove50d: nullToUndefined(e.pctAbove50d),
      pctAbove200d: nullToUndefined(e.pctAbove200d),
    }));

    return {
      currentPctAbove20d: nullToUndefined(raw.current.pctAbove20d),
      currentPctAbove50d: nullToUndefined(raw.current.pctAbove50d),
      currentPctAbove200d: nullToUndefined(raw.current.pctAbove200d),
      updatedAt: raw.updatedAt ?? '',
      history,
      unavailable: false,
    };
  } catch {
    const fields = [
      ['%24S5TW', 'pctAbove20d'],
      ['%24S5FI', 'pctAbove50d'],
      ['%24S5TH', 'pctAbove200d'],
    ] as const;
    const current: Record<string, number | null> = {};
    await Promise.all(fields.map(async ([symbol, field]) => {
      try {
        const response = await fetch(`https://www.barchart.com/stocks/quotes/${symbol}`, {
          headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': CHROME_UA },
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        const html = response.ok ? await response.text() : '';
        const block = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? html;
        const value = Number(block.match(/"lastPrice"\s*:\s*"?([\d.]+)"?/)?.[1]);
        current[field] = Number.isFinite(value) ? value : null;
      } catch {
        current[field] = null;
      }
    }));
    if (Object.values(current).every((value) => value === null)) return emptyUnavailable();
    const today = new Date().toISOString().slice(0, 10);
    return {
      updatedAt: new Date().toISOString(),
      currentPctAbove20d: current.pctAbove20d ?? undefined,
      currentPctAbove50d: current.pctAbove50d ?? undefined,
      currentPctAbove200d: current.pctAbove200d ?? undefined,
      history: [{ date: today, pctAbove20d: current.pctAbove20d ?? undefined, pctAbove50d: current.pctAbove50d ?? undefined, pctAbove200d: current.pctAbove200d ?? undefined }],
      unavailable: false,
    };
  }
}
