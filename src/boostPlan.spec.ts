import { describe, it } from 'node:test';
import assert = require('node:assert');
import { uuid } from 'hap-nodejs';

import { boostName, planBoost, removeLegacyBoostService, thermostatUuid, boostUuid, CachedAccessory } from './boostPlan';
import { boostSwitchEnabled } from './config';

const generate = (seed: string) => uuid.generate(seed);

function cached(path: string, boost: boolean): CachedAccessory {
  return boost
    ? { UUID: boostUuid(path, generate), context: { boostFor: path } }
    : { UUID: thermostatUuid(path, generate), context: {} };
}

describe('accessory UUIDs', () => {
  it('pins the thermostat UUID to the one 1.3.1 generated from the path', () => {
    assert.strictEqual(thermostatUuid('/home/sensors/ABCD1234', generate), '2551f0e8-619b-4f91-a857-1594edf47b5a');
  });

  it('pins the Boost UUID', () => {
    assert.strictEqual(boostUuid('/home/sensors/ABCD1234', generate), '15d9592e-9a97-4b36-a046-934ff780f3ca');
  });

  it('differs between the Boost and the thermostat of a zone', () => {
    assert.notStrictEqual(boostUuid('/den', generate), thermostatUuid('/den', generate));
  });
});

describe('boostSwitchEnabled', () => {
  it('defaults to on', () => {
    assert.strictEqual(boostSwitchEnabled(undefined), true);
    assert.strictEqual(boostSwitchEnabled(true), true);
    assert.strictEqual(boostSwitchEnabled(null), true);
  });

  it('is off only for false', () => {
    assert.strictEqual(boostSwitchEnabled(false), false);
  });
});

describe('planBoost', () => {
  const den = { name: 'Den', path: '/den' };
  const hall = { name: 'Hall', path: '/hall', boostSwitch: false };
  const loft = { name: 'Loft', path: '/loft', boostSwitch: true };

  it('creates a Boost accessory for a zone with the switch on or absent', () => {
    const plan = planBoost([den, hall, loft], [], generate);
    assert.deepStrictEqual(plan.create.map(item => item.zone.path), ['/den', '/loft']);
    assert.deepStrictEqual(plan.restore, []);
    assert.deepStrictEqual(plan.unregister, []);
  });

  it('restores a cached Boost accessory', () => {
    const existing = cached('/den', true);
    const plan = planBoost([den], [existing], generate);
    assert.deepStrictEqual(plan.create, []);
    assert.strictEqual(plan.restore[0].accessory, existing);
    assert.deepStrictEqual(plan.unregister, []);
  });

  it('unregisters a cached Boost accessory whose zone turned the switch off', () => {
    const existing = cached('/hall', true);
    const plan = planBoost([hall], [existing], generate);
    assert.deepStrictEqual(plan.create, []);
    assert.deepStrictEqual(plan.restore, []);
    assert.deepStrictEqual(plan.unregister, [existing]);
  });

  it('unregisters a cached Boost accessory whose zone left the config', () => {
    const existing = cached('/gone', true);
    const plan = planBoost([den], [existing], generate);
    assert.deepStrictEqual(plan.unregister, [existing]);
    assert.strictEqual(plan.create.length, 1);
  });

  it('never unregisters a cached thermostat accessory', () => {
    const plan = planBoost([hall], [cached('/hall', false), cached('/gone', false)], generate);
    assert.deepStrictEqual(plan.unregister, []);
  });

  it('creates the Boost accessory for a zone restored from a 1.3.1 cache', () => {
    const plan = planBoost([den], [cached('/den', false)], generate);
    assert.strictEqual(plan.create.length, 1);
    assert.deepStrictEqual(plan.restore, []);
    assert.deepStrictEqual(plan.unregister, []);
  });
});

describe('removeLegacyBoostService', () => {
  const SWITCH = Symbol('switch');

  it('removes the Switch service a 1.3.1 thermostat accessory cached', () => {
    const legacy = { name: 'legacy boost' };
    const removed: unknown[] = [];
    const accessory = {
      getService: (type: unknown) => (type === SWITCH ? legacy : undefined),
      removeService: (service: unknown) => removed.push(service),
    };
    assert.strictEqual(removeLegacyBoostService(accessory, SWITCH), true);
    assert.deepStrictEqual(removed, [legacy]);
  });

  it('does nothing when the accessory has no Switch service', () => {
    const removed: unknown[] = [];
    const accessory = { getService: () => undefined, removeService: (service: unknown) => removed.push(service) };
    assert.strictEqual(removeLegacyBoostService(accessory, SWITCH), false);
    assert.deepStrictEqual(removed, []);
  });
});

describe('boostName', () => {
  it('drops a trailing Thermostat and adds Boost', () => {
    assert.strictEqual(boostName('Bedroom Thermostat'), 'Bedroom Boost');
    assert.strictEqual(boostName('Back Room thermostat '), 'Back Room Boost');
  });

  it('keeps a name that has no Thermostat suffix', () => {
    assert.strictEqual(boostName('Stairwell'), 'Stairwell Boost');
  });

  it('keeps a name that is only Thermostat', () => {
    assert.strictEqual(boostName('Thermostat'), 'Thermostat Boost');
  });

  it('keeps Thermostat in the middle of a name', () => {
    assert.strictEqual(boostName('Thermostat Hall'), 'Thermostat Hall Boost');
  });
});
