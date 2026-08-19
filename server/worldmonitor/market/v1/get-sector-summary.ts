/**
 * RPC: GetSectorSummary -- reads seeded sector data from Railway seed cache.
 * All external Finnhub/Yahoo Finance calls happen in ais-relay.cjs on Railway.
 */

import type {
  ServerContext,
  GetSectorSummaryRequest,
  GetSectorSummaryResponse,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { getCachedJson } from '../../../_shared/redis';
import sectorsConfig from '../../../../shared/sectors.json';
import { fetchYahooQuotesBatch } from './_shared';

const SEED_CACHE_KEY = 'market:sectors:v2';

export async function getSectorSummary(
  _ctx: ServerContext,
  _req: GetSectorSummaryRequest,
): Promise<GetSectorSummaryResponse> {
  try {
    const result = await getCachedJson(SEED_CACHE_KEY, true) as GetSectorSummaryResponse | null;
    if (result?.sectors?.length) return result;
  } catch {
    // Fall through to the live provider when Redis is unavailable.
  }

  const symbols = sectorsConfig.sectors.map((sector) => sector.symbol);
  const live = await fetchYahooQuotesBatch(symbols);
  const names = new Map(sectorsConfig.sectors.map((sector) => [sector.symbol, sector.name]));
  return {
    sectors: symbols
      .map((symbol) => ({
        symbol,
        name: names.get(symbol) ?? symbol,
        change: live.results.get(symbol)?.change ?? null,
      }))
      .filter((sector) => sector.change !== null),
  };
}
