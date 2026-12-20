import { Logger } from 'homebridge';
import { RedisClient } from 'redis';

export const ALARM_STATE_KEY = 'heating/alarm/state';
export const ALARM_POLL_MILLISECONDS = 10_000;
export const ALARM_SENSOR_NAME = 'Heating alarm';

export function parseAlarmActive(raw: string | null): boolean | undefined {
  if (raw === null) {
    return undefined;
  }
  try {
    const active = JSON.parse(raw)?.active;
    return typeof active === 'boolean' ? active : undefined;
  } catch (error) {
    return undefined;
  }
}

export class AlarmMonitor {
  private timer?: NodeJS.Timeout;
  private shown?: boolean;
  private warned = false;

  constructor(
    private readonly client: Pick<RedisClient, 'get'>,
    private readonly onChange: (active: boolean) => void,
    private readonly log: Logger,
    private readonly intervalMilliseconds: number = ALARM_POLL_MILLISECONDS,
  ) {}

  start() {
    this.poll();
    this.timer = setInterval(() => this.poll(), this.intervalMilliseconds);
  }

  dispose() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private poll() {
    this.client.get(ALARM_STATE_KEY, (error, reply) => {
      if (error) {
        this.warnOnce(`${ALARM_STATE_KEY} not read: ${error}`);
        return;
      }
      const active = parseAlarmActive(reply);
      if (active === undefined) {
        this.warnOnce(`${ALARM_STATE_KEY} is missing or has no boolean active, showing clear`);
        this.show(false);
        return;
      }
      this.warned = false;
      this.show(active);
    });
  }

  private warnOnce(message: string) {
    if (!this.warned) {
      this.warned = true;
      this.log.warn(message);
    }
  }

  private show(active: boolean) {
    if (active !== this.shown) {
      this.shown = active;
      this.onChange(active);
    }
  }
}
