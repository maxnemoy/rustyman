// GraphQL mock router sidecar for use with rustyman MITM proxy.
//
// Use case: rustyman's Map Local matches by URL only, so a single /graphql
// endpoint cannot distinguish operations. This sidecar receives all /graphql
// traffic forwarded by rustyman, decides per-operation whether to return a
// canned mock or transparently forward to the real backend.
//
// Architecture:
//   Device/App
//     -> rustyman MITM (TLS termination on https://www.rigla.ru)
//     -> Map Remote rule:  https://www\.rigla\.ru/graphql$ -> http://127.0.0.1:<PORT>/graphql
//     -> this sidecar
//        -> if operation matches an active mock: return mock JSON
//        -> else: forward to real https upstream and return the response as-is
//
// Configuration via env vars:
//   GQL_MOCK_PORT      listen port (default 8090)
//   GQL_MOCK_UPSTREAM  upstream origin to forward unmocked requests (default https://www.rigla.ru)
//   GQL_MOCK_STATE     path to JSON state file (default ./sidecar_state.json)
//
// State file schema:
//   {
//     "mocks": {
//       "<operationName>": {
//         "enabled": true|false,
//         "file": "/abs/path/to/response.json",
//         "status": 200,
//         "once": false        // optional, auto-disables after first hit
//       }
//     }
//   }
//
// Control endpoints:
//   GET  /control/state            -> current state
//   POST /control/enable/:op       -> { file, status?, once? }
//   POST /control/disable/:op      -> disable a single operation mock
//   POST /control/disable-all      -> disable all mocks
//   GET  /control/requests         -> last N observed requests (op + variables)
//   POST /control/requests/clear   -> clear observed log
//
// Operation name extraction (handles raw-query clients that omit operationName):
//   1. body.operationName (if present)
//   2. regex on body.query: \b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)
//   3. anonymous queries fall through to forward

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = parseInt(process.env.GQL_MOCK_PORT || '8090', 10);
const UPSTREAM = process.env.GQL_MOCK_UPSTREAM || 'https://www.rigla.ru';
const STATE_PATH = process.env.GQL_MOCK_STATE || path.join(__dirname, 'sidecar_state.json');
const LOG_LIMIT = 200;

let observed = [];

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (_) {
    return { mocks: {} };
  }
}
function writeState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}
function ensureStateFile() {
  if (!fs.existsSync(STATE_PATH)) writeState({ mocks: {} });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function extractOperationName(parsed) {
  if (!parsed) return null;
  if (typeof parsed.operationName === 'string' && parsed.operationName) return parsed.operationName;
  if (typeof parsed.query === 'string') {
    const m = parsed.query.match(/\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/);
    if (m) return m[1];
  }
  return null;
}

function logObserved(entry) {
  observed.unshift(entry);
  if (observed.length > LOG_LIMIT) observed.length = LOG_LIMIT;
}

// Compact request details for /control/requests: variables (truncated) and the
// stock filter embedded in the query text (applyFilter: {stock: {in: [...]}}),
// which never appears in variables.
function extractRequestDetails(parsed) {
  if (!parsed) return {};
  const details = {};
  if (parsed.variables && typeof parsed.variables === 'object') {
    const json = JSON.stringify(parsed.variables);
    details.vars = json.length > 300 ? json.slice(0, 300) + '…' : json;
  }
  if (typeof parsed.query === 'string') {
    const m = parsed.query.match(/applyFilter:\s*\{\s*stock:\s*\{\s*in:\s*(\[[^\]]*\]|"[^"]*")/);
    if (m) details.stock = m[1];
  }
  return details;
}

function jsonResponse(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
  });
  res.end(body);
}

function serveMockFile(res, mockConf) {
  let raw;
  try {
    raw = fs.readFileSync(mockConf.file);
  } catch (e) {
    return jsonResponse(res, 500, { errors: [{ message: `mock file unreadable: ${e.message}` }] });
  }
  res.writeHead(mockConf.status || 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': raw.length,
  });
  res.end(raw);
}

function forwardToUpstream(req, bodyBuf, res) {
  const upstreamUrl = new URL(UPSTREAM);
  const isHttps = upstreamUrl.protocol === 'https:';
  const lib = isHttps ? https : http;

  // Strip hop-by-hop and host headers; let upstream set its own.
  const forwardHeaders = { ...req.headers };
  delete forwardHeaders.host;
  delete forwardHeaders['content-length'];
  delete forwardHeaders.connection;
  // Drop accept-encoding so upstream returns plain JSON we don't have to decode here.
  delete forwardHeaders['accept-encoding'];
  forwardHeaders.host = upstreamUrl.host;

  const opts = {
    method: req.method,
    host: upstreamUrl.hostname,
    port: upstreamUrl.port || (isHttps ? 443 : 80),
    path: '/graphql',
    headers: forwardHeaders,
  };

  const upReq = lib.request(opts, (upRes) => {
    const respHeaders = { ...upRes.headers };
    delete respHeaders['transfer-encoding'];
    res.writeHead(upRes.statusCode || 502, respHeaders);
    upRes.pipe(res);
  });
  upReq.on('error', (err) => {
    if (!res.headersSent) jsonResponse(res, 502, { errors: [{ message: `upstream error: ${err.message}` }] });
    else res.end();
  });
  upReq.write(bodyBuf);
  upReq.end();
}

function handleGraphql(req, res) {
  readBody(req)
    .then((bodyBuf) => {
      let parsed = null;
      try { parsed = JSON.parse(bodyBuf.toString('utf8')); } catch (_) {}

      // Batched queries (array) — for simplicity, forward unconditionally.
      if (Array.isArray(parsed)) {
        logObserved({ ts: Date.now(), op: '[batch]', count: parsed.length, mocked: false });
        return forwardToUpstream(req, bodyBuf, res);
      }

      const op = extractOperationName(parsed);
      const state = readState();
      const conf = op && state.mocks && state.mocks[op];

      if (conf && conf.enabled) {
        logObserved({ ts: Date.now(), op, mocked: true, file: conf.file, ...extractRequestDetails(parsed) });
        serveMockFile(res, conf);
        if (conf.once) {
          conf.enabled = false;
          writeState(state);
        }
        return;
      }

      logObserved({ ts: Date.now(), op: op || '[anon]', mocked: false, ...extractRequestDetails(parsed) });
      forwardToUpstream(req, bodyBuf, res);
    })
    .catch((err) => jsonResponse(res, 500, { errors: [{ message: err.message }] }));
}

function handleControl(req, res, urlPath) {
  if (req.method === 'GET' && urlPath === '/control/state') {
    return jsonResponse(res, 200, readState());
  }
  if (req.method === 'GET' && urlPath === '/control/requests') {
    return jsonResponse(res, 200, { count: observed.length, entries: observed });
  }
  if (req.method === 'POST' && urlPath === '/control/requests/clear') {
    observed = [];
    return jsonResponse(res, 200, { ok: true });
  }
  if (req.method === 'POST' && urlPath === '/control/disable-all') {
    const state = readState();
    Object.values(state.mocks || {}).forEach((m) => { m.enabled = false; });
    writeState(state);
    return jsonResponse(res, 200, state);
  }
  const enableMatch = urlPath.match(/^\/control\/enable\/([^/]+)$/);
  if (req.method === 'POST' && enableMatch) {
    return readBody(req).then((buf) => {
      let payload = {};
      try { payload = JSON.parse(buf.toString('utf8') || '{}'); } catch (_) {}
      const op = decodeURIComponent(enableMatch[1]);
      if (!payload.file) return jsonResponse(res, 400, { error: 'file required' });
      const state = readState();
      state.mocks = state.mocks || {};
      state.mocks[op] = {
        enabled: true,
        file: payload.file,
        status: payload.status || 200,
        once: !!payload.once,
      };
      writeState(state);
      jsonResponse(res, 200, state);
    });
  }
  const disableMatch = urlPath.match(/^\/control\/disable\/([^/]+)$/);
  if (req.method === 'POST' && disableMatch) {
    const op = decodeURIComponent(disableMatch[1]);
    const state = readState();
    if (state.mocks && state.mocks[op]) state.mocks[op].enabled = false;
    writeState(state);
    return jsonResponse(res, 200, state);
  }
  jsonResponse(res, 404, { error: 'unknown control endpoint', path: urlPath });
}

ensureStateFile();

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '').split('?')[0];
  if (urlPath === '/graphql') return handleGraphql(req, res);
  if (urlPath.startsWith('/control/')) return handleControl(req, res, urlPath);
  if (urlPath === '/health') return jsonResponse(res, 200, { ok: true, upstream: UPSTREAM, state_path: STATE_PATH });
  jsonResponse(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[gql-mock-router] listening on http://127.0.0.1:${PORT}`);
  console.log(`[gql-mock-router] upstream: ${UPSTREAM}`);
  console.log(`[gql-mock-router] state:    ${STATE_PATH}`);
});
