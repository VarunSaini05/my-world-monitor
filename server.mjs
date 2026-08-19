/**
 * Simple Express server for serving the WorldMonitor SPA on Render
 * Handles all route rewrites to index.html for client-side routing
 */

import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

let localApiPromise;

async function getLocalApiHandlers() {
  if (!localApiPromise) {
    localApiPromise = Promise.all([
      import('./server/gateway.ts'),
      import('./src/generated/server/worldmonitor/market/v1/service_server.ts'),
      import('./server/worldmonitor/market/v1/handler.ts'),
      import('./src/generated/server/worldmonitor/economic/v1/service_server.ts'),
      import('./server/worldmonitor/economic/v1/handler.ts'),
      import('./api/wm-session.js'),
    ]).then(([gateway, marketRoutes, marketHandler, economicRoutes, economicHandler, session]) => ({
      market: gateway.createDomainGateway(
        marketRoutes.createMarketServiceRoutes(marketHandler.marketHandler, gateway.serverOptions),
      ),
      economic: gateway.createDomainGateway(
        economicRoutes.createEconomicServiceRoutes(economicHandler.economicHandler, gateway.serverOptions),
      ),
      session: session.default,
    }));
  }
  return localApiPromise;
}

async function expressRequestToWebRequest(req) {
  const protocol = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  const init = {
    method: req.method,
    headers: req.headers,
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = req.body?.length ? req.body : undefined;
    init.duplex = 'half';
  }
  return new Request(`${protocol}://${host}${req.originalUrl}`, init);
}

async function sendWebResponse(res, response) {
  res.status(response.status);
  response.headers.forEach((value, key) => res.setHeader(key, value));
  const body = await response.arrayBuffer();
  res.end(Buffer.from(body));
}

// Serve static files with caching
app.use(express.static(join(__dirname, 'dist'), {
  maxAge: '1d',
  etag: false,
}));

// Specific asset routes with longer cache
app.use('/assets', express.static(join(__dirname, 'dist', 'assets'), {
  maxAge: '1y',
  etag: false,
}));

app.use('/favico', express.static(join(__dirname, 'dist', 'favico'), {
  maxAge: '7d',
  etag: false,
}));

// Render hosts the free market/economic RPC gateways locally. This keeps the
// browser same-origin and avoids requiring the SPA to reach a separate API
// hostname. The gateway remains responsible for auth, CORS, rate limits, and
// route validation.
app.use('/api', express.raw({ type: '*/*', limit: '1mb' }));

app.use('/api/market', async (req, res, next) => {
  try {
    const handlers = await getLocalApiHandlers();
    await sendWebResponse(res, await handlers.market(await expressRequestToWebRequest(req)));
  } catch (error) {
    console.error('[local-api] market gateway failed:', error instanceof Error ? error.message : error);
    next(error);
  }
});

app.use('/api/economic', async (req, res, next) => {
  try {
    const handlers = await getLocalApiHandlers();
    await sendWebResponse(res, await handlers.economic(await expressRequestToWebRequest(req)));
  } catch (error) {
    console.error('[local-api] economic gateway failed:', error instanceof Error ? error.message : error);
    next(error);
  }
});

app.use('/api/wm-session', async (req, res, next) => {
  try {
    const handlers = await getLocalApiHandlers();
    await sendWebResponse(res, await handlers.session(await expressRequestToWebRequest(req)));
  } catch (error) {
    console.error('[local-api] session endpoint failed:', error instanceof Error ? error.message : error);
    next(error);
  }
});

// Preserve the existing API service for domains not hosted in this Render
// process. No credentials are added here; cookies and auth headers are passed
// through unchanged and the upstream gateway still enforces authentication.
app.use('/api', async (req, res, next) => {
  const apiBase = (process.env.API_BASE_URL || '').replace(/\/+$/, '');
  if (!apiBase) return next();
  try {
    const headers = { ...req.headers };
    delete headers.host;
    const upstream = await fetch(`${apiBase}${req.originalUrl}`, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
    });
    await sendWebResponse(res, upstream);
  } catch (error) {
    next(error);
  }
});

// Handle /pro path for the pro app
app.get('/pro*', (req, res) => {
  const file = join(__dirname, 'dist', 'pro', 'index.html');
  if (fs.existsSync(file)) {
    res.sendFile(file);
  } else {
    res.status(404).send('Pro app not found');
  }
});

// Handle /blog paths
app.get('/blog*', (req, res) => {
  const file = join(__dirname, 'dist', 'blog', req.path.replace(/^\/blog/, '') || 'index.html');
  if (fs.existsSync(file)) {
    res.sendFile(file);
  } else {
    res.sendFile(join(__dirname, 'dist', 'blog', 'index.html'));
  }
});

// Handle OpenAPI spec
app.get('/openapi.yaml', (req, res) => {
  res.sendFile(join(__dirname, 'dist', 'openapi.yaml'));
});

// SPA catch-all: rewrite all other routes to index.html for client-side routing
app.get('*', (req, res) => {
  // Don't rewrite actual files
  const file = join(__dirname, 'dist', req.path);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.sendFile(file);
  } else {
    res.sendFile(join(__dirname, 'dist', 'index.html'));
  }
});

app.listen(PORT, () => {
  console.log(`WorldMonitor SPA server running on http://localhost:${PORT}`);
});
