'use strict';
// Общие помощники сценариев.

// Дата «сегодня» считается по часовому поясу эмулятора (у Pixel_6a — GMT), а не хоста (UTC+8):
// приложение сравнивает календарный день с DateTime.now() устройства. Сдвиг — env DEVICE_TZ_OFFSET_HOURS.
const DEVICE_TZ_OFFSET_HOURS = Number(process.env.DEVICE_TZ_OFFSET_HOURS || 0);

/** Дата YYYY-MM-DD по часам устройства со сдвигом в днях. */
function ymd(offsetDays) {
  const d = new Date(Date.now() + DEVICE_TZ_OFFSET_HOURS * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** Матчер GraphQL-операции по имени в теле запроса (регистр важен). */
function graphqlOperation(re) {
  return ({ path, bodyText }) => /^\/graphql/.test(path) && re.test(bodyText);
}

module.exports = { ymd, graphqlOperation };
