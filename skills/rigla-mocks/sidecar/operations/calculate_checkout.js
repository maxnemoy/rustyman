'use strict';
// REST calculate-checkout: /rest/V3/cart/.../calculate-checkout[/one-click|/isg|/commercial|/preferential].
// Патчит живой ответ TST. Источник: RGA-1940.
const { ymd } = require('./_shared');

const isGift = (item) => Boolean(item && item.extension_attributes && item.extension_attributes.is_gift);

function normalize(json) {
  const products = json && json.products;
  if (!products || typeof products !== 'object') return null;
  for (const g of ['in_stock', 'in_hub', 'backorder', 'unavailable']) {
    if (!Array.isArray(products[g])) products[g] = [];
  }
  return products;
}

function takeLastRegular(products) {
  for (let i = products.in_stock.length - 1; i >= 0; i--) {
    if (!isGift(products.in_stock[i])) return products.in_stock.splice(i, 1)[0];
  }
  return null;
}

/** Последний обычный товар из in_stock → группа `group` с датой `date()`. */
function moveLast(group, date) {
  return (json) => {
    const products = normalize(json);
    if (!products) return 'no products';
    const item = takeLastRegular(products);
    if (!item) return 'no regular item in in_stock';
    item.date_available_to_order = date();
    products[group].push(item);
    return `moved sku ${item.sku} → ${group}, date ${item.date_available_to_order}`;
  };
}

/** Обычный товар из in_stock с наименьшим qty (при равенстве — последний) — вынуть из in_stock. */
function takeSmallestRegular(products) {
  let idx = -1;
  for (let i = 0; i < products.in_stock.length; i++) {
    const it = products.in_stock[i];
    if (isGift(it)) continue;
    if (idx < 0 || Number(it.qty) <= Number(products.in_stock[idx].qty)) idx = i;
  }
  return idx < 0 ? null : products.in_stock.splice(idx, 1)[0];
}

/** Копия первого обычного товара in_stock как подарок (is_gift, qty 1, цена 0) → группа `group` с датой. */
function addGiftCopy(products, group, date) {
  const src = products.in_stock.find((i) => !isGift(i));
  if (!src) return null;
  const gift = JSON.parse(JSON.stringify(src));
  gift.extension_attributes = { ...(gift.extension_attributes || {}), is_gift: true };
  gift.qty = 1;
  gift.price = 0;
  gift.discount_amount = 0;
  if (typeof gift.item_id === 'number') gift.item_id = gift.item_id + 900000;
  gift.date_available_to_order = date;
  products[group].push(gift);
  return src;
}

/** Ответ как есть, но группы товаров дополнены пустыми массивами (как у остальных cc-сценариев). */
function normalizeOnly(json) {
  return normalize(json) ? 'no patch' : 'no products';
}

let errorCounter = 0;

module.exports = {
  operation: 'calculate-checkout',
  kind: 'rest',
  match: ({ path }) => /\/calculate-checkout/.test(path),
  reset() {
    errorCounter = 0;
  },
  scenarios: {
    'cc-today': {
      description: 'последний обычный товар из in_stock → in_hub, дата = сегодня',
      patch: moveLast('in_hub', () => ymd(0)),
    },
    'cc-later': {
      description: 'последний обычный товар из in_stock → backorder, дата = сегодня + 2 дня',
      patch: moveLast('backorder', () => ymd(2)),
    },
    'cc-nodate-hub': {
      description: 'последний обычный товар из in_stock → in_hub, без даты',
      patch: moveLast('in_hub', () => null),
    },
    'cc-nodate-backorder': {
      description: 'последний обычный товар из in_stock → backorder, без даты',
      patch: moveLast('backorder', () => null),
    },
    'cc-partial': {
      description: 'последний обычный товар из in_stock → unavailable',
      patch: moveLast('unavailable', () => null),
    },
    'cc-unavailable': {
      description: 'все товары из in_stock / in_hub / backorder → unavailable',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        let n = 0;
        for (const g of ['in_stock', 'in_hub', 'backorder']) {
          for (const item of products[g]) {
            item.date_available_to_order = null;
            products.unavailable.push(item);
            n++;
          }
          products[g] = [];
        }
        return `moved ${n} items → unavailable`;
      },
    },
    'cc-gift-later': {
      description: 'копия первого товара in_stock как подарок (is_gift) → backorder, дата = сегодня + 2 дня',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const src = products.in_stock.find((i) => !isGift(i));
        if (!src) return 'no regular item in in_stock';
        const gift = JSON.parse(JSON.stringify(src));
        gift.extension_attributes = { ...(gift.extension_attributes || {}), is_gift: true };
        gift.qty = 1;
        gift.price = 0;
        gift.discount_amount = 0;
        if (typeof gift.item_id === 'number') gift.item_id = gift.item_id + 900000;
        gift.date_available_to_order = ymd(2);
        products.backorder.push(gift);
        return `added gift copy of sku ${src.sku} → backorder, date ${gift.date_available_to_order}`;
      },
    },
    'cc-later-partial': {
      description:
        'обычный товар in_stock с наименьшим qty → unavailable; следующий по qty → backorder, дата = завтра (AC-006: 14 + 5 + 1 → «19 из 20»)',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const gone = takeSmallestRegular(products);
        if (!gone) return 'no regular item in in_stock';
        gone.date_available_to_order = null;
        products.unavailable.push(gone);
        const later = takeSmallestRegular(products);
        if (!later) return `moved sku ${gone.sku} (qty ${gone.qty}) → unavailable; no second regular item for backorder`;
        later.date_available_to_order = ymd(1);
        products.backorder.push(later);
        return `sku ${gone.sku} (qty ${gone.qty}) → unavailable; sku ${later.sku} (qty ${later.qty}) → backorder, date ${later.date_available_to_order}`;
      },
    },
    'cc-today-later': {
      description: 'последний обычный товар in_stock → backorder (сегодня + 2 дня), предпоследний → in_hub (сегодня)',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const later = takeLastRegular(products);
        if (!later) return 'no regular item in in_stock';
        later.date_available_to_order = ymd(2);
        products.backorder.push(later);
        const today = takeLastRegular(products);
        if (!today) return `moved sku ${later.sku} → backorder; no second regular item for in_hub`;
        today.date_available_to_order = ymd(0);
        products.in_hub.push(today);
        return `sku ${later.sku} → backorder ${later.date_available_to_order}; sku ${today.sku} → in_hub ${today.date_available_to_order}`;
      },
    },
    'cc-gift-now': {
      description: 'копия первого обычного товара in_stock как подарок (is_gift, qty 1, цена 0) → in_stock',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const src = addGiftCopy(products, 'in_stock', null);
        return src ? `added gift copy of sku ${src.sku} → in_stock` : 'no regular item in in_stock';
      },
    },
    'cc-gift-agg': {
      description:
        'как cc-gift-now (копия первого обычного товара как подарок → in_stock) плюс totals.items_qty = сумма qty ' +
        'всех товаров вместе с подарком: К1 3 × 1 шт → агрегат 4 при сумме обычных 3. Различает подсчёт N по ' +
        'products.* без подарков и чтение totals.items_qty (ТЗ § 4); NOT PREPARED — нет totals или агрегат совпал',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const src = addGiftCopy(products, 'in_stock', null);
        if (!src) return 'no regular item in in_stock';
        const items = ['in_stock', 'in_hub', 'backorder', 'unavailable'].flatMap((g) => products[g]);
        const qty = (list) => list.reduce((s, i) => s + Number((i && i.qty) || 0), 0);
        const regular = qty(items.filter((i) => !isGift(i)));
        const total = qty(items);
        const head = `added gift copy of sku ${src.sku} → in_stock`;
        if (!json.totals || typeof json.totals !== 'object') {
          return `${head}; NOT PREPARED: нет totals — агрегат не выставлен; regular qty = ${regular}`;
        }
        const was = json.totals.items_qty;
        json.totals.items_qty = total;
        const same = total === regular ? '; NOT PREPARED: агрегат совпал с суммой обычных' : '';
        return `${head}; totals.items_qty ${was} → ${total}; regular qty (без подарков, все группы) = ${regular}${same}`;
      },
    },
    'cc-nodate-two': {
      description:
        'два последних обычных товара in_stock → backorder без даты: две строки без date_available_to_order в одном ' +
        'ответе (диагностика М-8, RGA-1940); NOT PREPARED — меньше двух обычных товаров',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const first = takeLastRegular(products);
        const second = takeLastRegular(products);
        const moved = [first, second].filter(Boolean);
        for (const item of moved) {
          item.date_available_to_order = null;
          products.backorder.push(item);
        }
        const list = moved.map((i) => `${i.sku}×${i.qty}`).join(', ');
        if (moved.length < 2) {
          return `moved [${list}] → backorder без даты; NOT PREPARED: меньше двух обычных товаров в in_stock`;
        }
        return `moved [${list}] → backorder без даты (2 строки без date_available_to_order)`;
      },
    },
    'cc-gift-partial': {
      description:
        'последний обычный товар in_stock → unavailable, копия первого оставшегося обычного товара как подарок → in_stock (AC-014)',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const gone = takeLastRegular(products);
        if (!gone) return 'no regular item in in_stock';
        gone.date_available_to_order = null;
        products.unavailable.push(gone);
        const src = addGiftCopy(products, 'in_stock', null);
        if (!src) return `moved sku ${gone.sku} → unavailable; no regular item left for gift copy`;
        return `sku ${gone.sku} → unavailable; added gift copy of sku ${src.sku} → in_stock`;
      },
    },
    'cc-all-now': {
      description:
        'все товары из in_hub / backorder / unavailable → in_stock без даты: «всё в наличии» в любой аптеке ' +
        '(«N товаров в наличии» в штуках, склонение; RGA-1940 проход 2)',
      patch(json) {
        const products = normalize(json);
        if (!products) return 'no products';
        const moved = [];
        for (const g of ['in_hub', 'backorder', 'unavailable']) {
          for (const item of products[g]) {
            item.date_available_to_order = null;
            products.in_stock.push(item);
            moved.push(`${item.sku}×${item.qty}`);
          }
          products[g] = [];
        }
        const regularQty = products.in_stock.filter((i) => !isGift(i)).reduce((s, i) => s + Number(i.qty || 0), 0);
        return `moved ${moved.length} items → in_stock [${moved.join(', ')}]; regular qty in_stock = ${regularQty}`;
      },
    },
    'cc-error-alt': {
      description: 'нечётные запросы → HTTP 500, чётные — как есть (ошибка → «Повторить» → успех); счётчик — POST /control/reset',
      before() {
        errorCounter++;
        if (errorCounter % 2 === 1) {
          return {
            status: 500,
            body: '{"message":"RGA-1940 mock error"}',
            action: `HTTP 500 (call #${errorCounter})`,
          };
        }
        return null;
      },
      patch: normalizeOnly,
    },
    'cc-slow': {
      description: 'как есть, но ответ задерживается на 5 с (видно состояние загрузки)',
      delayMs: 5000,
      patch: normalizeOnly,
    },
  },
};
