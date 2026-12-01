#!/usr/bin/env node
// Включить/выключить правило map-remote Rustyman по имени (у Rustyman нет точечного toggle — правим конфиг целиком).
// «Наши» правила — те, чьи шаблоны лежат в ../rules/*.json (имя файла = имя правила).
//   node toggle_rule.js list                — состояние наших правил (и какие шаблоны не загружены в Rustyman)
//   node toggle_rule.js <правило> on|off    — включение выключает остальные наши правила с тем же pattern,
//                                             потому что срабатывает первое подходящее правило
//   node toggle_rule.js all-off [префикс]   — выключить все наши правила (или только с префиксом имени, напр. rga1940-)
//   node toggle_rule.js add <правило>       — загрузить шаблон из ../rules/<правило>.json в Rustyman выключенным
//                                             (если правила с таким именем ещё нет)
// env RUSTYMAN_API (по умолчанию http://127.0.0.1:8081)
'use strict';
const fs = require('fs');
const path = require('path');

const API = process.env.RUSTYMAN_API || 'http://127.0.0.1:8081';
const RULES_DIR = path.join(__dirname, '..', 'rules');

function templates() {
  return fs
    .readdirSync(RULES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(RULES_DIR, f), 'utf8')));
}

async function getConfig() {
  return (await (await fetch(`${API}/api/config`)).json()).data;
}

async function saveConfig(cfg) {
  const post = await fetch(`${API}/api/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  if (!post.ok) throw new Error(`POST /api/config: ${post.status} ${await post.text()}`);
  await fetch(`${API}/api/rules/reload`, { method: 'POST' });
}

function printState(rules, names) {
  for (const n of names) {
    const r = rules.find((x) => x.name === n);
    console.log(r ? `${r.enabled ? 'ON ' : 'off'}  ${n}` : `---  ${n}  (не загружено в Rustyman)`);
  }
}

function usage() {
  console.error('usage: node toggle_rule.js list | <rule> on|off | all-off [prefix] | add <rule>');
  process.exit(1);
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const names = templates()
    .map((t) => t.name)
    .sort();
  const cfg = await getConfig();
  cfg.map_remote = cfg.map_remote || [];
  const ours = cfg.map_remote.filter((r) => names.includes(r.name));

  if (!cmd || cmd === 'list') return printState(cfg.map_remote, names);

  if (cmd === 'add') {
    const tpl = templates().find((t) => t.name === arg);
    if (!tpl) usage();
    if (cfg.map_remote.some((r) => r.name === arg)) {
      console.log(`${arg} уже загружено`);
    } else {
      cfg.map_remote.push({ ...tpl, enabled: false });
      await saveConfig(cfg);
    }
  } else if (cmd === 'all-off') {
    ours.filter((r) => !arg || r.name.startsWith(arg)).forEach((r) => (r.enabled = false));
    await saveConfig(cfg);
  } else {
    const rule = ours.find((r) => r.name === cmd);
    if (!rule || !['on', 'off'].includes(arg)) usage();
    if (arg === 'on') ours.filter((r) => r.pattern === rule.pattern).forEach((r) => (r.enabled = false));
    rule.enabled = arg === 'on';
    await saveConfig(cfg);
  }
  printState((await getConfig()).map_remote || [], names);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
