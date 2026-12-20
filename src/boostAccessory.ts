import { Service, PlatformAccessory, CharacteristicValue, CharacteristicSetCallback,
  CharacteristicGetCallback } from 'homebridge';
import redis = require('redis');

import { HydronicHeating } from './platform';
import { RedisConfig, ThermostatConfig } from './config';
import { BoostLength, BoostTimer } from './boost';
import { boostName } from './boostPlan';

export class BoostAccessory {
  private readonly service: Service;
  private readonly timer: BoostTimer;
  private on = false;

  constructor(
    private readonly platform: HydronicHeating,
    accessory: PlatformAccessory,
    zone: ThermostatConfig,
    redisConfig: RedisConfig,
    platformMinutes: unknown,
    warned: Set<string>,
  ) {
    const { Characteristic } = this.platform;
    const name = boostName(zone.name);
    accessory.displayName = name;
    accessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Name, name)
      .setCharacteristic(Characteristic.Manufacturer, 'BASH')
      .setCharacteristic(Characteristic.Model, 'B-1')
      .setCharacteristic(Characteristic.SerialNumber, `BOOST${zone.path}`);

    this.service = accessory.getService(this.platform.Service.Switch)
      || accessory.addService(this.platform.Service.Switch);
    this.service.setCharacteristic(Characteristic.Name, name);
    this.service.getCharacteristic(Characteristic.On)
      .on('get', (callback: CharacteristicGetCallback) => callback(null, this.on))
      .on('set', this.setOn.bind(this));

    const client = redis.createClient(redisConfig.port, redisConfig.host);
    client.on('error', error => this.platform.log.debug(`boost redis client: ${error}`));
    const length = new BoostLength(client, zone.path, platformMinutes, this.platform.log, warned);
    this.timer = new BoostTimer(
      client,
      `${zone.path}/boost`,
      done => length.read(done),
      () => this.show(false),
      this.platform.log,
    );
    this.platform.api.on('shutdown', () => {
      this.timer.dispose();
      client.end(true);
    });
    this.timer.restore(on => this.show(on));
  }

  private setOn(value: CharacteristicValue, callback: CharacteristicSetCallback) {
    this.on = value as boolean;
    if (this.on) {
      this.timer.start();
    } else {
      this.timer.stop();
    }
    callback(null);
  }

  private show(on: boolean) {
    this.on = on;
    this.service.updateCharacteristic(this.platform.Characteristic.On, on);
  }
}
