// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { Logger } from './logger.config';

/** What the log keeps of an error that was answered: its message can name a phone, and whoever called already has it. */
export function errorForLog(err: any) {
  const kind = typeof err?.error === 'string' ? err.error : err?.name;
  return { status: err?.status || 500, error: kind || 'Internal Server Error' };
}

export function onUnexpectedError() {
  process.on('uncaughtException', (error, origin) => {
    const logger = new Logger('uncaughtException');
    logger.error({
      origin,
      stderr: process.stderr.fd,
      error,
    });
  });

  // The rejected promise is not logged: it shows the error as it came, with the query or the request in it.
  process.on('unhandledRejection', (error) => {
    new Logger('unhandledRejection').error(error);
  });
}
