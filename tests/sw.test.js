'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function worker() {
  const handlers = {};
  const stores = new Map();
  const deleted = [];
  let fetchRequest = async () => { throw new Error('offline'); };
  const caches = {
    async open(name) {
      if (!stores.has(name)) {
        const entries = new Map();
        stores.set(name, {
          entries,
          async addAll(urls) {
            for (const url of urls) {
              const file = path.resolve(__dirname, '..', url.split('?')[0]);
              if (!fs.existsSync(file)) throw new Error(`Missing shell asset: ${url}`);
              entries.set(url, new Response(url));
            }
          },
          async match(request) { return entries.get(typeof request === 'string' ? request : request.url); }
        });
      }
      return stores.get(name);
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { deleted.push(name); return stores.delete(name); }
  };
  const self = {
    location: { origin: 'https://example.test' },
    addEventListener(type, handler) { handlers[type] = handler; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), {
    self, caches, URL, Response, fetch: request => fetchRequest(request)
  });
  return {
    handlers, caches, stores, deleted,
    setFetch(fn) { fetchRequest = fn; }
  };
}

async function lifetime(handler) {
  let pending;
  handler({ waitUntil(promise) { pending = promise; } });
  await pending;
}

function request(url, options = {}) {
  return { url, method: 'GET', mode: options.mode || 'cors', headers: new Headers(options.headers) };
}

test('install precaches the shell and activate removes only old app caches', async () => {
  const w = worker();
  await w.caches.open('rideasevx-shell-old');
  await w.caches.open('unrelated-cache');
  await lifetime(w.handlers.install);
  await lifetime(w.handlers.activate);
  assert.deepEqual(w.deleted, ['rideasevx-shell-old']);
  const active = [...w.stores.keys()].find(name => name.startsWith('rideasevx-shell-'));
  const cache = await w.caches.open(active);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const appScript = html.match(/<script src="(app\.js\?[^"]+)"/)[1];
  const stylesheet = html.match(/<link rel="stylesheet" href="(style\.css\?[^"]+)"/)[1];
  assert.ok(await cache.match('./index.html'));
  assert.ok(await cache.match(`./${appScript}`));
  assert.ok(await cache.match(`./${stylesheet}`));
  assert.ok(w.stores.has('unrelated-cache'));
});

test('offline navigation uses the current shell or returns an explicit 503', async () => {
  const w = worker();
  const nav = request('https://example.test/voltsync-ev/?scan=1', { mode: 'navigate' });
  async function response() {
    let result;
    w.handlers.fetch({ request: nav, respondWith(promise) { result = promise; } });
    return result;
  }
  assert.equal((await response()).status, 503);
  await lifetime(w.handlers.install);
  assert.equal(await (await response()).text(), './index.html');
  w.setFetch(async () => new Response('fresh page'));
  assert.equal(await (await response()).text(), 'fresh page');
});

test('range and cross-origin requests bypass the worker', () => {
  const w = worker();
  let handled = false;
  const respondWith = () => { handled = true; };
  w.handlers.fetch({ request: request('https://example.test/audio', { headers: { range: 'bytes=0-9' } }), respondWith });
  w.handlers.fetch({ request: request('https://other.test/library.js'), respondWith });
  assert.equal(handled, false);
});
