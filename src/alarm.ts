import { Logger } from 'homebridge';
import { RedisClient } from 'redis';

export const ALARM_STATE_KEY = 'heating/alarm/state';
export const ALARM_POLL_MILLISECONDS = 10_000;
export const ALARM_STALE_SECONDS = 60;
export const ALARM_SENSOR_NAME = 'Heating alarm';

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function isStale(time: unknown, nowMilliseconds: number): boolean {
  if (typeof time !== 'string' || !UTC_TIME.test(time)) {
    return true;
  }
  const written = Date.parse(time);
  return Number.isNaN(written) || nowMilliseconds - written > ALARM_STALE_SECONDS * 1000;
}

export function parseAlarmActive(raw: string | null, nowMilliseconds: number): boolean | undefined {
  if (raw === null) {
    return undefined;
  }
  try {
    const state = JSON.parse(raw);
    if (typeof state?.active !== 'boolean') {
      return undefined;
    }
    return state.active || isStale(state.time, nowMilliseconds);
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
    private readonly now: () => number = Date.now,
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
      const active = parseAlarmActive(reply, this.now());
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
