import pino from 'pino';
import pinoPretty from 'pino-pretty';

/**
 * @import { Logger } from '#src/utils/logger.ts'
 */

// pino serializes objects with JSON.stringify, and it has no branch for bigint: each bigint
// field throws a TypeError that pino must catch.
BigInt.prototype.toJSON = function () {
  return this.toString();
};

/**
 * Creates the logger on top of pino.
 *
 * - `pretty: false` — JSON lines to stdout, for a process manager or a log collector.
 * - `pretty: true` — synchronous colored output to the console with `pino-pretty` as the
 *   destination stream (not as a worker: the output would become asynchronous).
 *
 * @param {Object} param
 * @param {string} [param.level] lowest level of the records
 * @param {boolean} [param.pretty]
 * @returns {Logger}
 */
export const createLogger = ({ level = 'info', pretty = true } = {}) => {
  const options = { level, serializers: { error: pino.stdSerializers.err } };
  if (!pretty) {
    return pino({ ...options, base: null, timestamp: pino.stdTimeFunctions.isoTime });
  }

  const stream = pinoPretty({
    colorize: true,
    sync: true,
    translateTime: 'SYS:standard',
    ignore: 'pid,hostname',
  });
  return pino(options, stream);
};
