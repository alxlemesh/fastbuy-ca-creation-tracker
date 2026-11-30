export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Каноничный вид адреса в проекте — нижний регистр. Приводит и сужает тип.
 * @param {string} value
 * @returns {`0x${Lowercase<string>}`}
 */
export const toAddress = (value) => /** @type {`0x${Lowercase<string>}`} */ (value.toLowerCase());
