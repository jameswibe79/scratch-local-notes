export const PRIVACY_IDLE_MS = 5 * 60 * 1000;

export function privacyIdleRemaining(lastActivityAt, now = Date.now()) {
  const elapsed = Math.max(0, now - lastActivityAt);
  return Math.max(0, PRIVACY_IDLE_MS - elapsed);
}
