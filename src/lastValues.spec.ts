import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restoreLastValues, LastValueClient } from './lastValues';

function fakeClient(values: { [key: string]: string | null }, failing: string[] = []): LastValueClient {
  return {
    get(key, callback) {
      if (failing.includes(key)) {
        callback(new Error('down'), null);
        return;
      }
      callback(null, key in values ? values[key] : null);
    },
  };
}

function recordingLog() {
  const warnings: string[] = [];
  return { warnings, warn: (message: string) => warnings.push(message) };
}

test('each stored value reaches its handler', () => {
  const seen: string[] = [];
  const log = recordingLog();
  restoreLastValues(
    fakeClient({ '/s/a/current_temperature': '{"value":20.3}', '/s/a/current_battery_level': '{"value":90}' }),
    '/s/a',
    {
      current_temperature: reply => seen.push(`t:${reply}`),
      current_battery_level: reply => seen.push(`b:${reply}`),
    },
    log,
  );
  assert.deepEqual(seen, ['t:{"value":20.3}', 'b:{"value":90}']);
  assert.deepEqual(log.warnings, []);
});

test('a missing key calls no handler and logs nothing', () => {
  const seen: string[] = [];
  const log = recordingLog();
  restoreLastValues(fakeClient({}), '/s/a', { current_temperature: reply => seen.push(reply) }, log);
  assert.deepEqual(seen, []);
  assert.deepEqual(log.warnings, []);
});

test('a redis error warns and calls no handler', () => {
  const seen: string[] = [];
  const log = recordingLog();
  restoreLastValues(
    fakeClient({}, ['/s/a/current_temperature']),
    '/s/a',
    { current_temperature: reply => seen.push(reply) },
    log,
  );
  assert.deepEqual(seen, []);
  assert.equal(log.warnings.length, 1);
});

test('a handler that throws warns and the others still run', () => {
  const seen: string[] = [];
  const log = recordingLog();
  restoreLastValues(
    fakeClient({ '/s/a/current_temperature': 'x', '/s/a/current_relative_humidity': 'y' }),
    '/s/a',
    {
      current_temperature: () => {
        throw new Error('bad');
      },
      current_relative_humidity: reply => seen.push(reply),
    },
    log,
  );
  assert.deepEqual(seen, ['y']);
  assert.equal(log.warnings.length, 1);
});
