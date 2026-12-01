# Agent skills

This folder contains agent skills for [Claude Code](https://docs.claude.com/en/docs/claude-code) that let an AI agent drive Rustyman.

## rustyman-network-testing

Teaches the agent to use Rustyman as a programmable MITM proxy through its REST API (`127.0.0.1:8081`):

- read and filter the traffic log to assert what an app actually sent and received;
- configure Map Local / Map Remote / header rules to mock responses, override status codes and redirect traffic;
- mock individual GraphQL operations on a shared endpoint via a small Node sidecar (`sidecar/gql_mock_router.js`, no npm dependencies) that is enabled and disabled per operation at runtime.

## Installation

Copy the skill folder into your user skills directory:

```sh
cp -r skills/rustyman-network-testing ~/.claude/skills/
```

Claude Code picks the skill up automatically in new sessions. The sidecar keeps its runtime state in `sidecar_state.json` next to the script; that file is local and is not part of the repository.

## rigla-mocks

A project-specific mock base for the Rigla / Budzdorov mobile apps, built on top of Rustyman. Instead of static response files it patches **live** responses of the test backends (`*.tst-rigla.ru`, `*.tst-budzdorov.ru`, etc.) per scenario, so mocks keep working with any cart, pharmacy or account.

- `catalog.md` — the catalog (in Russian): operation → how to mock it → available scenarios → sample response → Rustyman rule. Start here before writing a new mock.
- `sidecar/router.js` — the sidecar (pure Node, no npm dependencies). A Rustyman Map Remote rule rewrites a request to `http://127.0.0.1:8099/<scenario>/<original host>/<original path>`; the sidecar forwards it to the original host and patches the response if the operation has that scenario.
- `sidecar/operations/*.js` — one module per backend operation with its scenarios (`calculate-checkout`, `getPvzQuoteStockOld`, `getPvzQuoteStock`).
- `sidecar/toggle_rule.js` — enables/disables our Map Remote rules in Rustyman by name (Rustyman has no per-rule toggle, so it rewrites the config via the REST API).
- `rules/*.json` — Map Remote rule templates (file name = rule name), all disabled by default.

Paths in `catalog.md` such as `lib/...` or `modules/graphql_api/...` refer to the app repository.

### Usage

Run from the `rigla-mocks` folder (the scripts resolve `operations/` and `rules/` relative to themselves):

```sh
node sidecar/router.js                          # 1) start the sidecar and keep it running (env ROUTER_PORT, default 8099)
curl -s http://127.0.0.1:8099/health            #    {"ok":true}
node sidecar/toggle_rule.js list                # 2) state of our rules (remember it to restore later)
node sidecar/toggle_rule.js add mock-cc-gift-now  #    load a template into Rustyman (disabled), only once per rule
node sidecar/toggle_rule.js rga1940-cc-later on # 3) enable a rule; other rules with the same pattern are switched off
#    ... trigger the request in the app ...
curl -s http://127.0.0.1:8099/control/log       # 4) what was actually patched
node sidecar/toggle_rule.js all-off             # 5) restore: disable all our rules (or `<rule> off`)
```

Start the sidecar before enabling a rule: an enabled rule pointing at a dead sidecar breaks every matching request. Environment variables: `ROUTER_PORT` (sidecar port, default `8099`), `RUSTYMAN_API` (default `http://127.0.0.1:8081`), `DEVICE_TZ_OFFSET_HOURS` (device time zone for "today" in date scenarios, default `0`). Other sidecar endpoints: `GET /control/scenarios`, `POST /control/reset`.
