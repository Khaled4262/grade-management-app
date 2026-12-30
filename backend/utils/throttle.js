const { rateLimit } = require("express-rate-limit");

const MINUTE = 60 * 1000;
const MAX_TRACKED_KEYS = 10000;

function refuse(res, retryAfterSeconds) {
  res.set("Retry-After", String(retryAfterSeconds));

  return res.status(429).json({
    code: "RATE_LIMITED",
    message: `Too many attempts. Try again in ${retryAfterSeconds} seconds.`,
    retryAfterSeconds
  });
}

// Caps requests per client address.
function limitBySource({ windowMs, max }) {
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const waitMs = req.rateLimit.resetTime.getTime() - Date.now();
      refuse(res, Math.max(1, Math.ceil(waitMs / 1000)));
    }
  });
}

// Allows `limit` attempts per key, then blocks the key for a period that
// doubles each time. Attempts are counted before the password check runs, so
// parallel requests cannot slip past the limit.
class AttemptLimiter {
  constructor({ limit, windowMs = 15 * MINUTE, blockMs = 30 * 1000, maxBlockMs = 15 * MINUTE }) {
    Object.assign(this, { limit, windowMs, blockMs, maxBlockMs });
    this.entries = new Map();
  }

  // Returns 0 when the attempt may proceed, otherwise the seconds to wait.
  take(key) {
    const now = Date.now();
    let entry = this.entries.get(key);

    if (!entry || entry.expiresAt <= now) {
      this.prune(now);
      entry = { count: 0, blocks: 0, blockedUntil: 0, expiresAt: now + this.windowMs };
      this.entries.set(key, entry);
    }

    if (entry.blockedUntil !== 0 && entry.blockedUntil <= now) {
      entry.count = 0;
      entry.blockedUntil = 0;
    }

    if (entry.blockedUntil === 0 && entry.count >= this.limit) {
      const duration = Math.min(this.blockMs * 2 ** entry.blocks, this.maxBlockMs);
      entry.blocks += 1;
      entry.blockedUntil = now + duration;
      entry.expiresAt = entry.blockedUntil + this.windowMs;
    }

    if (entry.blockedUntil > now) {
      return Math.ceil((entry.blockedUntil - now) / 1000);
    }

    entry.count += 1;
    return 0;
  }

  // Forgets a key after a successful attempt.
  clear(key) {
    this.entries.delete(key);
  }

  // Gives back one attempt without lifting an existing block.
  refund(key) {
    const entry = this.entries.get(key);

    if (entry && entry.count > 0) {
      entry.count -= 1;
    }
  }

  prune(now) {
    if (this.entries.size < MAX_TRACKED_KEYS) {
      return;
    }

    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}

module.exports = { AttemptLimiter, limitBySource, refuse, MINUTE };
