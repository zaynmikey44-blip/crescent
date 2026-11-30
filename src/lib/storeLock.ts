import { getTargetEpochMs } from './countdown.ts';
import type { StoreSettings } from '../types/crescent.ts';

/**
 * Single authoritative predicate determining whether the public CRESCENT storefront
 * is currently gated behind Early Access / Store Lock.
 */
export function isStoreGateActive(
  settings: Partial<StoreSettings> | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!settings) return false;
  if (settings.early_access_enabled) return true;
  if (settings.store_password_enabled) return true;
  if (settings.store_visible === false) return true;
  if (settings.allow_prelaunch_preview === false) {
    const targetMs = getTargetEpochMs(
      settings.launch_date_iso || '',
      settings.launch_timezone || 'Africa/Casablanca'
    );
    if (targetMs > nowMs) return true;
  }
  return false;
}
