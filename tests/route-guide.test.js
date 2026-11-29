'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function element(hidden = false) {
  const classes = new Set(hidden ? ['hidden'] : []);
  const attributes = {};
  const handlers = {};
  return {
    textContent: '', disabled: false, hidden: false, href: '', dataset: {},
    classList: {
      add: value => classes.add(value),
      remove: value => classes.delete(value),
      contains: value => classes.has(value),
      toggle(value, force) {
        const enabled = force === undefined ? !classes.has(value) : force;
        if (enabled) classes.add(value); else classes.delete(value);
      }
    },
    addEventListener: (type, handler) => { handlers[type] = handler; },
    click() { if (!this.disabled) handlers.click?.(); },
    setAttribute: (name, value) => { attributes[name] = value; },
    getAttribute: name => attributes[name],
    removeAttribute: name => { delete attributes[name]; }
  };
}

async function app(geolocation) {
  const ids = Object.fromEntries([
    'route-locate', 'route-location', 'route-guidance', 'route-recommendation',
    'route-detail', 'route-navigate', 'tab-scan', 'tab-charge'
  ].map(id => [id, element(id === 'tab-charge')]));
  const buttons = ['CHG-001', 'CHG-002', 'CHG-003'].map(id => {
    const button = element();
    const span = element();
    button.dataset.routeStation = id;
    button.querySelector = () => span;
    return button;
  });
  const document = {
    getElementById: id => ids[id] || null,
    querySelectorAll: selector => selector === '[data-route-station]' ? buttons
      : selector === '.mobile-tab' ? [ids['tab-scan'], ids['tab-charge']] : []
  };
  const window = { addEventListener() {}, removeEventListener() {} };
  const localStorage = { getItem: () => null, setItem() {} };
  const context = vm.createContext({
    document, window, localStorage, navigator: { geolocation }, console, structuredClone,
    setInterval: () => 1, setTimeout, clearTimeout, URLSearchParams
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  return { context, ids, buttons };
}

function gps() {
  const requests = [];
  return {
    requests,
    getCurrentPosition(success, fail, options) { requests.push({ success, fail, options }); }
  };
}

test('requests fresh GPS on load, on reopening and on refresh, and routes from each fix', async () => {
  const location = gps();
  const { context, ids, buttons } = await app(location);
  assert.equal(location.requests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(location.requests[0].options)),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  vm.runInContext("switchMobileTab('charge'); switchMobileTab('scan')", context);
  assert.equal(location.requests.length, 1, 'overlapping requests must be avoided');
  location.requests[0].success({ coords: { latitude: 24.919, longitude: 67.094 } });
  assert.match(ids['route-location'].textContent, /Live GPS active.*24\.91900, 67\.09400/);
  assert.match(ids['route-guidance'].textContent, /nearest station by straight line/);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  let link = new URL(ids['route-navigate'].href);
  assert.equal(link.searchParams.get('origin'), '24.919,67.094');
  assert.equal(link.searchParams.get('destination'), '24.9204,67.0944');
  buttons[2].click();
  link = new URL(ids['route-navigate'].href);
  assert.equal(link.searchParams.get('destination'), '24.827,67.0311');
  vm.runInContext("switchMobileTab('charge'); switchMobileTab('scan')", context);
  assert.equal(location.requests.length, 2);
  location.requests[1].success({ coords: { latitude: 24.861, longitude: 67.064 } });
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true');
  link = new URL(ids['route-navigate'].href);
  assert.equal(link.searchParams.get('origin'), '24.861,67.064');
  assert.equal(link.searchParams.get('destination'), '24.8615,67.0642');
  ids['route-locate'].click();
  assert.equal(location.requests.length, 3);
});

test('denied or invalid GPS returns to a labeled example origin without disabling station choices', async () => {
  const location = gps();
  const { ids, buttons } = await app(location);
  location.requests[0].success({ coords: { latitude: 24.919, longitude: 67.094 } });
  ids['route-locate'].click();
  location.requests[1].fail({ code: 1 });
  assert.match(ids['route-location'].textContent, /permission denied.*example origin/i);
  assert.match(ids['route-guidance'].textContent, /enable GPS.*example Clifton/i);
  assert.equal(ids['route-locate'].disabled, false);
  buttons[1].click();
  const link = new URL(ids['route-navigate'].href);
  assert.equal(link.searchParams.get('origin'), '24.82,67.03');
  assert.equal(link.searchParams.get('destination'), '24.8615,67.0642');
  ids['route-locate'].click();
  location.requests[2].success({ coords: { latitude: 500, longitude: 0 } });
  assert.match(ids['route-location'].textContent, /invalid GPS location/i);
  assert.equal(ids['route-locate'].disabled, false);
});

test('unavailable GPS and synchronous errors show actionable fallback guidance', async () => {
  const unavailable = await app(undefined);
  assert.match(unavailable.ids['route-location'].textContent, /GPS unavailable.*example origin/i);
  assert.equal(unavailable.ids['route-locate'].disabled, false);
  const throwing = await app({ getCurrentPosition() { throw new Error('unavailable'); } });
  assert.match(throwing.ids['route-location'].textContent, /GPS request failed.*example origin/i);
  assert.equal(throwing.ids['route-locate'].disabled, false);
});
