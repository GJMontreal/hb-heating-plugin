import { ThermostatConfig, boostSwitchEnabled } from './config';

export const BOOST_UUID_SUFFIX = '#boost-switch';
export const BOOST_NAME_SUFFIX = 'Boost';

export function boostName(zoneName: string): string {
  const base = zoneName.replace(/\s+thermostat\s*$/i, '').trim();
  return `${base || zoneName.trim()} ${BOOST_NAME_SUFFIX}`;
}

export interface CachedAccessory {
  UUID: string;
  context: { boostFor?: string };
}

export interface BoostPlan<T extends CachedAccessory> {
  create: { zone: ThermostatConfig; uuid: string }[];
  restore: { zone: ThermostatConfig; accessory: T }[];
  unregister: T[];
}

export function thermostatUuid(path: string, generate: (seed: string) => string): string {
  return generate(path);
}

export function boostUuid(path: string, generate: (seed: string) => string): string {
  return generate(`${path}${BOOST_UUID_SUFFIX}`);
}

export function planBoost<T extends CachedAccessory>(
  zones: ThermostatConfig[],
  cached: T[],
  generate: (seed: string) => string,
): BoostPlan<T> {
  const plan: BoostPlan<T> = { create: [], restore: [], unregister: [] };
  const wanted = new Set<string>();
  for (const zone of zones) {
    if (!boostSwitchEnabled(zone.boostSwitch)) {
      continue;
    }
    const uuid = boostUuid(zone.path, generate);
    wanted.add(uuid);
    const accessory = cached.find(item => item.UUID === uuid);
    if (accessory) {
      plan.restore.push({ zone, accessory });
    } else {
      plan.create.push({ zone, uuid });
    }
  }
  plan.unregister = cached.filter(item => item.context?.boostFor !== undefined && !wanted.has(item.UUID));
  return plan;
}

export interface ServiceHolder<S> {
  getService(type: unknown): S | undefined;
  removeService(service: S): void;
}

export function removeLegacyBoostService<S>(accessory: ServiceHolder<S>, switchType: unknown): boolean {
  const stale = accessory.getService(switchType);
  if (!stale) {
    return false;
  }
  accessory.removeService(stale);
  return true;
}
