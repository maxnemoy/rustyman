---
name: rustyman-network-testing
description: Use Rustyman as a programmable MITM proxy (REST API on 127.0.0.1:8081) for testing mobile/web apps via request/response substitution, status code overrides, header rewriting, response mocking, and traffic logging. Use this skill whenever the user asks to intercept or log app traffic, mock REST or GraphQL responses, swap response status codes, redirect traffic to staging, configure Map Local / Map Remote / header rules, or assert what an app actually sent and received — including phrases like "подмени ответ", "замени статус", "посмотри лог запросов", "перехватить трафик", "rustyman", "MITM-прокси", "mock response", "intercept traffic", "тестирование через прокси". Use it even if the user doesn't explicitly say "Rustyman" — any request-substitution or app-traffic-inspection task in a feature test context should trigger this skill.
---

# Rustyman Network Testing Skill

Use Rustyman as a programmable MITM proxy during automated mobile/web feature testing.

This skill is intended for an AI agent that can:
- control a device or emulator (Android via ADB/MCP, iOS, or a desktop browser);
- inspect UI state;
- call local HTTP APIs;
- run shell commands;
- coordinate feature tests.

Rustyman is the network observation and rule-control layer. Everything else (UI automation, assertions, GraphQL-aware mocking for one-endpoint APIs) stays the agent's responsibility.

---

## 1. Default Rustyman endpoints

Default ports:

```text
Proxy:   127.0.0.1:8080
Web/API: 127.0.0.1:8081
```

Core API:

```text
GET  /api/traffic
GET  /api/traffic/:id
POST /api/traffic/clear

GET  /api/traffic/search?q=<query>

GET  /api/config
POST /api/config

GET  /api/rules/map-remote
POST /api/rules/map-remote

GET  /api/rules/map-local
POST /api/rules/map-local

GET  /api/rules/header
POST /api/rules/header

POST /api/rules/reload

GET  /api/ca/cert
GET  /api/stats
GET  /api/events
```

All examples below use `curl`. On Windows PowerShell, prefer the Bash tool for these curl invocations, or use `curl.exe` explicitly (the built-in `curl` alias in PowerShell is `Invoke-WebRequest` with different syntax).

---

## 2. Basic test lifecycle

For every feature test:

1. Verify the Rustyman API is reachable.
2. Configure the device/browser proxy if not already pointed at `127.0.0.1:8080`.
3. Clear old traffic.
4. Add the required Rustyman rules.
5. Trigger the feature through ADB/MCP/UI automation.
6. Observe `/api/events` or poll `/api/traffic`.
7. Assert network behavior (request sent, response received, status, body).
8. Assert UI behavior.
9. Clear rules and traffic after the test.
10. Reset the device proxy if the session is finished.

Health check:

```bash
curl -sf http://127.0.0.1:8081/api/stats
```

Clear traffic:

```bash
curl -X POST http://127.0.0.1:8081/api/traffic/clear
```

Reload rules (apply any rule changes):

```bash
curl -X POST http://127.0.0.1:8081/api/rules/reload
```

---

## 3. Observe traffic

List recent traffic:

```bash
curl "http://127.0.0.1:8081/api/traffic?limit=100"
```

Search traffic:

```bash
curl "http://127.0.0.1:8081/api/traffic/search?q=graphql"
```

Read one traffic entry:

```bash
curl "http://127.0.0.1:8081/api/traffic/<TRAFFIC_ID>"
```

Stream live events (Server-Sent Events):

```bash
curl -N http://127.0.0.1:8081/api/events
```

Important event types:

```text
request
response
completed
cleared
websocket_message
```

Prefer `completed` events when asserting final request/response state — they fire after the response body is fully captured.

---

## 4. Add Map Local rule

Use Map Local when a URL can be mocked by URL regex with a static file response.

Example:

```bash
curl -X POST http://127.0.0.1:8081/api/rules/map-local \
  -H "Content-Type: application/json" \
  -d '{
    "name": "mock-cart",
    "enabled": true,
    "pattern": "https://api\\.example\\.com/cart$",
    "local_path": "/absolute/path/to/mocks/cart.json",
    "mime_type": "application/json"
  }'
```

Then reload rules:

```bash
curl -X POST http://127.0.0.1:8081/api/rules/reload
```

Use Map Local for:
- static REST responses;
- predictable image/file mocks;
- simple endpoint-level mocks.

Do not use Map Local for operation-specific GraphQL mocking unless every GraphQL operation on that endpoint may be mocked together — URL-only matching cannot distinguish operations on a shared `/graphql` endpoint. See §8–9 for the right approach.

**Caveat — Rustyman silently drops unknown rule fields.** Posting a Map Local (or Map Remote / header) rule with extra keys like `method`, `body_pattern`, or `operation_name` returns `{"success":true}` and the rule is stored, but only the documented fields (`name`, `enabled`, `pattern`, `local_path`, `mime_type` for Map Local) are honored. There is no body- or method-aware matching. Don't infer feature support from a 200 OK on rule creation — verify by reading `/api/config` and confirming only the expected fields survived. If you need body-aware matching, use a sidecar (§9 Option A).

---

## 5. Add Map Remote rule

Use Map Remote to redirect traffic from one host to another (e.g. production → staging, or real backend → local mock server).

Example:

```bash
curl -X POST http://127.0.0.1:8081/api/rules/map-remote \
  -H "Content-Type: application/json" \
  -d '{
    "name": "api-to-staging",
    "enabled": true,
    "pattern": "https://api\\.prod\\.com/(.*)",
    "target": "https://api.staging.com/$1",
    "preserve_path": false,
    "preserve_query": true
  }'
```

Use Map Remote for:
- production-to-staging redirection;
- redirecting one host to another;
- routing a subset of traffic to a sidecar mock server (see §9).

---

## 6. Rewrite headers

Add a request header:

```bash
curl -X POST http://127.0.0.1:8081/api/rules/header \
  -H "Content-Type: application/json" \
  -d '{
    "name": "add-debug-header",
    "enabled": true,
    "url_pattern": ".*",
    "apply_to_request": true,
    "apply_to_response": false,
    "operations": [
      {
        "action": "add",
        "name": "X-Debug-Mode",
        "value": "true",
        "value_pattern": null,
        "replacement": null
      }
    ]
  }'
```

Remove a header from both directions:

```bash
curl -X POST http://127.0.0.1:8081/api/rules/header \
  -H "Content-Type: application/json" \
  -d '{
    "name": "remove-tracking-header",
    "enabled": true,
    "url_pattern": ".*",
    "apply_to_request": true,
    "apply_to_response": true,
    "operations": [
      {
        "action": "remove",
        "name": "X-Request-ID",
        "value": null,
        "value_pattern": null,
        "replacement": null
      }
    ]
  }'
```

---

## 7. Agent testing rules

The agent must not rely only on UI state. UI can look correct while the network call never happened (cache, offline mode, race condition) — and the network can be correct while the UI fails to render.

For each important feature, verify:
- that the expected request was sent;
- that the expected response was received;
- that the response status is correct;
- that the UI state matches the network result;
- that unexpected requests were not sent.

Before interacting with the app:
- clear traffic;
- configure proxy if needed;
- ensure the Rustyman API responds.

After interacting with the app:
- wait for network completion (prefer `completed` events over arbitrary sleeps);
- inspect traffic;
- verify request and response;
- report exact mismatches.

---

## 8. GraphQL-specific behavior

Rustyman URL rules are not enough for precise GraphQL operation mocking when the app sends all operations to one endpoint:

```text
POST /graphql
```

URL-only rules cannot safely distinguish operations like:

```text
GetCart
Checkout
ProductDetails
ApplyPromoCode
```

Expected GraphQL request body:

```json
{
  "operationName": "GetCart",
  "query": "...",
  "variables": {}
}
```

Possible batched GraphQL request body:

```json
[
  {
    "operationName": "GetCart",
    "query": "...",
    "variables": {}
  },
  {
    "operationName": "ProductDetails",
    "query": "...",
    "variables": {
      "id": "123"
    }
  }
]
```

**Caveat — operationName is often absent from the body.** Many clients (raw Dio/OkHttp GraphQL calls, Apollo with `useGETForQueries: false` and `omitOperationName: true`, hand-rolled clients) send only `{ "query": "...", "variables": {...} }`. The operation name lives only inside the `query` string itself (e.g. `query GetCart($id: Int) { ... }`). If you match strictly on the JSON `operationName` field you will silently miss those operations and they will fall through your filter — exactly the failure mode where a target request never appears in router logs.

Extract the operation name with this priority:

1. `body.operationName` if present.
2. Otherwise parse the `body.query` string with a regex like `\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)` and take the first capture group. Anonymous queries (`query { ... }` without a name) won't match — fall back to matching by a substring of `query` or by `variables` shape.

When inspecting GraphQL traffic:

1. Find requests where URL/path contains `/graphql`.
2. Read the request body.
3. Parse JSON.
4. Support both object and array (batched) payloads.
5. Extract:
   - `operationName` (try body field first, then regex on `query`);
   - `query`;
   - `variables`.
6. Match by `operationName` first.
7. Fall back to matching by `variables` when `operationName` collides.
8. Report explicitly if the body is unavailable or cannot be parsed (do not silently assume the request was correct).
9. If a target operation seems to be "missing" from router logs, dump the actual request bodies before concluding it wasn't sent — most often it was sent without `operationName` in the JSON and your filter ignored it.

---

## 9. GraphQL mocking limitation

Do not assume Rustyman can mock a single GraphQL operation by `operationName` — its rules are URL-based.

For operation-specific GraphQL mocks, use one of these approaches:

### Option A: Sidecar GraphQL mock router (recommended)

A working sidecar is shipped with this skill: **`sidecar/gql_mock_router.js`** (pure Node, no npm deps).

Architecture:

```text
Device/App
  -> Rustyman MITM (127.0.0.1:8080)
  -> Map Remote: https://<host>/graphql$ -> http://127.0.0.1:<PORT>/graphql
  -> sidecar (gql_mock_router.js)
        if operationName matches active mock -> serve mock file
        else                                  -> transparent forward to GQL_MOCK_UPSTREAM
```

**Start it (background):**

```bash
GQL_MOCK_UPSTREAM=https://www.rigla.ru \
  node "$HOME/.claude/skills/rustyman-network-testing/sidecar/gql_mock_router.js" &
```

Environment:
- `GQL_MOCK_PORT` — listen port (default `8090`)
- `GQL_MOCK_UPSTREAM` — origin to forward unmocked requests to (default `https://www.rigla.ru`)
- `GQL_MOCK_STATE` — JSON state file path (default `sidecar_state.json` next to the script)

**Wire it into rustyman with a single Map Remote rule:**

```bash
curl -sX POST http://127.0.0.1:8081/api/rules/map-remote \
  -H "Content-Type: application/json" \
  -d '{
    "name":"gql-to-sidecar",
    "enabled":true,
    "pattern":"https://www\\.rigla\\.ru/graphql$",
    "target":"http://127.0.0.1:8090/graphql",
    "preserve_path":false,
    "preserve_query":true
  }'
curl -sX POST http://127.0.0.1:8081/api/rules/reload
```

**Control endpoints on the sidecar:**

```text
GET  /health
GET  /control/state
POST /control/enable/:operationName    body: {"file":"/abs/path.json","status":200,"once":false}
POST /control/disable/:operationName
POST /control/disable-all
GET  /control/requests                 last observed ops (op + mocked flag)
POST /control/requests/clear
```

`once: true` disables the mock after the first matching response — useful for transient states (loading → error → success).

**Operation name detection** follows §8 priority: `body.operationName` first, then regex on `body.query` (`\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)`). Batched (array) bodies are always forwarded — split them in the test setup if you need per-op mocking for batches.

**Forwarding is transparent**: the sidecar strips `accept-encoding` on the way out so the upstream returns plain JSON it can stream back unchanged. Status code and headers (minus `transfer-encoding`) are passed through.

**Workflow for one feature verification:**

1. Start sidecar in background.
2. Add the Map Remote rule (one-time per rustyman session).
3. `POST /control/enable/<op>` with the mock file path.
4. Drive the app — the target op returns the mock, everything else hits the real backend.
5. `POST /control/disable-all` after the assertion.
6. Inspect `GET /control/requests` to verify which operations the app actually called.

This avoids the URL-only Map Local trap where every other GraphQL request also gets clobbered.

### Option B: Extend Rustyman with body-aware rules

If extending Rustyman directly is on the table, the rule engine needs:

Matching fields:
- URL regex;
- HTTP method;
- JSON body path;
- GraphQL `operationName`;
- GraphQL `variables`;
- request headers.

Response actions:
- replace status;
- replace body;
- patch JSON body;
- add/remove/replace headers;
- delay response;
- drop connection;
- apply once;
- apply N times.

---

## 10. Recommended MCP tools over Rustyman

If wrapping this skill into an MCP server, expose these tools so the agent works at the semantic level instead of crafting raw curl calls:

```text
rustyman_health_check
rustyman_clear_traffic
rustyman_list_traffic
rustyman_search_traffic
rustyman_get_traffic_entry
rustyman_wait_for_request
rustyman_wait_for_completed_request

rustyman_add_map_local_rule
rustyman_add_map_remote_rule
rustyman_add_header_rule
rustyman_reload_rules

rustyman_get_stats
rustyman_get_config
rustyman_update_config
```

For the GraphQL sidecar router, expose:

```text
gql_mock_next_response
gql_mock_response
gql_clear_mocks
gql_wait_for_operation
gql_assert_operation_called
gql_assert_variables
gql_list_requests
gql_clear_requests
```

Prefer semantic calls like:

```text
gql_mock_next_response(operationName="GetCart", body={...})
```

over low-level URL-only rules when testing GraphQL flows.

---

## 11. Common failure modes

### No traffic appears

Check:
- Rustyman is running;
- the device proxy points to the correct host and port (host machine's LAN IP, not `127.0.0.1`, for a real device);
- the device can reach the host machine (firewall, VPN);
- the app does not bypass the system proxy (some apps ignore it — see Android `usesCleartextTraffic`, OkHttp `proxy` overrides, etc.);
- no other VPN is grabbing the traffic first.

### HTTPS traffic appears but body is unreadable

Check:
- the Rustyman CA certificate is installed on the device;
- the app trusts user CA certificates (Android 7+ requires `network_security_config.xml` opt-in);
- certificate pinning is disabled or bypassed in test builds (Frida, debug network config, etc.).

### GraphQL mock affects too many requests

Cause: `/graphql` was mocked by URL only.

Fix:
- route `/graphql` through a sidecar GraphQL router (§9 Option A);
- match by `operationName` and `variables`, not URL.

### UI is correct but network assertion fails

Report both facts — don't paper over the gap.

Example:

```text
UI shows empty cart, but no GetCart GraphQL request was observed.
The app may have used cache or the request bypassed Rustyman.
```

### Network is correct but UI is wrong

Report the exact mismatch.

Example:

```text
GetCart returned data.cart.items = [], status 200.
UI still shows old cart items.
Possible cache/state invalidation issue on the client.
```

---

## 12. Reporting format

When finishing a feature test, report:

```text
Feature: <name>
Result: passed / failed / inconclusive

Network:
- observed requests:
- expected requests:
- missing requests:
- unexpected requests:
- mocked responses:
- status codes:

UI:
- expected state:
- actual state:

Problems:
- proxy issues:
- certificate issues:
- GraphQL mocking limitations:
- app errors:

Evidence:
- traffic ids:
- relevant URLs:
- operation names:
- timestamps:
```

Do not hide network uncertainty. If Rustyman could not inspect a body, say so explicitly — silent assumptions about successful traffic are worse than admitting the gap.

---

## 13. Minimal autonomous test algorithm

```text
1. health_check Rustyman
2. configure device/browser proxy
3. clear traffic
4. set network rules or GraphQL mock rules
5. launch app screen
6. perform user actions through ADB/MCP/UI automation
7. wait for expected network events
8. inspect request and response details
9. assert UI state
10. assert network state
11. collect evidence
12. clear temporary rules
13. produce final test report
```

---

## 14. Important principle

Rustyman is the network microscope.

The agent still needs:
- device/browser automation;
- UI inspection;
- test assertions;
- GraphQL-aware mocking for one-endpoint APIs.

For REST-like APIs, Rustyman rules are usually enough.

For GraphQL-heavy apps, use Rustyman together with a GraphQL-aware sidecar (§9 Option A) or extend Rustyman with body-aware rules (§9 Option B).
