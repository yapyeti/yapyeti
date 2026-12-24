// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { sendTelemetry } from '@utils/sendTelemetry';
import { NextFunction, Request, Response } from 'express';

class Telemetry {
  public collectTelemetry(req: Request, res: Response, next: NextFunction): void {
    // The route is known once a handler has answered. Its pattern is sent, never the path, which names the instance.
    res.once('finish', () => {
      if (req.route) sendTelemetry(`${req.baseUrl}${req.route.path}`);
    });

    next();
  }
}

export default Telemetry;
