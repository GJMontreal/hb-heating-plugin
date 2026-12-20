export interface LastValueClient {
  get(key: string, callback: (err: Error | null, reply: string | null) => void): void;
}

export interface LastValueLog {
  warn(message: string): void;
}

export type LastValueHandlers = { [suffix: string]: (reply: string) => void };

export function restoreLastValues(
  client: LastValueClient,
  path: string,
  handlers: LastValueHandlers,
  log: LastValueLog,
): void {
  for (const suffix of Object.keys(handlers)) {
    const key = `${path}/${suffix}`;
    client.get(key, (err, reply) => {
      if (err) {
        log.warn(`could not read ${key}: ${err.message}`);
        return;
      }
      if (reply === null || reply === undefined) {
        return;
      }
      try {
        handlers[suffix](reply);
      } catch (error) {
        log.warn(`ignored ${key}: ${(error as Error).message}`);
      }
    });
  }
}
