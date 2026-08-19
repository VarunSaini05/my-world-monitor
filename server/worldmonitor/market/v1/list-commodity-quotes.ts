/**
 * RPC: ListCommodityQuotes -- reads seeded commodity data from Railway seed cache.
 * All external Yahoo Finance calls happen in ais-relay.cjs on Railway.
 */

import type {
  ServerContext,
  ListCommodityQuotesRequest,
  ListCommodityQuotesResponse,
  CommodityQuote,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { fetchYahooQuotesBatch, parseStringArray } from './_shared';
import { getCachedJson } from '../../../_shared/redis';

const BOOTSTRAP_KEY = 'market:commodities-bootstrap:v1';

export async function listCommodityQuotes(
  _ctx: ServerContext,
  req: ListCommodityQuotesRequest,
): Promise<ListCommodityQuotesResponse> {
  const symbols = parseStringArray(req.symbols);
  if (!symbols.length) return { quotes: [] };

  try {
    const bootstrap = await getCachedJson(BOOTSTRAP_KEY, true) as ListCommodityQuotesResponse | null;
    if (bootstrap?.quotes?.length) {
      const symbolSet = new Set(symbols);
      const filtered = bootstrap.quotes.filter((q: CommodityQuote) => symbolSet.has(q.symbol));
      if (filtered.length === symbols.length) return { quotes: filtered };
      const live = await fetchYahooQuotesBatch(symbols.filter((symbol) => !filtered.some((q) => q.symbol === symbol)));
      return {
        quotes: [
          ...filtered,
          ...[...live.results].map(([symbol, quote]) => ({ symbol, name: symbol, display: symbol, ...quote })),
        ],
      };
    }
  } catch {
    // Fall through to Yahoo when Redis is unavailable.
  }

  const live = await fetchYahooQuotesBatch(symbols);
  return {
    quotes: [...live.results].map(([symbol, quote]) => ({
      symbol,
      name: symbol,
      display: symbol,
      ...quote,
    })),
  };
}
