import { Logger } from '@config/logger.config';
import { discardBody } from '@utils/outboundHttp';
import axios from 'axios';

const logger = new Logger('ErrorsWebhook');
/** Anyone can cause an error, and a receiver that is down keeps each notice for as long as it can. */
const MAX_PENDING = 100;
const TIMEOUT_MS = 30_000;
let pending = 0;

/** What the errors webhook gets. Its receiver can be anybody's: no key of this server goes in it. */
export function errorNotice(err: Error, serverUrl: string) {
  const message = err['message'] || 'Internal Server Error';

  return {
    event: 'error',
    data: {
      error: err['error'] || 'Internal Server Error',
      message,
      status: err['status'] || 500,
      response: { message },
    },
    date_time: new Date().toISOString(),
    server_url: serverUrl,
  };
}

/** Tells the errors webhook. It never fails, and the notice never reaches the log. */
export async function sendToErrorsWebhook(url: string, notice: object): Promise<void> {
  if (pending >= MAX_PENDING) return;

  pending += 1;
  try {
    const options = { timeout: TIMEOUT_MS, responseType: 'stream', decompress: false } as const;
    discardBody((await axios.post(url, notice, options)).data);
  } catch (error) {
    discardBody(error?.response?.data);
    logger.error(`The errors webhook did not take a notice: ${error?.response?.status ?? error?.code ?? 'no answer'}`);
  } finally {
    pending -= 1;
  }
}
