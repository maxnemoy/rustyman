'use strict';
// GraphQL getPvzQuoteStockOld — список аптек старого экрана (группы inStockPvz / backordersAndInStockPvz /
// backordersAll / unavialableStockPvz). Патчит живой ответ TST. Источник: RGA-1940.
//
// Схема разрешает null-элементы в группах (`[PvzStockItem]`): сценарии их пропускают, как плоская подмена новой карты.
// Строка журнала с `NOT PREPARED: …` — живые данные TST не подходят для сценария (нет аптек нужной группы, нет корня
// ответа). Это не дефект приложения: сменить корзину, город или аккаунт. `patch failed: …` пишет сам роутер при
// исключении в сценарии — это ошибка подмены.
const { graphqlOperation } = require('./_shared');

/** Цикл состояний доступных аптек (card-mix). Плоская подмена новой карты дописывает к нему null 0/3. */
const MIX = [
  { stock: 'later', available: 3, label: 'AC-005 оранжевый «Доступно к заказу 3 из 3»' },
  { stock: 'today', available: 3, label: 'AC-007 зелёный «Доступно к заказу 3 из 3»' },
  { stock: 'now', available: 3, label: 'AC-008 зелёный «Всё в наличии»' },
  { stock: 'now', available: 2, label: 'AC-009 зелёный «В наличии 2 из 3»' },
  { stock: 'later', available: 2, label: 'оранжевый «Доступно к заказу 2 из 3»' },
  { stock: 'today', available: 2, label: 'зелёный «Доступно к заказу 2 из 3»' },
];

const AVAILABLE_GROUPS = ['inStockPvz', 'backordersAndInStockPvz', 'backordersAll'];
const UNAVAILABLE_GROUP = 'unavialableStockPvz';
/** Группы, которые старая карта показывает в быстром заказе X и ИСГ (`PharmacyOrderWrapper.fastOrderList`). */
const FAST_ORDER_GROUPS = new Set(['inStockPvz', 'backordersAndInStockPvz']);

const isPvz = (pvz) => Boolean(pvz) && typeof pvz === 'object' && !Array.isArray(pvz);
const notPrepared = (reason) => `NOT PREPARED: ${reason}`;

/** Короткий адрес для журнала: по нему аптеку ищут в поиске и в списке. */
function shortAddress(pvz) {
  const a = typeof pvz.address === 'string' ? pvz.address.replace(/\s+/g, ' ').trim() : '';
  return a.length > 60 ? `${a.slice(0, 57)}…` : a || '—';
}

/** Ответ без корня: почему (сообщения errors, если есть). */
function missingRoot(json) {
  const errors = json && Array.isArray(json.errors) ? json.errors.map((e) => e && e.message).filter(Boolean) : [];
  return notPrepared(`нет data.pvzQuoteByTypeStockAvailable${errors.length ? ` (errors: ${errors.join('; ')})` : ''}`);
}

/**
 * Корень ответа, непустые доступные аптеки (с группой) и непустые недоступные; null-элементы пропускаются и считаются.
 * Недоступным выставляет stock null, available_items 0.
 */
function prepare(json) {
  const root = json && json.data && json.data.pvzQuoteByTypeStockAvailable;
  if (!isPvz(root)) return null;
  let skippedNull = 0;
  const available = [];
  for (const group of AVAILABLE_GROUPS) {
    for (const pvz of Array.isArray(root[group]) ? root[group] : []) {
      if (isPvz(pvz)) available.push({ pvz, group });
      else skippedNull++;
    }
  }
  const unavailable = [];
  for (const pvz of Array.isArray(root[UNAVAILABLE_GROUP]) ? root[UNAVAILABLE_GROUP] : []) {
    if (isPvz(pvz)) {
      pvz.stock = null;
      pvz.available_items = 0;
      unavailable.push(pvz);
    } else {
      skippedNull++;
    }
  }
  const fastVisible = available.filter((x) => FAST_ORDER_GROUPS.has(x.group)).length;
  return { root, available, unavailable, skippedNull, fastVisible };
}

/** Сводка по группам для журнала. */
function counts(p) {
  return (
    `available ${p.available.length} (видны в X/ИСГ: ${p.fastVisible}), unavailable ${p.unavailable.length}, ` +
    `null skipped ${p.skippedNull}`
  );
}

/** Образец доступной аптеки: ID, группа (видна ли в X/ИСГ), адрес, ожидаемый лейбл. */
function sample({ pvz, group }, label) {
  const fast = FAST_ORDER_GROUPS.has(group) ? 'X/ИСГ: да' : 'X/ИСГ: нет';
  return `${pvz.entity_id} [${group}; ${fast}] ${shortAddress(pvz)}: ${label}`;
}

module.exports = {
  operation: 'getPvzQuoteStockOld',
  kind: 'graphql',
  match: graphqlOperation(/getPvzQuoteStockOld/),
  MIX,
  scenarios: {
    'card-mix': {
      description:
        'items_count = 3; доступные аптеки по кругу: later 3/3, today 3/3, now 3/3, now 2/3, later 2/3, today 2/3; ' +
        'аптеки из unavialableStockPvz: stock null, available_items 0 (E02); null-элементы групп пропускаются; ' +
        'в журнале — сводка по группам, первые 12 доступных (ID, группа, видна ли в X/ИСГ, адрес, лейбл) и первые 3 ' +
        'недоступных; NOT PREPARED — нет доступных или недоступных аптек в живом ответе',
      patch(json) {
        const p = prepare(json);
        if (!p) return missingRoot(json);
        p.root.items_count = 3;
        p.available.forEach((x, i) => {
          const c = MIX[i % MIX.length];
          x.pvz.stock = c.stock;
          x.pvz.available_items = c.available;
        });
        const parts = [`card-mix: ${counts(p)}`];
        if (!p.available.length) parts.push(notPrepared('нет доступных аптек — лейблы AC-005…009 не подготовлены'));
        else if (p.available.length < MIX.length) {
          parts.push(notPrepared(`доступных аптек ${p.available.length} < ${MIX.length} — не все состояния цикла`));
        }
        if (!p.unavailable.length) parts.push(notPrepared('нет аптек в unavialableStockPvz — E02 (null) не подготовлен'));
        const first = p.available.slice(0, 12).map((x, i) => sample(x, MIX[i % MIX.length].label));
        if (first.length) parts.push(`first: ${first.join(' | ')}`);
        const gone = p.unavailable.slice(0, 3).map((x) => `${x.entity_id} ${shortAddress(x)}: E02 серый «Недоступно»`);
        if (gone.length) parts.push(`unavailable: ${gone.join(' | ')}`);
        return parts.join('; ');
      },
    },
    'card-long': {
      description:
        'items_count = 20; все доступные аптеки — later 19/20 (длинный лейбл, многоточие); null-элементы групп ' +
        'пропускаются; NOT PREPARED — нет доступных аптек',
      patch(json) {
        const p = prepare(json);
        if (!p) return missingRoot(json);
        p.root.items_count = 20;
        for (const x of p.available) {
          x.pvz.stock = 'later';
          x.pvz.available_items = 19;
        }
        const head = `card-long: ${counts(p)} → later 19/20`;
        if (!p.available.length) return `${head}; ${notPrepared('нет доступных аптек — длинный лейбл не подготовлен')}`;
        return `${head}; first: ${p.available.slice(0, 3).map((x) => sample(x, '«Доступно к заказу 19 из 20»')).join(' | ')}`;
      },
    },
    'card-unknown-stock': {
      description:
        'первая непустая доступная аптека получает stock = "tomorrow" — значения нет в enum PvzStockAvailability ' +
        'схемы (имитация расширения enum на бэке); остальное как есть; null-элементы групп пропускаются. ' +
        'RGA-1940 проход 2 (R-06)',
      patch(json) {
        const root = json && json.data && json.data.pvzQuoteByTypeStockAvailable;
        if (!isPvz(root)) return missingRoot(json);
        let target = null;
        for (const group of AVAILABLE_GROUPS) {
          const found = (Array.isArray(root[group]) ? root[group] : []).find(isPvz);
          if (found) {
            target = { pvz: found, group };
            break;
          }
        }
        if (!target) return `card-unknown-stock: ${notPrepared('нет доступных аптек — подменять нечего')}`;
        const was = target.pvz.stock;
        target.pvz.stock = 'tomorrow';
        return `card-unknown-stock: ${sample(target, `stock ${was} → "tomorrow"`)}`;
      },
    },
  },
};
