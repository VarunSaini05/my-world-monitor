/**
 * RPC: ListMarketQuotes -- reads seeded stock/index data from Railway seed cache.
 * All external Finnhub/Yahoo Finance calls happen in ais-relay.cjs on Railway.
 */

import type {
  ServerContext,
  ListMarketQuotesRequest,
  ListMarketQuotesResponse,
  MarketQuote,
} from '../../../../src/generated/server/worldmonitor/market/v1/service_server';
import { parseStringArray } from './_shared';
import { getCachedJson } from '../../../_shared/redis';
import stocksConfig from '../../../../shared/stocks.json';
import {
  fetchYahooQuotesBatch,
  fetchAlphaVantageQuotesBatch,
  fetchFinnhubQuote,
  YAHOO_ONLY_SYMBOLS,
} from './_shared';

const BOOTSTRAP_KEY = 'market:stocks-bootstrap:v1';

function uniqueSymbols(symbols: string[]): string[] {
  return [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
}

const stockNames = new Map(stocksConfig.symbols.map((stock) => [stock.symbol.toUpperCase(), stock]));

function toMarketQuote(symbol: string, price: number, change: number, sparkline: number[] = []): MarketQuote {
  const configured = stockNames.get(symbol.toUpperCase());
  return {
    symbol: symbol.toUpperCase(),
    name: configured?.name ?? symbol.toUpperCase(),
    display: configured?.display ?? symbol.toUpperCase(),
    price,
    change,
    sparkline,
  };
}

async function fetchLiveMarketQuotes(symbols: string[]): Promise<ListMarketQuotesResponse> {
  const requested = uniqueSymbols(symbols);
  if (requested.length === 0) {
    return { quotes: [], finnhubSkipped: !Boolean(process.env.FINNHUB_API_KEY), skipReason: '', rateLimited: false };
  }

  const quotes: MarketQuote[] = [];
  const remaining = new Set(requested);
  const avKey = process.env.ALPHA_VANTAGE_API_KEY;
  const finnhubKey = process.env.FINNHUB_API_KEY;

  const yahooResults = await fetchYahooQuotesBatch(requested);
  for (const [symbol, data] of yahooResults.results) {
    quotes.push(toMarketQuote(symbol, data.price, data.change, data.sparkline));
    remaining.delete(symbol);
  }

  if (avKey && remaining.size > 0) {
    const avCandidates = requested.filter((symbol) => remaining.has(symbol) && !YAHOO_ONLY_SYMBOLS.has(symbol) && !symbol.endsWith('.NS'));
    const avResults = await fetchAlphaVantageQuotesBatch(avCandidates, avKey);
    for (const [symbol, data] of avResults) {
      quotes.push(toMarketQuote(symbol, data.price, data.change, data.sparkline));
      remaining.delete(symbol);
    }
  }

  if (finnhubKey && remaining.size > 0) {
    for (const symbol of requested.filter((candidate) => remaining.has(candidate) && !YAHOO_ONLY_SYMBOLS.has(candidate) && !candidate.endsWith('.NS'))) {
      const data = await fetchFinnhubQuote(symbol, finnhubKey);
      if (data) {
        quotes.push(toMarketQuote(data.symbol, data.price, data.changePercent));
        remaining.delete(data.symbol);
      }
    }
  }

  return {
    quotes,
    finnhubSkipped: !Boolean(finnhubKey) && quotes.length === 0,
    skipReason: quotes.length === 0 && !avKey && !finnhubKey ? 'Yahoo Finance returned no usable quotes' : '',
    rateLimited: yahooResults.rateLimited && quotes.length === 0,
  };
}

export async function listMarketQuotes(
  _ctx: ServerContext,
  req: ListMarketQuotesRequest,
): Promise<ListMarketQuotesResponse> {
  const parsedSymbols = parseStringArray(req.symbols);

  try {
    const requested = parsedSymbols.length > 0
      ? parsedSymbols
      : stocksConfig.symbols.map((stock) => stock.symbol);
    const live = await fetchLiveMarketQuotes(requested);
    if (live.quotes.length === requested.length) return live;

    const bootstrap = await getCachedJson(BOOTSTRAP_KEY, true) as ListMarketQuotesResponse | null;
    const liveSymbols = new Set(live.quotes.map((quote) => quote.symbol.toUpperCase()));
    const fallbackQuotes = (bootstrap?.quotes ?? []).filter((quote) => (
      requested.some((symbol) => symbol.toUpperCase() === quote.symbol.toUpperCase())
      && !liveSymbols.has(quote.symbol.toUpperCase())
    ));
    if (live.quotes.length > 0 || fallbackQuotes.length > 0) {
      return { ...live, quotes: [...live.quotes, ...fallbackQuotes] };
    }
    return live;
  } catch {
    return fetchLiveMarketQuotes(parsedSymbols.length > 0 ? parsedSymbols : stocksConfig.symbols.map((stock) => stock.symbol));
  }
}
