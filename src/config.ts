export interface ThermostatConfig {
  name: string;
  path: string;
  boostSwitch?: boolean;
}

export function alarmSensorEnabled(value: unknown): boolean {
  return value !== false;
}

export function boostSwitchEnabled(value: unknown): boolean {
  return value !== false;
}

export interface RedisConfig {
  host: string;
  port: number;
}