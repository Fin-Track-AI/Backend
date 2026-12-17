import http from 'node:http';
import https from 'node:https';
import { config } from '../config/env.js';
import { logger } from './logger.js';

const MIN_INTERVAL_MS = 8 * 60 * 1000;  // 8 minutes
const MAX_INTERVAL_MS = 12 * 60 * 1000; // 12 minutes (safely below Render's 15-minute idle spin-down)
const REQUEST_TIMEOUT_MS = 10 * 1000;

const getNextDelayMs = (fixedIntervalMs) => {
  if (fixedIntervalMs) {
    return fixedIntervalMs;
  }
  return Math.floor(MIN_INTERVAL_MS + Math.random() * (MAX_INTERVAL_MS - MIN_INTERVAL_MS));
};

/**
 * Periodically pings the service's own public /health endpoint with jittered intervals
 * so Render free-tier instances do not go idle after 15 minutes of inactivity.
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
  const fixedIntervalMs = Number.isFinite(parsedInterval) && parsedInterval >= 60_000
    ? parsedInterval
    : null;

  const client = healthUrl.startsWith('https://') ? https : http;
  let timer = null;
  let stopped = false;

  const scheduleNext = () => {
    if (stopped) {
      return;
    }
    const delayMs = getNextDelayMs(fixedIntervalMs);
    timer = setTimeout(() => {
      ping();
      scheduleNext();
    }, delayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  };

  const ping = () => {
    const req = client.get(
      healthUrl,
      {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; FinTrackClient/1.0)',
          Accept: 'application/json',
        },
      },
      (res) => {
        // Drain response body so the socket is freed immediately
        res.resume();
        if (res.statusCode && res.statusCode >= 400) {
          logger.warn(`Keep-alive ping returned HTTP ${res.statusCode}`);
        }
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Keep-alive ping timed out'));
    });

    req.on('error', (err) => {
      logger.warn(`Keep-alive ping failed: ${err.message}`);
    });
  };

  scheduleNext();
  logger.info(`Keep-alive enabled for ${healthUrl} (8-12m jittered interval)`);

  return () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
  };
};
