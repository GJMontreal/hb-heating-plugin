import { Service, PlatformAccessory, CharacteristicGetCallback } from 'homebridge';
import redis = require('redis');

import { HydronicHeating } from './platform';
import { RedisConfig } from './config';
import { AlarmMonitor, ALARM_SENSOR_NAME } from './alarm';

export class AlarmAccessory {
  private readonly service: Service;
  private readonly monitor: AlarmMonitor;
  private active = false;

  constructor(
    private readonly platform: HydronicHeating,
    accessory: PlatformAccessory,
    redisConfig: RedisConfig,
  ) {
    const { Characteristic } = this.platform;
    accessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Manufacturer, 'BASH')
      .setCharacteristic(Characteristic.Model, 'A-1')
      .setCharacteristic(Characteristic.SerialNumber, 'ALARM');

    this.service = accessory.getService(this.platform.Service.ContactSensor)
      || accessory.addService(this.platform.Service.ContactSensor);
    this.service.setCharacteristic(Characteristic.Name, ALARM_SENSOR_NAME);
    this.service.getCharacteristic(Characteristic.ContactSensorState)
      .on('get', (callback: CharacteristicGetCallback) => callback(null, this.contactState()));

    const client = redis.createClient(redisConfig.port, redisConfig.host);
    client.on('error', error => this.platform.log.debug(`alarm redis client: ${error}`));
    this.monitor = new AlarmMonitor(client, active => this.show(active), this.platform.log);
    this.platform.api.on('shutdown', () => {
      this.monitor.dispose();
      client.end(true);
    });
    this.monitor.start();
  }

  private contactState() {
    const { ContactSensorState } = this.platform.Characteristic;
    return this.active ? ContactSensorState.CONTACT_NOT_DETECTED : ContactSensorState.CONTACT_DETECTED;
  }

  private show(active: boolean) {
    this.active = active;
    this.service.updateCharacteristic(this.platform.Characteristic.ContactSensorState, this.contactState());
  }
}
