import { Logger } from 'homebridge';
import { RedisClient } from 'redis';

export const DEFAULT_BOOST_MINUTES = 60;
export const MIN_BOOST_MINUTES = 5;
export const MAX_BOOST_MINUTES = 240;
export const EXPIRY_MARGIN_SECONDS = 60;

export const BOOST_SETTINGS_KEY = 'heating/boost/settings';

export type MinutesSource = (done: (minutes: number) => void) => void;

function isValidMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= MIN_BOOST_MINUTES && value <= MAX_BOOST_MINUTES;
}

type Settings = { zones?: unknown; default_minutes?: unknown };

const RANGE = `an integer from ${MIN_BOOST_MINUTES} to ${MAX_BOOST_MINUTES}`;

export class BoostLength {
  constructor(
    private readonly client: Pick<RedisClient, 'get'>,
    private readonly path: string,
    private readonly platformMinutes: unknown,
    private readonly log: Logger,
    private readonly warned: Set<string>,
  ) {}

  read(done: (minutes: number) => void) {
    this.client.get(BOOST_SETTINGS_KEY, (error, reply) => {
      const settings = this.settings(error, reply);
      done(this.zoneMinutes(settings) ?? this.defaultMinutes(settings) ?? this.fallbackMinutes());
    });
  }

  private settings(error: Error | null, reply: string | null): Settings | undefined {
    if (error) {
      return this.warnOnce(`could not read ${BOOST_SETTINGS_KEY}: ${error.message}`);
    }
    if (reply === null || reply === undefined) {
      this.log.debug(`${BOOST_SETTINGS_KEY} is not set`);
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(reply);
    } catch {
      return this.warnOnce(`${BOOST_SETTINGS_KEY} is not valid JSON`);
    }
    if (typeof parsed !== 'object' || parsed === null) {
      return this.warnOnce(`${BOOST_SETTINGS_KEY} has no zones object`);
    }
    return parsed as Settings;
  }

  private zoneMinutes(settings: Settings | undefined): number | undefined {
    if (settings === undefined) {
      return undefined;
    }
    const zones = settings.zones;
    if (typeof zones !== 'object' || zones === null) {
      return this.warnOnce(`${BOOST_SETTINGS_KEY} has no zones object`);
    }
    if (!Object.prototype.hasOwnProperty.call(zones, this.path)) {
      this.log.debug(`${BOOST_SETTINGS_KEY} has no entry for ${this.path}`);
      return undefined;
    }
    const minutes = (zones as Record<string, { minutes?: unknown } | null>)[this.path]?.minutes;
    if (isValidMinutes(minutes)) {
      return minutes;
    }
    return this.warnOnce(`${BOOST_SETTINGS_KEY} minutes for ${this.path} is ${JSON.stringify(minutes)}, `
      + `must be ${RANGE}`);
  }

  private defaultMinutes(settings: Settings | undefined): number | undefined {
    if (settings === undefined) {
      return undefined;
    }
    const minutes = settings.default_minutes;
    if (minutes === undefined) {
      this.log.debug(`${BOOST_SETTINGS_KEY} has no default_minutes`);
      return undefined;
    }
    if (isValidMinutes(minutes)) {
      return minutes;
    }
    return this.warnOnce(`${BOOST_SETTINGS_KEY} default_minutes is ${JSON.stringify(minutes)}, must be ${RANGE}`);
  }

  private fallbackMinutes(): number {
    if (this.platformMinutes === undefined || this.platformMinutes === null) {
      return DEFAULT_BOOST_MINUTES;
    }
    if (isValidMinutes(this.platformMinutes)) {
      return this.platformMinutes;
    }
    this.warnOnce(`platform boostMinutes ${JSON.stringify(this.platformMinutes)} must be ${RANGE}`);
    return DEFAULT_BOOST_MINUTES;
  }

  private warnOnce(message: string): undefined {
    if (!this.warned.has(message)) {
      this.warned.add(message);
      this.log.warn(message);
    }
    return undefined;
  }
}

export class BoostTimer {
  private timeout?: NodeJS.Timeout;
  private generation = 0;

  constructor(
    private readonly client: Pick<RedisClient, 'set' | 'get' | 'pttl'>,
    private readonly key: string,
    private readonly minutes: MinutesSource,
    private readonly onExpire: () => void,
    private readonly log: Logger,
  ) {}

  start() {
    const generation = ++this.generation;
    this.minutes(minutes => {
      if (generation === this.generation) {
        this.begin(minutes);
      }
    });
  }

  stop() {
    this.generation++;
    this.disarm();
    this.client.set(this.key, 'false', this.logFailure);
  }

  private begin(minutes: number) {
    const seconds = minutes * 60;
    this.client.set(this.key, 'true', 'EX', seconds + EXPIRY_MARGIN_SECONDS, this.logFailure);
    this.arm(seconds * 1000);
  }

  restore(onRestored: (on: boolean) => void) {
    this.client.get(this.key, (error, reply) => {
      if (error || reply !== 'true') {
        onRestored(false);
        return;
      }
      this.client.pttl(this.key, (ttlError, ttl) => {
        if (ttlError) {
          onRestored(false);
          return;
        }
        if (ttl < 0) {
          this.start();
          onRestored(true);
          return;
        }
        const remaining = ttl - EXPIRY_MARGIN_SECONDS * 1000;
        if (remaining <= 0) {
          this.expire();
          return;
        }
        this.arm(remaining);
        onRestored(true);
      });
    });
  }

  dispose() {
    this.generation++;
    this.disarm();
  }

  private arm(milliseconds: number) {
    this.disarm();
    this.timeout = setTimeout(() => this.expire(), milliseconds);
  }

  private disarm() {
    if (this.timeout !== undefined) {
      clearTimeout(this.timeout);
      this.timeout = undefined;
    }
  }

  private expire() {
    this.timeout = undefined;
    this.client.set(this.key, 'false', this.logFailure);
    this.onExpire();
  }

  private readonly logFailure = (error: Error | null) => {
    if (error) {
      this.log.warn(`boost key ${this.key} not written: ${error}`);
    }
  };
}
