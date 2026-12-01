import { createServer } from 'node:http';
import { ADDRESS_RE, toAddress } from '#src/utils/to-address.js';
import {
  renderContractPage,
  renderDiffPage,
  renderIndexPage,
  renderMessagePage,
  renderStoragePage,
} from './pages.js';

/**
 * @import { IncomingMessage, Server, ServerResponse } from 'node:http'
 * @import { ContractExplorer } from '#src/app/contract-explorer.js'
 * @import { Address, Hex } from '#src/app/domain/types.ts'
 * @import { Logger } from '#src/utils/logger.ts'
 */

/**
 * @typedef {Object} WebConfig
 * @property {string} host        interface that the server listens on
 * @property {number} port        0: any free port
 * @property {string} explorerUrl block explorer base URL without the last slash
 * @property {number} pageSize    contracts on one page of the list
 */

/**
 * Answer to one request.
 * @typedef {Object} PageResponse
 * @property {number} status
 * @property {string} [html]
 * @property {Record<string, string>} [headers]
 */

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  // the pages show text that comes from contract code: no script may run and nothing may load
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/**
 * @param {string} message
 * @returns {PageResponse}
 */
const createNotFound = (message) => ({
  status: 404,
  html: renderMessagePage({ title: 'Not found', message }),
});

/** Hashed key of a storage slot: 32 bytes. */
const STORAGE_KEY_RE = /^0x[0-9a-f]{64}$/;

/**
 * @param {string | undefined} text
 * @returns {Address | null} null if the text is not an address
 */
const parseAddress = (text) => (text && ADDRESS_RE.test(text) ? toAddress(text) : null);

/**
 * Serves the contract pages over HTTP: the list of the kept contracts, the page of a contract
 * and the diff of two contracts. The pages are read-only and have no login.
 */
export class WebAdapter {
  #config;
  #logger;
  #explorer;
  /** @type {Server | null} */
  #server = null;

  /**
   * @param {Object} param
   * @param {WebConfig} param.config
   * @param {Logger} param.logger
   * @param {Pick<ContractExplorer, 'listContracts' | 'getContract' | 'getContractView' | 'getStorageView' | 'getDiffView'>} param.explorer
   */
  constructor({ config, logger, explorer }) {
    this.#config = config;
    this.#logger = logger;
    this.#explorer = explorer;
  }

  /** Port that the server listens on; 0 before start. */
  get port() {
    const address = this.#server?.address();
    return address && typeof address === 'object' ? address.port : 0;
  }

  /**
   * Starts to accept requests.
   * @returns {Promise<void>}
   * @throws if the port is not free
   */
  async start() {
    const server = createServer(this.#handleRequest);
    this.#server = server;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#config.port, this.#config.host, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    });
    this.#logger.info({ host: this.#config.host, port: this.port }, 'Web adapter started');
  }

  /**
   * Stops to accept requests and closes the open connections.
   * @returns {Promise<void>}
   */
  async stop() {
    const server = this.#server;
    if (!server?.listening) return;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }

  /**
   * An error here is a defect of a page, not of the tracker: the request gets 500 and the
   * scan of the blocks goes on.
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   */
  #handleRequest = (req, res) => {
    this.#respond(req)
      .catch((err) => {
        this.#logger.error({ err, url: req.url }, 'Failed to serve a page');
        const html = renderMessagePage({
          title: 'Error',
          message: 'The page could not be built. The reason is in the log of the tracker.',
        });
        return /** @type {PageResponse} */ ({ status: 500, html });
      })
      .then(({ status, html = '', headers }) => {
        res.writeHead(status, { ...PAGE_HEADERS, ...headers });
        res.end(req.method === 'HEAD' ? undefined : html);
      });
  };

  /**
   * @param {IncomingMessage} req
   * @returns {Promise<PageResponse>}
   */
  async #respond(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return { status: 405, headers: { allow: 'GET, HEAD' } };
    }
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (!url) return createNotFound('This address is not a page of the tracker.');
    const [section, ...args] = url.pathname.split('/').filter(Boolean);

    if (section === undefined) return this.#serveIndex(url.searchParams.get('page'));
    const address = parseAddress(args[0]);
    if (section === 'contract' && args.length === 1 && address) return this.#serveContract(address);
    if (section === 'contract' && args.length === 2 && args[1] === 'storage' && address) {
      return this.#serveStorage(address, url.searchParams.get('start'));
    }
    if (section === 'diff' && args.length === 1 && address) {
      return this.#redirectToMatchDiff(address);
    }
    const baseAddress = parseAddress(args[1]);
    if (section === 'diff' && args.length === 2 && address && baseAddress) {
      return this.#serveDiff(address, baseAddress);
    }
    return createNotFound('This address is not a page of the tracker.');
  }

  /** @returns {{ explorerUrl: string, now: number }} */
  #createContext() {
    return { explorerUrl: this.#config.explorerUrl, now: Date.now() };
  }

  /**
   * @param {string | null} pageText value of the `page` query parameter
   * @returns {PageResponse}
   */
  #serveIndex(pageText) {
    const { pageSize } = this.#config;
    const page = pageText !== null && /^[1-9]\d{0,6}$/.test(pageText) ? Number(pageText) : 1;
    const list = this.#explorer.listContracts({ limit: pageSize, offset: (page - 1) * pageSize });
    return {
      status: 200,
      html: renderIndexPage({ ...list, page, pageSize }, this.#createContext()),
    };
  }

  /**
   * @param {Address} address
   * @returns {Promise<PageResponse>}
   */
  async #serveContract(address) {
    const view = await this.#explorer.getContractView(address);
    if (!view) return createNotFound(`${address} is not a recorded contract.`);
    return { status: 200, html: renderContractPage(view, this.#createContext()) };
  }

  /**
   * @param {Address} address
   * @returns {PageResponse}
   */
  #redirectToMatchDiff(address) {
    const contract = this.#explorer.getContract(address);
    if (!contract) return createNotFound(`${address} is not a recorded contract.`);
    if (!contract.matchAddress) {
      return createNotFound(`${address} had no match at its creation, so it has no diff.`);
    }
    return { status: 302, headers: { location: `/diff/${address}/${contract.matchAddress}` } };
  }

  /**
   * Reads the storage from the node: the page is opened by the button of the contract page.
   * @param {Address} address
   * @param {string | null} startText value of the `start` query parameter
   * @returns {Promise<PageResponse>}
   */
  async #serveStorage(address, startText) {
    const startKey =
      startText !== null && STORAGE_KEY_RE.test(startText) ? /** @type {Hex} */ (startText) : null;
    const view = await this.#explorer.getStorageView(address, startKey);
    if (!view) return createNotFound(`${address} is not a recorded contract.`);
    return { status: 200, html: renderStoragePage(view, this.#createContext()) };
  }

  /**
   * @param {Address} address
   * @param {Address} baseAddress
   * @returns {Promise<PageResponse>}
   */
  async #serveDiff(address, baseAddress) {
    const result = await this.#explorer.getDiffView(address, baseAddress);
    if (!result.ok) return createNotFound(`No diff: ${result.reason}.`);
    return { status: 200, html: renderDiffPage(result.view, this.#createContext()) };
  }
}
