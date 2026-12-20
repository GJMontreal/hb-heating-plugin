

# A Homebridge plugin for hydronic heating user interface
<div align="center"><br>

### Very much experimental. Your mileage may vary
</div> <br>    
First off check out the excellent Homebridge project which makes this possible. This plugin serves as the UI for a series of virtual zone thermostats.

[<img src=https://github.com/homebridge/branding/raw/master/logos/homebridge-wordmark-logo-vertical.png width="100"> ](https://github.com/homebridge)



The philosophy guiding this project and its documentation is straightforward: get it working then make improvements as needed. Perfection is the enemy of progress.

# Plumbing

Overall the heating system is quite simple. A boiler is connected via a manifold with zone valves to a series of radiators. When a zone calls for heat, first the zone valve opens, and when that is complete, the boiler and pump are then turned on.

![plumbing overview](./img/plumbing_overview.jpeg)
Manifold with zone valves
![manifold](./img/manifold.jpeg)

# Electronics
A beaglebone SBC running debian hosts all the software pieces as well as interfacing via GPIO to a relay board. The relays control the zone valves as well as the boiler

![electronics overview](./img/electronics_overview.jpeg)
Beaglebone and relay board
![electronics](img/electronics.jpeg)
# Software
This plugin contains no logic for control, it provides a UI for setting and reading the respective temperatures for each zone. I didn't want a monolithic piece of software, but rather something composed of much smaller parts, each of which I could experiment with and or replace. <br>
Sensor data is sent to an MQTT broker (mosquitto in this case). A simple bridge written in python publishes these values to redis. The homebridge plugin reads and writes respective values to redis. Another script, again written in python, toggles the physical gpios based on these values.
The bits circled in red are the ones I've written.

![software overview](img/software_overview.jpeg)
![software](img/ui.jpeg)
# Boost
Each zone has an optional Boost switch accessory named after the thermostat without a trailing "Thermostat", plus Boost, so "Bedroom Thermostat" gets "Bedroom Boost". A zone turns it off with `"boostSwitch": false` in its `thermostats[]` item. The thermostat accessory has no Boost service.

The boost length of a zone comes from the web interface through the redis key `heating/boost/settings`. The plugin reads it each time a boost starts. A zone with no saved length uses the default saved in the web interface. With no saved default, the plugin uses the top level `boostMinutes` of the plugin config, which defaults to 60. A change applies to the next boost.

After an upgrade from 1.3.1 the Home app shows no Boost control on the thermostats until you add the new switches to a room. Automations that used the old control need rebuilding.

# Deploy
The device runs Node 14, npm 6 and Homebridge 1.1.7. The plugin is an npm link, so a deploy stages a new folder and moves the link.

1. `deploy/preflight.sh` runs the built plugin in Homebridge 1.1.7 in a `node:14` container with a local redis container. It needs Docker.
2. `./deploy.sh <user> <host>` builds in `node:14`, backs up `/var/lib/homebridge` and the redis values into `.backups/`, and copies the artifact to `/home/debian/hb-heating-plugin-<version>`. It checks that the `homebridge` user can load it. It restarts nothing.
3. `deploy/switch.sh <user> <host> new` prints the plan and checks the preconditions. Add `--confirm` to move the link and restart Homebridge. The script moves the link back by itself when Homebridge is not active after the wait.
4. `deploy/switch.sh <user> <host> rollback --confirm` points the link at `/home/debian/heating` and restarts Homebridge.

`/home/debian/heating` is never modified. `deploy/test_scripts.sh` tests the scripts against stub `ssh` and `scp`.

### TODO
Add links to daemon repos
