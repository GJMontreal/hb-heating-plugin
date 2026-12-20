import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert = require('node:assert');

import { BoostTimer, BoostLength, BOOST_SETTINGS_KEY, EXPIRY_MARGIN_SECONDS } from './boost';

const KEY = '/home/sensors/ABCD1234/boost';

function fakeLog() {
  const warnings: string[] = [];
  const debugs: string[] = [];
  return { warn: (message: string) => warnings.push(message), debug: (message: string) => debugs.push(message), warnings, debugs };
}

function fakeClient(stored: { value: string | null; ttl: number } = { value: null, ttl: -2 }) {
  const writes: unknown[][] = [];
  return {
    writes,
    set: (...args: unknown[]) => {
      writes.push(args.filter(arg => typeof arg !== 'function'));
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        callback(null);
      }
    },
    get: (key: string, callback: (error: Error | null, reply: string | null) => void) => callback(null, stored.value),
    pttl: (key: string, callback: (error: Error | null, reply: number) => void) => callback(null, stored.ttl),
  };
}

function settingsClient(reply: string | null, error: Error | null = null) {
  const state = { reply, error, reads: [] as string[] };
  return {
    state,
    get: (key: string, callback: (error: Error | null, reply: string | null) => void) => {
      state.reads.push(key);
      callback(state.error, state.reply);
    },
  };
}

function settings(zones: unknown, defaultMinutes?: unknown) {
  return JSON.stringify({ default_minutes: defaultMinutes, zones });
}

function readLength(client: ReturnType<typeof settingsClient>, platform: unknown, log: ReturnType<typeof fakeLog>,
  warned = new Set<string>(), path = '/den') {
  let result = -1;
  new BoostLength(client as never, path, platform, log as never, warned).read(minutes => {
    result = minutes;
  });
  return result;
}

describe('BoostLength', () => {
  it('reads the zone minutes from the settings key', () => {
    const log = fakeLog();
    const client = settingsClient(settings({ '/den': { minutes: 30 } }));
    assert.strictEqual(readLength(client, 90, log), 30);
    assert.deepStrictEqual(client.state.reads, [BOOST_SETTINGS_KEY]);
    assert.deepStrictEqual(log.warnings, []);
  });

  it('accepts the limits', () => {
    assert.strictEqual(readLength(settingsClient(settings({ '/den': { minutes: 5 } })), 90, fakeLog()), 5);
    assert.strictEqual(readLength(settingsClient(settings({ '/den': { minutes: 240 } })), 90, fakeLog()), 240);
  });

  it('reads the key again on every call', () => {
    const client = settingsClient(settings({ '/den': { minutes: 30 } }));
    const length = new BoostLength(client as never, '/den', 90, fakeLog() as never, new Set());
    const seen: number[] = [];
    length.read(minutes => seen.push(minutes));
    client.state.reply = settings({ '/den': { minutes: 45 } });
    length.read(minutes => seen.push(minutes));
    assert.deepStrictEqual(seen, [30, 45]);
    assert.strictEqual(client.state.reads.length, 2);
  });

  it('uses the platform value without a warning when the key is missing', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(null), 90, log), 90);
    assert.strictEqual(log.warnings.length, 0);
    assert.strictEqual(log.debugs.length, 1);
  });

  it('uses the default without any value', () => {
    assert.strictEqual(readLength(settingsClient(null), undefined, fakeLog()), 60);
  });

  it('falls back on a redis error and warns', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(null, new Error('down')), 90, log), 90);
    assert.strictEqual(log.warnings.length, 1);
    assert.match(log.warnings[0], /down/);
  });

  it('falls back on invalid JSON and warns', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient('{nope'), 90, log), 90);
    assert.strictEqual(log.warnings.length, 1);
  });

  for (const shape of ['null', '[]', '{}', '{"zones": null}', '{"zones": 5}']) {
    it(`falls back on the shape ${shape}`, () => {
      const log = fakeLog();
      assert.strictEqual(readLength(settingsClient(shape), 90, log), 90);
      assert.strictEqual(log.warnings.length, 1);
    });
  }

  it('falls back when the zone has no entry', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(settings({ '/other': { minutes: 30 } })), 90, log), 90);
    assert.strictEqual(log.warnings.length, 0);
    assert.ok(log.debugs.some(message => /no entry for/.test(message)));
  });

  for (const bad of [4, 241, 30.5, '30', null, 0, -10, undefined]) {
    it(`falls back on zone minutes ${String(bad)}`, () => {
      const log = fakeLog();
      const client = settingsClient(settings({ '/den': { minutes: bad } }));
      assert.strictEqual(readLength(client, 90, log), 90);
      assert.strictEqual(log.warnings.length, 1);
    });
  }

  it('falls back to the default and warns when the platform value is invalid', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(null), 999, log), 60);
    assert.strictEqual(log.warnings.length, 1);
  });

  it('warns once per distinct problem across boosts and zones', () => {
    const log = fakeLog();
    const warned = new Set<string>();
    const client = settingsClient('{nope');
    readLength(client, 90, log, warned, '/den');
    readLength(client, 90, log, warned, '/den');
    readLength(client, 90, log, warned, '/hall');
    assert.strictEqual(log.warnings.length, 1);
    client.state.reply = '[]';
    readLength(client, 90, log, warned, '/den');
    readLength(client, 90, log, warned, '/den');
    assert.strictEqual(log.warnings.length, 2);
  });

  it('uses the zone minutes before the saved default', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(settings({ '/den': { minutes: 30 } }, 45)), 90, log), 30);
    assert.deepStrictEqual(log.warnings, []);
  });

  it('uses the saved default before the platform value', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(settings({ '/other': { minutes: 30 } }, 45)), 90, log), 45);
    assert.strictEqual(readLength(settingsClient(settings({}, 45)), 90, log), 45);
    assert.deepStrictEqual(log.warnings, []);
  });

  it('uses the platform value before 60', () => {
    assert.strictEqual(readLength(settingsClient(settings({})), 90, fakeLog()), 90);
  });

  it('uses 60 last', () => {
    assert.strictEqual(readLength(settingsClient(settings({})), undefined, fakeLog()), 60);
  });

  it('uses the saved default when the zone minutes are invalid', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(settings({ '/den': { minutes: 4 } }, 45)), 90, log), 45);
    assert.strictEqual(log.warnings.length, 1);
  });

  for (const bad of [4, 241, 30.5, '30', null, 0, -10]) {
    it(`falls through on default_minutes ${String(bad)} with one warning`, () => {
      const log = fakeLog();
      const warned = new Set<string>();
      const client = settingsClient(settings({}, bad));
      assert.strictEqual(readLength(client, 90, log, warned), 90);
      assert.strictEqual(readLength(client, 90, log, warned), 90);
      assert.strictEqual(readLength(client, 90, log, warned, '/hall'), 90);
      assert.strictEqual(log.warnings.length, 1);
      assert.match(log.warnings[0], /default_minutes/);
    });
  }

  it('does not warn when default_minutes is absent', () => {
    const log = fakeLog();
    const client = settingsClient(JSON.stringify({ zones: { '/den': { minutes: 30 }, '/hall': {} } }));
    assert.strictEqual(readLength(client, 90, log, new Set(), '/den'), 30);
    assert.strictEqual(readLength(settingsClient(JSON.stringify({ zones: {} })), 90, log), 90);
    assert.deepStrictEqual(log.warnings, []);
  });

  it('resolves a settings file written before default_minutes existed', () => {
    const log = fakeLog();
    const old = JSON.stringify({ zones: { '/den': { minutes: 30 } } });
    assert.strictEqual(readLength(settingsClient(old), 90, log), 30);
    assert.strictEqual(readLength(settingsClient(old), 90, log, new Set(), '/hall'), 90);
    assert.strictEqual(readLength(settingsClient(old), undefined, log, new Set(), '/hall'), 60);
    assert.deepStrictEqual(log.warnings, []);
  });

  it('ignores a zone entry named like an object property', () => {
    const log = fakeLog();
    assert.strictEqual(readLength(settingsClient(settings({})), 90, log, new Set(), 'constructor'), 90);
    assert.strictEqual(log.warnings.length, 0);
    assert.ok(log.debugs.some(message => /no entry for/.test(message)));
  });
});

describe('BoostTimer', () => {
  const ten = (done: (minutes: number) => void) => done(10);
  let expired: number;
  const onExpire = () => {
    expired += 1;
  };

  beforeEach(() => {
    expired = 0;
    mock.timers.enable({ apis: ['setTimeout'] });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('writes true with an expiry and writes false when the timeout fires', () => {
    const client = fakeClient();
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    timer.start();
    assert.deepStrictEqual(client.writes, [[KEY, 'true', 'EX', 600 + EXPIRY_MARGIN_SECONDS]]);

    mock.timers.tick(599_999);
    assert.strictEqual(expired, 0);
    mock.timers.tick(1);
    assert.strictEqual(expired, 1);
    assert.deepStrictEqual(client.writes[1], [KEY, 'false']);
  });

  it('cancels the timeout and writes false on stop', () => {
    const client = fakeClient();
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    timer.start();
    timer.stop();
    assert.deepStrictEqual(client.writes[1], [KEY, 'false']);
    mock.timers.tick(700_000);
    assert.strictEqual(expired, 0);
    assert.strictEqual(client.writes.length, 2);
  });

  it('restarts the timeout and the expiry on a second start', () => {
    const client = fakeClient();
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    timer.start();
    mock.timers.tick(400_000);
    timer.start();
    assert.deepStrictEqual(client.writes[1], [KEY, 'true', 'EX', 660]);
    mock.timers.tick(599_999);
    assert.strictEqual(expired, 0);
    mock.timers.tick(1);
    assert.strictEqual(expired, 1);
  });

  it('re-arms from the remaining key time at startup', () => {
    const client = fakeClient({ value: 'true', ttl: 300_000 + EXPIRY_MARGIN_SECONDS * 1000 });
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    const shown: boolean[] = [];
    timer.restore(on => shown.push(on));
    assert.deepStrictEqual(shown, [true]);
    assert.deepStrictEqual(client.writes, []);

    mock.timers.tick(299_999);
    assert.strictEqual(expired, 0);
    mock.timers.tick(1);
    assert.strictEqual(expired, 1);
    assert.deepStrictEqual(client.writes, [[KEY, 'false']]);
  });

  it('expires at startup when only the margin is left', () => {
    const client = fakeClient({ value: 'true', ttl: 30_000 });
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    const shown: boolean[] = [];
    timer.restore(on => shown.push(on));
    assert.deepStrictEqual(shown, []);
    assert.strictEqual(expired, 1);
    assert.deepStrictEqual(client.writes, [[KEY, 'false']]);
  });

  it('adopts a true key that has no expiry with a full duration', () => {
    const client = fakeClient({ value: 'true', ttl: -1 });
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    const shown: boolean[] = [];
    timer.restore(on => shown.push(on));
    assert.deepStrictEqual(shown, [true]);
    assert.deepStrictEqual(client.writes, [[KEY, 'true', 'EX', 660]]);
    mock.timers.tick(600_000);
    assert.strictEqual(expired, 1);
  });

  for (const value of [null, 'false', 'yes']) {
    it(`shows off at startup when the key is ${String(value)}`, () => {
      const client = fakeClient({ value, ttl: value === null ? -2 : 100_000 });
      const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
      const shown: boolean[] = [];
      timer.restore(on => shown.push(on));
      assert.deepStrictEqual(shown, [false]);
      assert.deepStrictEqual(client.writes, []);
      mock.timers.tick(700_000);
      assert.strictEqual(expired, 0);
    });
  }

  it('clears the timeout on dispose', () => {
    const client = fakeClient();
    const timer = new BoostTimer(client as never, KEY, ten, onExpire, fakeLog() as never);
    timer.start();
    timer.dispose();
    mock.timers.tick(700_000);
    assert.strictEqual(expired, 0);
    assert.strictEqual(client.writes.length, 1);
  });

  it('uses the length read when the boost starts', () => {
    const client = fakeClient();
    const lengths = [10, 20];
    const timer = new BoostTimer(client as never, KEY, done => done(lengths.shift() as number), onExpire,
      fakeLog() as never);
    timer.start();
    mock.timers.tick(600_000);
    assert.strictEqual(expired, 1);
    timer.start();
    assert.deepStrictEqual(client.writes[2], [KEY, 'true', 'EX', 1200 + EXPIRY_MARGIN_SECONDS]);
  });

  it('keeps the running length when the setting changes', () => {
    const client = fakeClient();
    let length = 10;
    const timer = new BoostTimer(client as never, KEY, done => done(length), onExpire, fakeLog() as never);
    timer.start();
    length = 100;
    mock.timers.tick(599_999);
    assert.strictEqual(expired, 0);
    mock.timers.tick(1);
    assert.strictEqual(expired, 1);
  });

  it('drops a pending start when stop arrives before the length is read', () => {
    const client = fakeClient();
    let finish: (minutes: number) => void = () => undefined;
    const timer = new BoostTimer(client as never, KEY, done => {
      finish = done;
    }, onExpire, fakeLog() as never);
    timer.start();
    timer.stop();
    finish(10);
    assert.deepStrictEqual(client.writes, [[KEY, 'false']]);
    mock.timers.tick(700_000);
    assert.strictEqual(expired, 0);
  });

  it('drops a pending start on dispose', () => {
    const client = fakeClient();
    let finish: (minutes: number) => void = () => undefined;
    const timer = new BoostTimer(client as never, KEY, done => {
      finish = done;
    }, onExpire, fakeLog() as never);
    timer.start();
    timer.dispose();
    finish(10);
    assert.deepStrictEqual(client.writes, []);
  });
});
