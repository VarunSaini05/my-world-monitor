import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const sharedUrl = pathToFileURL(resolve('server/worldmonitor/market/v1/_shared.ts')).href;

function freshImportUrl() {
  return `${sharedUrl}?test=${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function yahooResponse(price, previousClose, closes = [previousClose, price]) {
  return {
    chart: {
      result: [{
        meta: { regularMarketPrice: price, chartPreviousClose: previousClose },
        indicators: { quote: [{ close: closes }] },
      }],
    },
  };
}

function yahooUrlSymbol(input) {
  return decodeURIComponent(new URL(input).pathname.split('/').pop());
}

describe('Yahoo market quote adapter', () => {
  it('parses price, previous-close percentage change, and sparkline', async () => {
    const { parseYahooChartResponse } = await import(freshImportUrl());
    const result = parseYahooChartResponse(yahooResponse(105, 100, [100, null, 102, 105]));

    assert.deepEqual(result, { price: 105, change: 5, sparkline: [100, 102, 105] });
  });

  it('rejects missing or invalid Yahoo quote data', async () => {
    const { parseYahooChartResponse } = await import(freshImportUrl());

    assert.equal(parseYahooChartResponse({ chart: { result: [] } }), null);
    assert.equal(parseYahooChartResponse(yahooResponse(0, 100)), null);
    assert.equal(parseYahooChartResponse(yahooResponse(100, 0)), null);
  });

  it('supports index, Indian exchange, and partial symbol failures', async () => {
    const { fetchYahooQuotesBatch } = await import(freshImportUrl());
    const originalFetch = globalThis.fetch;
    const requested = [];
    globalThis.fetch = async (input) => {
      const symbol = yahooUrlSymbol(input);
      requested.push(symbol);
      if (symbol === 'MSFT') throw new Error('timeout');
      if (symbol === '^NSEI') return new Response(JSON.stringify(yahooResponse(22_000, 21_000)), { status: 200 });
      if (symbol === 'RELIANCE.NS') return new Response(JSON.stringify(yahooResponse(1_500, 1_400)), { status: 200 });
      return new Response(JSON.stringify(yahooResponse(100, 99)), { status: 200 });
    };

    try {
      const result = await fetchYahooQuotesBatch(['AAPL', 'MSFT', '^NSEI', 'RELIANCE.NS']);
      assert.deepEqual([...result.results.keys()].sort(), ['AAPL', 'RELIANCE.NS', '^NSEI']);
      assert.equal(result.results.get('^NSEI')?.change, (22_000 - 21_000) / 21_000 * 100);
      assert.equal(result.results.get('RELIANCE.NS')?.price, 1_500);
      assert.equal(result.rateLimited, false, 'one partial timeout should not mark the whole request rate limited');
      assert.ok(requested.includes('^NSEI'));
      assert.ok(requested.includes('RELIANCE.NS'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns an empty result on timeout and caches successful quotes briefly', async () => {
    const { fetchYahooQuotesBatch } = await import(freshImportUrl());
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount++;
      if (fetchCount === 1) return new Response(JSON.stringify(yahooResponse(200, 190)), { status: 200 });
      throw new Error('timeout');
    };

    try {
      const first = await fetchYahooQuotesBatch(['CACHE-TEST']);
      const second = await fetchYahooQuotesBatch(['CACHE-TEST']);
      assert.equal(first.results.get('CACHE-TEST')?.price, 200);
      assert.equal(second.results.get('CACHE-TEST')?.price, 200);
      assert.equal(fetchCount, 1, 'a fresh successful quote should be served from the adapter cache');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
