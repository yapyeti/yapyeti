// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { configService, Telemetry } from '@config/env.config';
import { PRODUCT } from '@config/product.config';
import axios from 'axios';

export interface TelemetryData {
  route: string;
  apiVersion: string;
  timestamp: Date;
}

/** Off by default. Nothing is sent without TELEMETRY_ENABLED=true and a TELEMETRY_URL of your own. */
export const sendTelemetry = async (route: string): Promise<void> => {
  const telemetryConfig = configService.get<Telemetry>('TELEMETRY');

  if (!telemetryConfig.ENABLED || !telemetryConfig.URL) {
    return;
  }

  if (route === '/') {
    return;
  }

  const telemetry: TelemetryData = {
    route,
    apiVersion: PRODUCT.VERSION,
    timestamp: new Date(),
  };

  axios
    .post(telemetryConfig.URL, telemetry)
    .then(() => {})
    .catch(() => {});
};
