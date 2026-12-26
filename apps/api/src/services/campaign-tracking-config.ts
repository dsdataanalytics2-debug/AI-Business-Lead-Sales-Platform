/** Can customers reach the app? Only then are opens, clicks and PDF views possible. */
import { deriveCampaignClickSecret, isPublicUrl } from '@leadmate/core';
import { env } from '../config/env.js';

/** Key of all tracking links; null when the unsubscribe secret is not set. */
export function trackingSecret(): string | null {
  const secret = env.UNSUBSCRIBE_TOKEN_SECRET;
  return secret && secret.length >= 32 ? deriveCampaignClickSecret(secret) : null;
}

export const isTrackingReady = (): boolean => trackingSecret() !== null && isPublicUrl(env.PUBLIC_API_URL);
