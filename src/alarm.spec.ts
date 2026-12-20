import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert = require('node:assert');

import { AlarmMonitor, parseAlarmActive, ALARM_STATE_KEY, ALARM_POLL_MILLISECONDS, ALARM_STALE_SECONDS } from './alarm';
import { alarmSensorEnabled } from './config';

const NOW = Date.parse('2026-01-01T00:01:00Z');

function payload(active: unknown, time: unknown = '2026-01-01T00:01:00Z') {
  return JSON.stringify({ active, since: null, reasons: [], time });
}

function fakeLog() {
  const warnings: string[] = [];
  return { warn: (message: string) => warnings.push(message), warnings };
}

function fakeClient(initial: string | null) {
  const state = { value: initial, error: null as Error | null, reads: [] as string[] };
  return {
    state,
    get: (key: string, callback: (error: Error | null, reply: string | null) => void) => {
      state.reads.push(key);
      callback(state.error, state.value);
    },
  };
}

describe('parseAlarmActive', () => {
  it('reads a boolean active', () => {
    assert.strictEqual(parseAlarmActive(payload(true), NOW), true);
    assert.strictEqual(parseAlarmActive(payload(false), NOW), false);
  });

  for (const bad of [null, '', 'nope', '[]', 'null', '{}', payload('true'), payload(1), payload(null)]) {
    it(`rejects ${String(bad)}`, () => {
      assert.strictEqual(parseAlarmActive(bad, NOW), undefined);
    });
  }
});

describe('alarmSensorEnabled', () => {
  it('is on unless the config says false', () => {
    assert.strictEqual(alarmSensorEnabled(undefined), true);
    assert.strictEqual(alarmSensorEnabled(true), true);
    assert.strictEqual(alarmSensorEnabled(false), false);
  });
});

describe('AlarmMonitor', () => {
  let shown: boolean[];
  let clock: number;
  const onChange = (active: boolean) => shown.push(active);

  beforeEach(() => {
    shown = [];
    clock = NOW;
    mock.timers.enable({ apis: ['setInterval'] });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('reads the alarm key at startup and shows an active alarm', () => {
    const client = fakeClient(payload(true));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    assert.deepStrictEqual(client.state.reads, [ALARM_STATE_KEY]);
    assert.deepStrictEqual(shown, [true]);
  });

  it('shows clear at startup for a clear alarm', () => {
    new AlarmMonitor(fakeClient(payload(false)) as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    assert.deepStrictEqual(shown, [false]);
  });

  it('polls on the interval and ignores a change of time alone', () => {
    const client = fakeClient(payload(false));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    client.state.value = payload(false, '2026-01-01T00:00:10Z');
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    client.state.value = payload(false, '2026-01-01T00:00:20Z');
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.strictEqual(client.state.reads.length, 3);
    assert.deepStrictEqual(shown, [false]);
  });

  it('shows each change of active', () => {
    const client = fakeClient(payload(false));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    client.state.value = payload(true);
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    client.state.value = payload(true, '2026-01-01T00:00:30Z');
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    client.state.value = payload(false);
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.deepStrictEqual(shown, [false, true, false]);
  });

  for (const [label, value] of [['a missing key', null], ['invalid JSON', 'nope'], ['no boolean active', '{"active":"yes"}']]) {
    it(`shows clear and warns once for ${label}`, () => {
      const log = fakeLog();
      const client = fakeClient(value);
      new AlarmMonitor(client as never, onChange, log as never, ALARM_POLL_MILLISECONDS, () => clock).start();
      mock.timers.tick(ALARM_POLL_MILLISECONDS * 3);
      assert.deepStrictEqual(shown, [false]);
      assert.strictEqual(log.warnings.length, 1);
    });
  }

  it('shows clear after an active alarm when the key disappears', () => {
    const client = fakeClient(payload(true));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    client.state.value = null;
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.deepStrictEqual(shown, [true, false]);
  });

  it('warns again after a valid payload followed by a bad one', () => {
    const log = fakeLog();
    const client = fakeClient('nope');
    new AlarmMonitor(client as never, onChange, log as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    client.state.value = payload(false);
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    client.state.value = 'nope';
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.strictEqual(log.warnings.length, 2);
  });

  it('keeps the shown state on a redis error and warns once', () => {
    const log = fakeLog();
    const client = fakeClient(payload(true));
    new AlarmMonitor(client as never, onChange, log as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    client.state.error = new Error('down');
    mock.timers.tick(ALARM_POLL_MILLISECONDS * 3);
    assert.deepStrictEqual(shown, [true]);
    assert.strictEqual(log.warnings.length, 1);
  });

  it('stays clear for a fresh time and at the limit', () => {
    const client = fakeClient(payload(false));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    clock += ALARM_STALE_SECONDS * 1000;
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.deepStrictEqual(shown, [false]);
  });

  it('goes active when the time is 61 seconds old and clears on a fresh write', () => {
    const client = fakeClient(payload(false));
    new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
    clock += 61_000;
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    client.state.value = payload(false, '2026-01-01T00:02:01Z');
    mock.timers.tick(ALARM_POLL_MILLISECONDS);
    assert.deepStrictEqual(shown, [false, true, false]);
  });

  for (const time of [undefined, null, 'yesterday', '2026-01-01 00:01:00', '2026-13-45T00:01:00Z', 5]) {
    it(`counts time ${String(time)} as stale`, () => {
      const client = fakeClient(time === undefined ? '{"active":false}' : payload(false, time));
      new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock).start();
      assert.deepStrictEqual(shown, [true]);
    });
  }

  it('stops polling on dispose', () => {
    const client = fakeClient(payload(false));
    const monitor = new AlarmMonitor(client as never, onChange, fakeLog() as never, ALARM_POLL_MILLISECONDS, () => clock);
    monitor.start();
    monitor.dispose();
    mock.timers.tick(ALARM_POLL_MILLISECONDS * 3);
    assert.strictEqual(client.state.reads.length, 1);
  });
});
