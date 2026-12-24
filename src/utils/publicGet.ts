import { assertPublicUrl } from '@utils/outboundAddress';
import { type Agents, discardBody } from '@utils/outboundHttp';
import { publicHttpAgents } from '@utils/publicHttpAgents';
import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';

/** Looking up a name cannot be stopped, only left: what it says later is for nobody. */
function beforeAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;

  return new Promise<T>((resolve, reject) => {
    const leave = () => reject(signal.reason);
    if (signal.aborted) leave();
    signal.addEventListener('abort', leave, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
  });
}

/** For an address that somebody else chose. `config` has its limits, which are for all the redirects together. */
export async function publicGet<T>(
  url: string,
  config: AxiosRequestConfig,
  proxy: Agents | undefined,
  maxRedirects: number,
): Promise<{ response: AxiosResponse<T>; finalUrl: string }> {
  if (!proxy) {
    const response = await axios.get<T>(url, { ...config, ...publicHttpAgents(), maxRedirects });
    return { response, finalUrl: (response.request?.res?.responseUrl as string) ?? url };
  }

  // A proxy connects by itself and only the address can be looked at before, so each redirect is followed here.
  for (let left = maxRedirects; ; left--) {
    await beforeAbort(assertPublicUrl(url), config.signal as AbortSignal | undefined);
    const response = await axios.get<T>(url, {
      ...config,
      ...proxy,
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < (left > 0 ? 400 : 300),
    });
    if (response.status < 300 || !response.headers.location) return { response, finalUrl: url };
    discardBody(response.data);
    url = new URL(response.headers.location, url).href;
  }
}
