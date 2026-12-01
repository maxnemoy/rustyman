# Каталог подмен Риглы

Операция → как подменить → готовые сценарии → пример ответа → правила Rustyman. Перед тем как писать новую подмену,
найди операцию здесь. Нет нужного сценария — добавь его в `sidecar/operations/<операция>.js`, шаблон правила в `rules/`
и строку в этот каталог (одним коммитом).

## Как устроено

- **Rustyman** (прокси `:8088`, API `127.0.0.1:8081`) правилом map-remote переписывает запрос в
  `http://127.0.0.1:8099/<сценарий>/<исходный хост>/<исходный путь>`.
- **Сайдкар** `sidecar/router.js` (порт `8099`, env `ROUTER_PORT`) пересылает запрос на TST и патчит **живой** ответ, если
  запрос относится к операции, у которой есть этот сценарий. Остальное (другие операции, неизвестный сценарий) — как есть.
  Статичных тел нет: ответ зависит от корзины, аптек, аккаунта.
- Мёртвый сайдкар при включённом правиле кладёт весь GraphQL (или весь calculate-checkout) — сначала сайдкар, потом правило.
- Правила загружены в Rustyman **выключенными**. Одновременно на один URL-шаблон включено одно правило (срабатывает первое
  подходящее), `toggle_rule.js … on` сам выключает остальные наши правила с тем же `pattern`.
- Правила покрывают TST-хосты Риглы и БЗ: `^https://([a-z0-9-]+[.](?:tst|tst2|tst3|qa|stg|dev)-(?:rigla|budzdorov)[.]ru)/…`.

```bash
# из папки rigla-mocks (скрипты находят operations/ и rules/ относительно себя)
node sidecar/router.js                                   # 1) сайдкар (держать запущенным)
curl -s http://127.0.0.1:8099/health                                     #    {"ok":true}
node sidecar/toggle_rule.js list                         # 2) состояние наших правил — запомнить
node sidecar/toggle_rule.js rga1940-cc-later on
#    … действие в приложении, которое шлёт запрос …
curl -s http://127.0.0.1:8099/control/log                                # 3) что реально подменено
node sidecar/toggle_rule.js all-off                      # 4) вернуть (или правило → off)
```

Прочее: `GET /control/scenarios` — операции и сценарии из кода; `POST /control/reset` — очистить журнал и счётчики;
`toggle_rule.js add <правило>` — загрузить шаблон из `rules/` в Rustyman выключенным (для новых правил);
`toggle_rule.js all-off rga1940-` — выключить только правила с префиксом. Дата «сегодня» в сценариях — по часам
эмулятора (GMT); другой пояс — env `DEVICE_TZ_OFFSET_HOURS`.

## Операции

### `calculate-checkout` (REST)

- **Где:** `/rest/V3/cart/{mine|<guestCartId>}/calculate-checkout[/one-click|/isg|/commercial|/preferential]`
  (`lib/features/common/data/urls/url_order.dart`). Шлётся при открытии оформления, BS-026, «Повторить», пересчёте.
- **Модуль:** `sidecar/operations/calculate_checkout.js`. Правило — шаблон с `(rest/V3/cart/.*calculate-checkout.*)`.
- **Применение:** к **следующему** запросу после включения правила.
- **Пример ответа** (фрагмент: поля, которые трогают сценарии):
  ```json
  {"products": {
    "in_stock":   [{"sku": "101078", "item_id": 5123, "qty": 1, "price": 199, "extension_attributes": {"is_gift": false}}],
    "in_hub":     [{"sku": "64129", "date_available_to_order": "2026-11-30"}],
    "backorder":  [{"sku": "110605", "date_available_to_order": "2026-12-02"}],
    "unavailable": []
  }}
  ```
  Под любым `cc-*` сценарием отсутствующие группы `in_stock/in_hub/backorder/unavailable` дополняются пустыми массивами.

| Сценарий | Правило | Что делает | Откуда |
|---|---|---|---|
| `cc-today` | `rga1940-cc-today` | последний обычный (не подарок) товар `in_stock` → `in_hub`, дата = сегодня | RGA-1940 |
| `cc-later` | `rga1940-cc-later` | последний обычный товар `in_stock` → `backorder`, дата = сегодня + 2 дня | RGA-1940 |
| `cc-nodate-hub` | `rga1940-cc-nodate-hub` | последний обычный товар `in_stock` → `in_hub`, без даты | RGA-1940 |
| `cc-nodate-backorder` | `rga1940-cc-nodate-backorder` | последний обычный товар `in_stock` → `backorder`, без даты | RGA-1940 |
| `cc-partial` | `rga1940-cc-partial` | последний обычный товар `in_stock` → `unavailable` | RGA-1940 |
| `cc-unavailable` | `rga1940-cc-unavailable` | все товары `in_stock/in_hub/backorder` → `unavailable` | RGA-1940 |
| `cc-gift-later` | `rga1940-cc-gift-later` | копия первого обычного товара как подарок (`is_gift`, цена 0, qty 1) → `backorder`, дата +2 дня | RGA-1940 |
| `cc-later-partial` | `mock-cc-later-partial` (не загружено) | обычный товар `in_stock` с наименьшим `qty` → `unavailable`, следующий по `qty` → `backorder`, дата = завтра. Корзина 14 + 5 + 1 шт → «Доступно к заказу 19 из 20» (AC-006). Нужно ≥ 2 обычных товара | RGA-1940 кейсы, проход 1 |
| `cc-today-later` | `mock-cc-today-later` (не загружено) | последний обычный товар `in_stock` → `backorder` (+2 дня), предпоследний → `in_hub` (сегодня): «сегодня» и «позже» одновременно. Нужно ≥ 2 обычных товара | RGA-1940 кейсы, проход 1 |
| `cc-gift-now` | `mock-cc-gift-now` (не загружено) | копия первого обычного товара как подарок (`is_gift`, цена 0, qty 1) → `in_stock` | RGA-1940 кейсы, проход 1 |
| `cc-gift-agg` | `mock-cc-gift-agg` (не загружено) | как `cc-gift-now` (подарок-копия → `in_stock`) плюс `totals.items_qty` = сумма `qty` всех товаров вместе с подарком: К1 3 × 1 шт → агрегат **4** при сумме обычных **3**, К2 20 шт → 21 при 20. Различает «N по `products.*` без подарков» (тест, ТЗ § 4) и чтение агрегата (контроль, базовая сборка). В журнале — агрегат до/после и сумма обычных; `NOT PREPARED`, если `totals` нет или агрегат совпал | RGA-1940 ревью кейсов (TC-37, TC-61, R-11) |
| `cc-nodate-two` | `mock-cc-nodate-two` (не загружено) | два последних обычных товара `in_stock` → `backorder` без даты: две строки без `date_available_to_order` в одном ответе (диагностика М-8). `NOT PREPARED` — меньше двух обычных товаров | RGA-1940 ревью кейсов (TC-80) |
| `cc-gift-partial` | `mock-cc-gift-partial` (не загружено) | последний обычный товар `in_stock` → `unavailable`, копия первого оставшегося обычного товара как подарок → `in_stock`. Корзина 2 × 1 шт → «В наличии 1 из 2» (AC-014). Нужно ≥ 2 обычных товара | RGA-1940 кейсы, проход 1 |
| `cc-all-now` | `mock-cc-all-now` (не загружено) | все товары из `in_hub/backorder/unavailable` → `in_stock` без даты: «всё в наличии» в любой аптеке. Для «N товаров в наличии» в штуках и склонения (корзины 1 / 2 / 5 / 20 / 21 шт). В журнале — перенесённые `sku×qty` и сумма штук обычных товаров | RGA-1940 кейсы, проход 2 (R-11) |
| `cc-error-alt` | `rga1940-cc-error-alt` | нечётные запросы → HTTP 500 `{"message":"RGA-1940 mock error"}` без похода в TST, чётные — как есть. Сброс счётчика — `POST /control/reset` | RGA-1940 |
| `cc-slow` | `rga1940-cc-slow` | ответ как есть, задержка 5 с (видно загрузку) | RGA-1940 |

Правила `mock-cc-*` лежат в `rules/`, но в Rustyman ещё не загружены: перед первым использованием
`toggle_rule.js add mock-cc-<сценарий>` (с ведома пользователя). Проверены без устройства `patch` на синтетическом ответе
(14/5/1 шт) 30.11; `cc-all-now` — там же (14 + 5 + 1 + 1 шт → 21 шт в `in_stock`, подарок не считается);
`cc-gift-agg` (К1 → `items_qty` 3 → 4 при сумме обычных 3; К2 → 20 → 21) и `cc-nodate-two` (К1 → 2 строки `backorder`
без даты; 1 товар → `NOT PREPARED`) — 30.11.

Нужен товар в корзине; для сценариев «последний товар» — минимум один обычный товар в `in_stock`
(иначе в журнале `no regular item in in_stock`).

**Журнал: данные или ошибка.** `no products`, `no regular item in in_stock`, `NOT PREPARED: …` — живой ответ TST не
подходит для сценария (корзина, аптека, аккаунт): подготовить данные, приложение не виновато. `patch failed: …` —
исключение внутри сценария (ошибка подмены). `passthrough` — у операции нет такого сценария. Ошибка без сайдкара (любой статус) — map-remote на мёртвый порт,
см. скилл `rustyman-network-testing`.

### `getPvzQuoteStockOld` (GraphQL) — старый экран «Выберите аптеку»

- **Где:** `modules/graphql_api/lib/main/queries/pvz_quote_stock_old/pvz_quote_stock_old.graphql`; группы `inStockPvz`,
  `backordersAndInStockPvz`, `backordersAll`, `unavialableStockPvz` (опечатка бэка). Шлётся при открытии списка аптек.
- **Модуль:** `sidecar/operations/get_pvz_quote_stock_old.js`. Правило — шаблон на `/graphql`; матчер — имя операции в теле
  (регистр важен), прочие GraphQL-запросы идут как есть.
- **Применение:** к следующему открытию «Выберите аптеку» — экран открыть заново.
- **Пример ответа** (фрагмент):
  ```json
  {"data": {"pvzQuoteByTypeStockAvailable": {
    "items_count": 3,
    "inStockPvz": [{"entity_id": "57907", "stock": "now", "available_items": 3, "date_available_to_order": null}],
    "backordersAndInStockPvz": [], "backordersAll": [],
    "unavialableStockPvz": [{"entity_id": "72", "stock": null, "available_items": 0}]
  }}}
  ```

| Сценарий | Правило | Что делает | Откуда |
|---|---|---|---|
| `card-mix` | `rga1940-card-mix` | `items_count = 3`; доступные аптеки (`inStockPvz` → `backordersAndInStockPvz` → `backordersAll`) по кругу `later 3/3` → `today 3/3` → `now 3/3` → `now 2/3` → `later 2/3` → `today 2/3`; недоступные (`unavialableStockPvz`) — `stock null`, 0 (E02). В журнале — сводка по группам, первые 12 доступных (`entity_id`, группа, видна ли в X/ИСГ, адрес, ожидаемый лейбл) и первые 3 недоступных. X/ИСГ старой карты показывают только `inStockPvz` и `backordersAndInStockPvz` (пометка «X/ИСГ: да»). `NOT PREPARED` — доступных меньше 6 или нет недоступных (E02 не подготовлен) | RGA-1940; today 2/3, адреса, null — ревью кейсов |
| `card-long` | `rga1940-card-long` | `items_count = 20`; все доступные — `later 19/20` (длинный лейбл, многоточие). В журнале — сводка и первые 3 аптеки с адресом | RGA-1940 |
| `card-unknown-stock` | `mock-card-unknown-stock` (не загружено: `toggle_rule.js add mock-card-unknown-stock`) | первая непустая доступная аптека получает `stock = "tomorrow"` — значения нет в enum `PvzStockAvailability` (имитация расширения enum бэком); остальное как есть. В журнале — `entity_id`, группа и адрес подменённой аптеки. Новый запрос `getPvzQuoteStock` не трогает | RGA-1940, диагностика вне приёмки (В-12: значение вне схемы чинит бэк) |

Схема разрешает `null`-элементы в группах (`[PvzStockItem]`): все три сценария их пропускают и считают (`null skipped`),
как плоская подмена новой карты. Проверено 30.11 вызовом `patch` на синтетическом входе
(`inStockPvz: [null, {entity_id: 1}]`, `null` во всех группах, ответ с `errors` без корня) и на сохранённом ответе TST БЗ
(локальная выгрузка `resp_bz_app_query.json`: 524 доступных, 352 недоступных).

### `getPvzQuoteStock` (GraphQL) — новая карта аптек, плоский `pharmacies[]`

- **Где:** `modules/graphql_api/lib/main/queries/pvz_quote_stock/pvz_quote_stock.graphql`. Схема разрешает `null`-элементы
  `pharmacies[]`, приложение и сайдкар их пропускают. На БЗ новой карты нет.
- **Модуль:** `sidecar/operations/get_pvz_quote_stock.js`; матчер `getPvzQuoteStock(?!Old)` — старый запрос не трогает.
- **Применение:** к следующему открытию карты/списка аптек.
- **Пример ответа** (фрагмент):
  ```json
  {"data": {"pvzQuoteByTypeStockAvailable": {
    "items_count": 3,
    "pharmacies": [{"entity_id": "57907", "stock": "later", "available_items": 3}, null]
  }}}
  ```

| Сценарий | Правило | Что делает | Откуда |
|---|---|---|---|
| `card-flat-mix` | `rga1940-card-flat-mix` | `items_count = 3`; аптеки по кругу `later 3/3` → `today 3/3` → `now 3/3` → `now 2/3` → `later 2/3` → `today 2/3` → `null 0/3` (E02) — цикл `card-mix` плюс `null`. Позиция = номер непустой аптеки % 7; в журнале первые 14 `entity_id` с лейблом | RGA-1940 И-9 |
| `card-flat-long` | `rga1940-card-flat-long` | `items_count = 20`; все аптеки — `later 19/20` | RGA-1940 И-9 |

Все правила на `/graphql` (`card-*`) взаимоисключающие: включение одного выключает остальные.

## Как добавить сценарий

1. Операция есть — новый ключ в `scenarios` её модуля: `description` + один из хуков:
   `patch(json, ctx)` (правка живого ответа при 200, вернуть строку для журнала), `before(ctx)` (вернуть
   `{status, body, action}` — ответ без похода в TST, или `null`), `delayMs`.
   Операции нет — новый файл `sidecar/operations/<операция>.js` (`operation`, `kind`, `match`, `scenarios`); для GraphQL
   матчер `graphqlOperation(/имяОперации/)` из `_shared.js`. Структуру сверяй с `.graphql` в
   `modules/graphql_api/lib/main/queries/`.
2. Имя сценария — короткое, уникальное в рамках операции, по-английски через дефис (`cc-…`, `card-…`).
3. Шаблон правила — `rules/<имя правила>.json` (новые — `mock-<сценарий>`; старые `rga1940-*` не переименовывать — они
   уже загружены в Rustyman), `enabled: false`, `target` — `http://127.0.0.1:8099/<сценарий>/${1}/…`. Загрузить —
   `toggle_rule.js add <имя>` (с ведома пользователя: это правка конфига Rustyman).
4. Проверка без устройства: `node -e "require('./sidecar/router.js')"` и прогон `patch` на сохранённом ответе;
   на устройстве — по `/control/log`.
5. Строка в таблицу операции выше с источником (задача).
