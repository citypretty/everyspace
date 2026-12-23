// @ts-check
// Node only: the client with an on-disk cache under <repo>/.cache/es-datakit/. The folder ignores itself for git.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createClient } from './http.js';

export const CACHE_DIR = fileURLToPath(new URL('../../.cache/es-datakit/', import.meta.url));

/** One JSON file per URL+params: {url, fetched_at, etag, last_modified, data}. */
export function diskCache(dir = CACHE_DIR) {
  const file = (/** @type {string} */ k) => join(dir, `${createHash('sha256').update(k).digest('hex')}.json`);
  return {
    async get(/** @type {string} */ k) {
      try { return JSON.parse(await readFile(file(k), 'utf8')); } catch { return null; }
    },
    async set(/** @type {string} */ k, /** @type {any} */ v) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '.gitignore'), '*\n');
      const tmp = `${file(k)}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(v));
      await rename(tmp, file(k));
    },
  };
}

/** @param {Parameters<typeof createClient>[0]} [opts] */
export const createNodeClient = (opts = {}) => createClient({ cache: diskCache(), userAgent: 'EverySpace-datakit', ...opts });
