# hb-heating-plugin

Homebridge platform plugin in TypeScript. It exposes each thermostat, an optional Boost switch per zone and a Heating alarm sensor as HomeKit accessories and talks to redis. It is a submodule of `heating-system` and tracks `develop`.

## Layout

- `src/index.ts`: registers the platform.
- `src/platform.ts`: reads the config, creates or restores one `ThermostatAccessory` per `thermostats[]` item and one `BoostAccessory` per item whose `boostSwitch` is not false.
- `src/thermostatAccessory.ts`: Thermostat and Battery services. Subscribes and writes redis keys under `<path>/`. It removes the Switch service that 1.3.1 cached on the accessory.
- `src/boostAccessory.ts`: the Boost Switch accessory of one zone, named from the zone name with a trailing "Thermostat" dropped and Boost added, with its own redis client and `BoostTimer`.
- `src/boostPlan.ts`: the accessory UUIDs and `planBoost`, which splits cached and configured zones into create, restore and unregister. The Boost UUID is the zone `path` plus `#boost-switch`. The thermostat UUID stays the zone `path`.
- `src/lastValues.ts`: `restoreLastValues` reads the stored current temperature, humidity and battery level at startup, so a thermostat shows them before its sensor next reports.
- `src/boost.ts`: `BoostLength` and `BoostTimer`. `BoostLength` reads `heating/boost/settings` with GET at the start of each boost. The zone's `minutes` wins, then the top level `default_minutes`, then the platform `boostMinutes`, then 60. A value counts only if it is an integer from 5 to 240. It warns once per distinct problem. `BoostTimer` owns the `<path>/boost` key and its timeout.
- `src/versionKey.ts`: writes the plugin version to redis at startup.
- `src/alarm.ts`: `AlarmMonitor` reads `heating/alarm/state` at startup and every 10 seconds. A `time` older than `ALARM_STALE_SECONDS` or one that does not parse counts as active.
- `src/alarmAccessory.ts`: the Heating alarm ContactSensor, open while the alarm is active. `alarmSensor` in the config turns it off.
- `config.schema.json` and `src/config.ts`: config for the Homebridge UI and the code. Change both together. `boostSwitch` per zone defaults to true. A per zone `boostMinutes` in a device config is ignored.

## Commands

- `npm run lint`
- `npm run build`
- `npm test`: node:test through ts-node. Tests are `src/*.spec.ts`, which `tsconfig.json` excludes from the build.
- `deploy/test_scripts.sh`: tests `deploy.sh` and `deploy/switch.sh` against stub `ssh`, `scp` and `rsync`. It never reaches a device.
- `deploy/preflight.sh`: runs the built plugin in Homebridge 1.1.7 in a `node:14` container against a local redis container. It checks the thermostats, the Boost accessories of the zones with the switch on, and no Boost accessory for a zone with `boostSwitch: false`.

Run lint, build and test before every commit.

## Versions

One semantic version for this plugin, in `package.json`. `src/versionKey.ts` publishes it to `heating/versions/hb-heating-plugin`. To release, bump it and commit. With the user's approval, push, then tag the pushed commit `vX.Y.Z` with an annotated tag and push the tag. A new feature bumps the minor number.

## Deploy

The device runs Node 14, npm 6 and Homebridge 1.1.7. The plugin is an `npm link` at `/usr/lib/node_modules/homebridge-central-heating`. Homebridge loads the first of three links to the same plugin name and skips the others, and this is the one it finds first. The deploy stages a new folder beside the old one and moves the link.

1. Run lint, build and test, then `deploy/preflight.sh`.
2. `./deploy.sh <user> <host>` builds in `node:14` with npm 6, backs up `/var/lib/homebridge` and the redis values into `.backups/`, copies the artifact to `/home/debian/hb-heating-plugin-<version>` and loads it once as the `homebridge` user. It restarts nothing.
3. `deploy/switch.sh <user> <host> new` prints the plan and the precondition results. Add `--confirm` to move the link and restart Homebridge. It moves the link back by itself when Homebridge is not active after the wait.
4. `deploy/switch.sh <user> <host> rollback --confirm` points the link at `/home/debian/heating` and restarts Homebridge.

`deploy/build.sh <dir>` is the shared build step. `package-lock.json` stays at lockfileVersion 1. Regenerate it with npm 6 in a `node:14` container, because npm 6 on the device cannot read version 3.

## Rules

- Redis is the contract with `boiler-relay`, `mqtt-bridge`, `heating-web` and `heating-alarm`. The parent repo lists every key in `docs/redis-contract.md`. Do not rename a key or change a payload here without the matching change in the others.
- The plugin is the only writer of `<path>/boost` and only reads `heating/boost/settings`. The decision is `docs/adr/0006-boost-in-homekit.md` in the parent repo.
- The plugin is the only writer of `<path>/boost`. It sets the key with an expiry and a timeout, because an expiry alone never tells HomeKit.
- Write no code comments.
- Commit on `develop`. Ask the user before you push or tag. The parent repo takes the new pointer.
- Never run `deploy.sh` or `deploy/switch.sh` against a device without the user's go-ahead for that run. Test the scripts only against stubs.
- Never modify or delete `/home/debian/heating` on the device. It is the rollback.
- Keep site names, hosts, secrets and the Homebridge PIN out of tracked files. `.backups/` holds device backups and is ignored.
