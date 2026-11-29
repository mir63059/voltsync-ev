'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function app() {
  const document = { getElementById: () => null, querySelectorAll: () => [] };
  const window = { addEventListener() {}, removeEventListener() {} };
  const localStorage = { getItem: () => null, setItem() {} };
  const context = vm.createContext({
    document, window, localStorage, navigator: {}, console, structuredClone,
    setInterval: () => 1, setTimeout, clearTimeout, URLSearchParams
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  vm.runInContext('renderAll = () => {}', context);
  return { context, state: vm.runInContext('state', context), route: vm.runInContext('routeGuide', context) };
}

const legacy = [
  { id: 'CHG-001', name: 'Main Gate', latitude: 0, longitude: 0, status: 'charging', voltage: 68 },
  { id: 'CHG-002', name: 'Shopping Mall', latitude: 0, longitude: 0, status: 'offline' },
  { id: 'CHG-003', name: 'Airport Express', latitude: 0, longitude: 0, status: 'online' },
  { id: 'CHG-004', name: 'Other', latitude: 10, longitude: 20, status: 'disabled' }
];
const expected = [
  ['Gulshan-e-Iqbal Hub', 24.9204, 67.0944],
  ['Shahrah-e-Faisal Express Point', 24.8615, 67.0642],
  ['Clifton Fast Dock', 24.8270, 67.0311]
];

test('Supabase station loads replace legacy metadata without replacing live status or other stations', async () => {
  const { context, state, route } = await app();
  state.configured = true;
  state.session = null;
  state.supabase = {
    from(table) {
      if (table === 'stations') return { select: () => ({ order: async () => ({ data: legacy, error: null }) }) };
      if (table === 'system_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      throw new Error(`Unexpected table: ${table}`);
    }
  };
  await vm.runInContext('loadSupabaseData()', context);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual([state.chargers[i].name, state.chargers[i].latitude, state.chargers[i].longitude], expected[i]);
    assert.equal(state.chargers[i].status, legacy[i].status);
    assert.equal(route.loadedIds.has(legacy[i].id), true);
  }
  assert.equal(state.chargers[0].voltage, 68);
  assert.deepEqual(state.chargers[3], legacy[3]);
});

test('realtime updates retain registered metadata, telemetry, inserts and deletes', async () => {
  const { context, state, route } = await app();
  route.loadedIds = new Set();
  state.chargers = [];
  context.payload = { eventType: 'INSERT', new: legacy[0] };
  vm.runInContext("upsertRealtime('stations', payload)", context);
  assert.deepEqual([state.chargers[0].name, state.chargers[0].latitude, state.chargers[0].longitude], expected[0]);
  context.payload = { eventType: 'UPDATE', new: { id: 'CHG-001', name: 'Old name', latitude: -1, longitude: -1, voltage: 70, status: 'offline' } };
  vm.runInContext("upsertRealtime('stations', payload)", context);
  assert.deepEqual([state.chargers[0].name, state.chargers[0].latitude, state.chargers[0].longitude], expected[0]);
  assert.equal(state.chargers[0].voltage, 70);
  assert.equal(state.chargers[0].status, 'offline');
  context.payload = { eventType: 'DELETE', old: { id: 'CHG-001' } };
  vm.runInContext("upsertRealtime('stations', payload)", context);
  assert.equal(state.chargers.length, 0);
  assert.equal(route.loadedIds.has('CHG-001'), false);
});
