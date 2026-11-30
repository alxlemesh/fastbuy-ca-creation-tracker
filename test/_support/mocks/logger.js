/** @type {import('#src/utils/logger.ts').Logger} */
export const mockLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child() {
    return mockLogger;
  },
};

/**
 * @typedef LogRecord
 * @property {string} level
 * @property {Record<string, any>} obj
 * @property {string} msg
 */

/**
 * Logger that keeps its calls: a test checks that a decision can be explained from the log.
 * `child` returns the same instance, so the records of the children are in the same list.
 * @returns {import('#src/utils/logger.ts').Logger & { records: LogRecord[], find: (msg: string) => LogRecord, has: (msg: string) => boolean }}
 */
export const createRecordingLogger = () => {
  /** @type {LogRecord[]} */
  const records = [];
  /** @param {string} level */
  const record =
    (level) =>
    (/** @type {any[]} */ ...args) => {
      const [obj, msg = ''] = typeof args[0] === 'string' ? [{}, args[0]] : args;
      records.push({ level, obj, msg });
    };

  const logger = {
    records,
    /**
     * A miss fails the test: an empty result would hide a renamed message.
     * @param {string} msg
     */
    find: (msg) => {
      const found = records.find((r) => r.msg === msg);
      if (found) return found;
      throw new Error(`no record "${msg}"; recorded: ${records.map((r) => r.msg).join(' | ')}`);
    },
    /** @param {string} msg */
    has: (msg) => records.some((r) => r.msg === msg),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    fatal: record('fatal'),
    child: () => logger,
  };
  return logger;
};
