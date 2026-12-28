const failuresByUser = new Map();

// Fix B3: use a local fallback lockout counter without introducing Redis or a package dependency.
const lockoutSettings = () => {
  const max = Number.parseInt(process.env.LOCKOUT_MAX || "5", 10);
  const minutes = Number.parseInt(process.env.LOCKOUT_MINUTES || "15", 10);
  return {
    max: Number.isFinite(max) && max > 0 ? max : 5,
    durationMs: (Number.isFinite(minutes) && minutes > 0 ? minutes : 15) * 60 * 1000,
  };
};

// Fix B3: report an active per-user lockout and lazily discard expired entries.
export const isLocked = (userId) => {
  const key = String(userId || "");
  const entry = failuresByUser.get(key);
  if (!entry) return false;
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
    failuresByUser.delete(key);
    return false;
  }
  // Fix B3: discard old unblocked entries so the process-local fallback does not grow forever.
  if (!entry.lockedUntil && entry.updatedAt && entry.updatedAt + lockoutSettings().durationMs <= Date.now()) {
    failuresByUser.delete(key);
    return false;
  }
  return Boolean(entry.lockedUntil && entry.lockedUntil > Date.now());
};

// Fix B3: count failed password checks and set a fixed-duration lock at the configured threshold.
export const recordFailure = (userId) => {
  const key = String(userId || "");
  if (!key) return;
  const { max, durationMs } = lockoutSettings();
  const current = failuresByUser.get(key) || { count: 0, lockedUntil: null };
  if (current.lockedUntil && current.lockedUntil > Date.now()) return;
  current.count += 1;
  current.updatedAt = Date.now();
  if (current.count >= max) current.lockedUntil = Date.now() + durationMs;
  failuresByUser.set(key, current);
  // Fix B3: cap the no-Redis fallback map after pruning expired records.
  if (failuresByUser.size > 10000) {
    const staleBefore = Date.now() - durationMs;
    for (const [entryKey, entry] of failuresByUser) {
      if (entry.updatedAt <= staleBefore || (entry.lockedUntil && entry.lockedUntil <= Date.now())) failuresByUser.delete(entryKey);
    }
    while (failuresByUser.size > 10000) failuresByUser.delete(failuresByUser.keys().next().value);
  }
};

// Fix B3: clear per-user failure state after successful authentication.
export const reset = (userId) => failuresByUser.delete(String(userId || ""));
