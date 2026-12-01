#!/usr/bin/env node
// Общий сайдкар подмен Риглы: патчит ЖИВЫЕ ответы TST (Ригла и БЗ) по сценарию. Сценарии разложены по операциям
// в operations/<операция>.js; каталог для людей и агентов — ../catalog.md.
//
// Запуск:   node sidecar/router.js  (из папки rigla-mocks; operations/ ищутся относительно скрипта)
//   env ROUTER_PORT (по умолчанию 8099), DEVICE_TZ_OFFSET_HOURS (по умолчанию 0 — эмулятор в GMT)
//
// Rustyman map-remote переписывает запрос в
//   http://127.0.0.1:8099/<сценарий>/<исходный хост>/<исходный путь>
// Сайдкар пересылает запрос на https://<исходный хост>/<исходный путь>. Если запрос относится к операции, у которой
// есть такой сценарий, ответ патчится; любой другой запрос (другая операция, неизвестный сценарий) — как есть.
//
// Модуль операции (operations/*.js, файлы с «_» — помощники):
//   { operation, kind: 'graphql'|'rest', match({ path, bodyText }) → bool, reset?(),
//     scenarios: { '<имя>': { description,
//                             before?(ctx) → null | { status, body, action, contentType? }  — ответ без похода в TST,
//                             patch?(json, ctx) → строка для журнала — правка JSON живого ответа (только при 200),
//                             delayMs? — задержка ответа } } }
//
// Управление:
//   GET  /health            — {"ok":true}
//   GET  /control/log       — журнал подмен (последние 300 записей по запросам известных операций)
//   POST /control/reset     — очистить журнал и счётчики сценариев (например, cc-error-alt)
//   GET  /control/scenarios — операции и их сценарии с описаниями

'use strict';
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.ROUTER_PORT || 8099);
const HOST_RE = /^[a-z0-9-]+\.(tst|tst2|tst3|qa|stg|dev)-(rigla|budzdorov)\.ru$/;

const OPS_DIR = path.join(__dirname, 'operations');
const operations = fs
  .readdirSync(OPS_DIR)
  .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
  .sort()
  .map((f) => require(path.join(OPS_DIR, f)));

const log = [];

function addLog(entry) {
  log.push({ ts: new Date().toISOString(), ...entry });
  if (log.length > 300) log.shift();
  console.log(JSON.stringify(log[log.length - 1]));
}

function decode(buf, enc) {
  if (!enc) return buf;
  if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
  if (enc.includes('gzip')) return zlib.gunzipSync(buf);
  if (enc.includes('deflate')) return zlib.inflateSync(buf);
  return buf;
}

function forward(req, body, host, reqPath, cb) {
  const headers = { ...req.headers, host };
  delete headers['accept-encoding'];
  delete headers['content-length'];
  delete headers['connection'];
  delete headers['proxy-connection'];
  if (body.length) headers['content-length'] = body.length;
  const up = https.request({ host, port: 443, method: req.method, path: reqPath, headers, timeout: 30000 }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, res, Buffer.concat(chunks)));
  });
  up.on('timeout', () => up.destroy(new Error('upstream timeout')));
  up.on('error', (e) => cb(e));
  up.end(body);
}

function send(res, status, headers, body) {
  const h = { ...headers };
  delete h['transfer-encoding'];
  delete h['content-encoding'];
  delete h['content-length'];
  delete h['connection'];
  h['content-length'] = body.length;
  res.writeHead(status, h);
  res.end(body);
}

const json = (obj) => Buffer.from(JSON.stringify(obj, null, 2));
const JSON_HEADERS = { 'content-type': 'application/json' };

/** Операция запроса (первая подходящая) и определение сценария у неё, если есть. */
function resolve(scenario, reqPath, bodyText) {
  const op = operations.find((o) => o.match({ path: reqPath, bodyText }));
  const def = op && Object.prototype.hasOwnProperty.call(op.scenarios, scenario) ? op.scenarios[scenario] : null;
  return { op, def };
}

function handleControl(req, res) {
  if (req.url === '/health') return send(res, 200, JSON_HEADERS, Buffer.from('{"ok":true}')), true;
  if (req.url === '/control/log') return send(res, 200, JSON_HEADERS, json(log)), true;
  if (req.url === '/control/reset') {
    for (const op of operations) if (op.reset) op.reset();
    log.length = 0;
    return send(res, 200, JSON_HEADERS, Buffer.from('{"ok":true}')), true;
  }
  if (req.url === '/control/scenarios') {
    const list = operations.map((op) => ({
      operation: op.operation,
      kind: op.kind,
      scenarios: Object.fromEntries(Object.entries(op.scenarios).map(([k, v]) => [k, v.description])),
    }));
    return send(res, 200, JSON_HEADERS, json(list)), true;
  }
  return false;
}

function handle(req, res, body) {
  if (handleControl(req, res)) return;

  const m = req.url.match(/^\/([a-z0-9-]+)\/([^/]+)(\/.*)$/);
  if (!m || !HOST_RE.test(m[2])) {
    return send(res, 400, { 'content-type': 'text/plain' }, Buffer.from('bad route; expected /<scenario>/<host>/<path>'));
  }
  const [, scenario, host, reqPath] = m;
  const bodyText = body.toString('utf8');
  const { op, def } = resolve(scenario, reqPath, bodyText);
  const ctx = { scenario, host, path: reqPath, operation: op && op.operation };

  if (def && def.before) {
    const early = def.before(ctx);
    if (early) {
      addLog({ scenario, host, path: reqPath, action: early.action });
      return send(res, early.status, { 'content-type': early.contentType || 'application/json' }, Buffer.from(early.body));
    }
  }

  forward(req, body, host, reqPath, (err, upRes, upBody) => {
    if (err) {
      addLog({ scenario, host, path: reqPath, action: `upstream error: ${err.message}` });
      return send(res, 502, { 'content-type': 'text/plain' }, Buffer.from(`mock router upstream error: ${err.message}`));
    }
    let out = upBody;
    let action = 'passthrough';
    if (def && upRes.statusCode === 200) {
      try {
        const data = JSON.parse(decode(upBody, upRes.headers['content-encoding']).toString('utf8'));
        action = def.patch ? def.patch(data, ctx) : 'no patch';
        out = Buffer.from(JSON.stringify(data), 'utf8');
        upRes.headers['content-type'] = 'application/json; charset=utf-8';
      } catch (e) {
        action = `patch failed: ${e.message}`;
        out = decode(upBody, upRes.headers['content-encoding']);
      }
    } else {
      try {
        out = decode(upBody, upRes.headers['content-encoding']);
      } catch (_) {
        out = upBody;
      }
    }
    if (op) addLog({ scenario, host, path: reqPath, status: upRes.statusCode, action });
    const finish = () => send(res, upRes.statusCode, upRes.headers, out);
    if (def && def.delayMs) setTimeout(finish, def.delayMs);
    else finish();
  });
}

module.exports = { operations, resolve };

if (require.main === module) {
  http
    .createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => handle(req, res, Buffer.concat(chunks)));
    })
    .listen(PORT, '127.0.0.1', () => {
      const names = operations.map((o) => `${o.operation} [${Object.keys(o.scenarios).join(', ')}]`);
      console.log(`mock router on http://127.0.0.1:${PORT}; operations: ${names.join('; ')}`);
    });
}
