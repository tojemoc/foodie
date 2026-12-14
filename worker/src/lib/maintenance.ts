import type { Env } from '../types.js';

export function maintenanceModeEnabled(env: Pick<Env, 'MAINTENANCE_MODE'>): boolean {
  const value = env.MAINTENANCE_MODE?.trim().toLowerCase();
  return value === '1' || value === 'true';
}
