'use strict';
// GraphQL getPvzQuoteStock — новая карта аптек, плоский pharmacies[]. Патчит живой ответ TST.
// Источник: RGA-1940 (И-9). Матчер не цепляет getPvzQuoteStockOld.
const { graphqlOperation } = require('./_shared');
const { MIX } = require('./get_pvz_quote_stock_old');

// Цикл старой подмены (6 состояний, включая today 2/3) плюс null 0/3: порядок 7 состояний прежний.
const MIX_FLAT = [...MIX, { stock: null, available: 0, label: 'E02 серый «Недоступно»' }];

/** Корень ответа и непустые аптеки (схема разрешает null-элементы `[PvzListStockItem]`, приложение их пропускает). */
function prepare(json) {
  const root = json && json.data && json.data.pvzQuoteByTypeStockAvailable;
  if (!root || !Array.isArray(root.pharmacies)) return null;
  return { root, list: root.pharmacies.filter((pvz) => pvz && typeof pvz === 'object') };
}

module.exports = {
  operation: 'getPvzQuoteStock',
  kind: 'graphql',
  match: graphqlOperation(/getPvzQuoteStock(?!Old)/),
  scenarios: {
    'card-flat-mix': {
      description:
        'items_count = 3; аптеки по кругу: later 3/3, today 3/3, now 3/3, now 2/3, later 2/3, today 2/3, null 0/3 (E02); ' +
        'пустые элементы pharmacies[] пропускаются; номер в цикле = порядковый номер непустой аптеки % 7; ' +
        'в журнале — первые 14 entity_id с ожидаемым лейблом',
      patch(json) {
        const p = prepare(json);
        if (!p) return 'no pvzQuoteByTypeStockAvailable.pharmacies';
        p.root.items_count = 3;
        p.list.forEach((pvz, i) => {
          const c = MIX_FLAT[i % MIX_FLAT.length];
          pvz.stock = c.stock;
          pvz.available_items = c.available;
        });
        const sample = p.list.slice(0, 14).map((x, i) => `${x.entity_id}: ${MIX_FLAT[i % MIX_FLAT.length].label}`);
        return `card-flat-mix: ${p.list.length} pvz; first: ${sample.join(' | ')}`;
      },
    },
    'card-flat-long': {
      description: 'items_count = 20; все аптеки — later 19/20 (длинный лейбл)',
      patch(json) {
        const p = prepare(json);
        if (!p) return 'no pvzQuoteByTypeStockAvailable.pharmacies';
        p.root.items_count = 20;
        for (const pvz of p.list) {
          pvz.stock = 'later';
          pvz.available_items = 19;
        }
        return `card-flat-long: ${p.list.length} pvz → later 19/20`;
      },
    },
  },
};
