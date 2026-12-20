export interface ThermostatConfig {
  name: string;
  path: string;
  boostMinutes?: number;
}

export function alarmSensorEnabled(value: unknown): boolean {
  return value !== false;
}

export interface RedisConfig {
  host: string;
  port: number;
}