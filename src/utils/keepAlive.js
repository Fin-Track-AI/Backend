import http from 'node:http';
import https from 'node:https';
import { config } from '../config/env.js';
import { logger } from './logger.js';

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes (below Render's 15-minute idle spin-down)
const REQUEST_TIMEOUT_MS = 10 * 1000;

/**
 * Periodically pings the service's own public /health endpoint so Render free-tier
 * instances do not go idle after 15 minutes of inactivity.
 *
 * Activates only in production when RENDER_EXTERNAL_URL (auto-set by Render)
 * or KEEP_ALIVE_URL is configured and ENABLE_KEEP_ALIVE is not 'false'.
 */
export const startKeepAlive = () => {
  if (config.nodeEnv !== 'production' || process.env.ENABLE_KEEP_ALIVE === 'false') {
    return () => {};
  }

  const baseUrl = (process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  if (!baseUrl) {
    return () => {};
  }

  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/health`;
  const parsedInterval = Number(process.env.KEEP_ALIVE_INTERVAL_MS);
  const intervalMs = Number.isFinite(parsedInterval) && parsedInterval >= 60_000
    ? parsedInterval
    : DEFAULT_INTERVAL_MS;

  const client = healthUrl.startsWith('https://') ? https : http;

  const ping = () => {
    const req = client.get(healthUrl, { timeout: REQUEST_TIMEOUT_MS }, (res) => {
      // Drain response body so the socket is freed immediately
      res.resume();
      if (res.statusCode && res.statusCode >= 400) {
        logger.warn(`Keep-alive ping returned HTTP ${res.statusCode}`);
      }
    });

    req.on('timeout', () => {
      req.destroy(new Error('Keep-alive ping timed out'));
    });

    req.on('error', (err) => {
      logger.warn(`Keep-alive ping failed: ${err.message}`);
    });
  };

  const timer = setInterval(ping, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  logger.info(`Keep-alive enabled: pinging ${healthUrl} every ${Math.round(intervalMs / 60000)}m`);

  return () => {
    clearInterval(timer);
  };
};
