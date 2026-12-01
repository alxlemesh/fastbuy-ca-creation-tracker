/**
 * Escapes a text for HTML: for a Telegram message in the HTML parse mode and for a web page,
 * in an element and in an attribute value in double quotes.
 * @param {string} text
 */
export const escapeHtml = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** @param {string} address */
export const shortenAddress = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** @param {number} value */
export const formatNumber = (value) => value.toLocaleString('en-US');

/**
 * @param {number} score 0..1
 * @returns {string} percent with one decimal; 100% only for the exact 1
 */
export const formatScore = (score) => {
  if (score >= 1) return '100%';
  return `${Math.min(score * 100, 99.9).toFixed(1)}%`;
};

/**
 * @param {number} seconds
 * @returns {string} the two largest units, for example `3h 12m`
 */
export const formatDuration = (seconds) => {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
};

/**
 * @param {number} blockTime unix time, seconds; 0 if unknown
 * @param {number} now ms
 */
export const formatAge = (blockTime, now) =>
  blockTime > 0 ? `${formatDuration(now / 1000 - blockTime)} ago` : 'age unknown';
