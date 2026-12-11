/**
 * Fail-closed rules for the cloud path.
 *
 * A cloud request is only made after App Check has produced a token on this
 * device. If it cannot (no provider configured, attestation failed, network
 * trouble), nothing is sent: the caller falls back to the on-device model or
 * shows a clear error. Pure logic; the Firebase SDK is injected.
 */

export class CloudUnavailableError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Cloud AI is unavailable: ${reason}`, options);
    this.name = 'CloudUnavailableError';
  }
}

export interface AppCheckTokenResult {
  token: string;
  error?: unknown;
}

/** Resolves only if App Check returned a usable token; otherwise throws CloudUnavailableError. */
export async function requireAppCheckToken(
  getToken: (() => Promise<AppCheckTokenResult>) | null,
  timeoutMs = 10_000,
): Promise<void> {
  if (!getToken) throw new CloudUnavailableError('App Check is not configured, so requests would be rejected.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      getToken(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), timeoutMs);
      }),
    ]);
    if (!result.token || result.error) throw new Error('no token');
  } catch {
    throw new CloudUnavailableError('App Check could not verify this app. Nothing was sent.');
  } finally {
    clearTimeout(timer);
  }
}

export type RoutePlan = { route: 'cloud' } | { route: 'on-device'; reason: string };

/**
 * Chooses where an explanation runs. Offline or forced-offline goes on-device;
 * so does a failed cloud pre-check. Never "cloud anyway".
 */
export async function planExplainRoute(
  input: { offline: boolean },
  checkCloud: () => Promise<void>,
): Promise<RoutePlan> {
  if (input.offline) return { route: 'on-device', reason: 'No network.' };
  try {
    await checkCloud();
    return { route: 'cloud' };
  } catch (error) {
    if (error instanceof CloudUnavailableError) return { route: 'on-device', reason: error.message };
    throw error;
  }
}
