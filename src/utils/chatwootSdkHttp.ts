import { publicHttpAgents } from '@utils/publicHttpAgents';
import axios, { type AxiosStatic } from 'axios';
import { createRequire } from 'module';

const sdkPath = createRequire(import.meta.url).resolve('@figuro/chatwoot-sdk');
const sdkAxios: AxiosStatic = createRequire(sdkPath)('axios');

// With a shared copy the defaults below would also reach the addresses that the operator sets in the environment.
if (sdkAxios === axios) throw new Error('The Chatwoot SDK shares axios with the API');

const MAX_BYTES = 10 * 1024 * 1024;

// This axios also reads ALL_PROXY and the proxy of npm. The one that the SDK asks for only reads these two, and
// changing the way to Chatwoot of a server that has the others would be a surprise.
sdkAxios.interceptors.request.use((config) => {
  const name = /^https:/i.test(config.url) ? 'https_proxy' : 'http_proxy';
  if (!process.env[name] && !process.env[name.toUpperCase()]) config.proxy = false;
  return config;
});

/**
 * The Chatwoot SDK sends its requests with its own copy of axios and takes no agent.
 * The agents go in the defaults of that copy, so a redirect to an internal address is stopped as well.
 */
export function protectChatwootSdk(): void {
  Object.assign(sdkAxios.defaults, {
    httpAgent: undefined,
    httpsAgent: undefined,
    ...publicHttpAgents(),
    // These stay for every request, so no signal here: it would run out once and for all.
    maxContentLength: MAX_BYTES,
    maxBodyLength: MAX_BYTES,
    timeout: 120_000,
  });
}
