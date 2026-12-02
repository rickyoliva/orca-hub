export class RateLimiter {
  constructor({ windowMs, maxAttempts }) {
    this.windowMs = windowMs;
    this.maxAttempts = maxAttempts;
    this.buckets = new Map(); // key -> number[] timestamps
  }

  check(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const list = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (list.length >= this.maxAttempts) {
      const oldest = list[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, list);
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    this.buckets.set(key, list);
    return { allowed: true, remaining: this.maxAttempts - list.length, retryAfterSec: 0 };
  }

  recordAttempt(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const list = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    list.push(now);
    this.buckets.set(key, list);
    const remaining = Math.max(0, this.maxAttempts - list.length);
    const retryAfterSec = list.length >= this.maxAttempts
      ? Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000))
      : 0;
    return { allowed: list.length <= this.maxAttempts, remaining, retryAfterSec };
  }

  reset(key) {
    this.buckets.delete(key);
  }
}
