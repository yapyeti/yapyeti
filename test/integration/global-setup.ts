// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { ChildProcess, execSync, spawn } from 'child_process';

import {
  API_PORT,
  API_URL,
  CORS_ALLOWED_ORIGIN,
  DATABASE_URI,
  GLOBAL_API_KEY,
  REDIS_URI,
  WEBHOOK_TEST_SECRET,
} from './env';

const ROOT = process.cwd();

export function apiEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: 'DEV',
    DATABASE_PROVIDER: 'postgresql',
    DATABASE_CONNECTION_URI: DATABASE_URI,
    DATABASE_SAVE_DATA_INSTANCE: 'true',
    DATABASE_SAVE_DATA_HISTORIC: 'true',
    VOIP_ENABLED: 'true',
    DATABASE_SAVE_DATA_NEW_MESSAGE: 'true',
    CACHE_REDIS_ENABLED: 'true',
    CACHE_REDIS_URI: REDIS_URI,
    CACHE_REDIS_SAVE_INSTANCES: 'true',
    CACHE_LOCAL_ENABLED: 'false',
    AUTHENTICATION_API_KEY: GLOBAL_API_KEY,
    AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES: 'true',
    SERVER_TYPE: 'http',
    SERVER_PORT: String(API_PORT),
    SERVER_URL: API_URL,
    TELEMETRY_ENABLED: 'false',
    CHATWOOT_ENABLED: 'true',
    WA_BUSINESS_APP_SECRET: WEBHOOK_TEST_SECRET,
    EVOLUTION_WEBHOOK_SECRET: WEBHOOK_TEST_SECRET,
    TYPEBOT_ENABLED: 'true',
    OPENAI_ENABLED: 'true',
    DIFY_ENABLED: 'true',
    // The suite connects from loopback, which is not on this list.
    PROMETHEUS_METRICS: 'true',
    METRICS_ALLOWED_IPS: '10.0.0.100',
    // Nothing listens there: with a region set, signing a URL needs no connection.
    S3_ENABLED: 'true',
    S3_ENDPOINT: '127.0.0.1',
    S3_PORT: '1',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'integration',
    S3_ACCESS_KEY: 'integration',
    S3_SECRET_KEY: 'integration',
    LOG_LEVEL: 'ERROR,WARN',
    LOG_BAILEYS: 'silent',
    WEBSOCKET_ENABLED: 'true',
    WEBSOCKET_GLOBAL_EVENTS: 'true',
    // A restricted origin, as production deployments set it; requests from Node carry no Origin header.
    CORS_ORIGIN: CORS_ALLOWED_ORIGIN,
  };
}

export async function waitForHttp(url: string, child: ChildProcess, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`API exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`API did not answer ${url} in ${timeoutMs}ms: ${String(lastError)}`);
}

export default async function setup() {
  const env = apiEnv();

  execSync('npm run db:deploy', { cwd: ROOT, env, stdio: 'inherit' });

  // No license is seeded. The API must answer without one, and the suite fails if a gate comes back.

  // Runs the built bundle, as the production image does. `npm run build` must run first.
  const child = spawn(process.execPath, ['dist/main.js'], { cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit'] });

  await waitForHttp(`${API_URL}/`, child, 120_000);

  return () => {
    // Only this run's API process is stopped.
    if (child.exitCode === null) child.kill('SIGTERM');
  };
}
