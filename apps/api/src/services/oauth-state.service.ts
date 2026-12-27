/**
 * OAuth State Service
 *
 * Provides cryptographically secure, atomic single-use state token generation
 * and consumption for OAuth 2.0 flows (Meta Business & TikTok Business).
 *
 * SECURITY INVARIANTS:
 * - State is cryptographically random (32 bytes = 64 hex characters).
 * - Expiration: 10 minutes (600 seconds).
 * - Atomic single-use consumption: once consumed, subsequent attempts fail (no replay).
 * - Bound to tenant: organizationId, userId, provider, redirectUri, sessionHash.
 * - Multi-instance / restart resilience via Redis with seamless local fallback.
 * - Zero tokens or states exposed in server logs.
 */

import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { getRedisClient } from '../lib/redis.js';
import { ForbiddenError } from '../lib/errors.js';
import { logger } from '../middleware/logger.js';

export interface OAuthStatePayload {
  state: string;
  organizationId: string;
  userId: string;
  provider: string;
  redirectUri: string;
  sessionHash?: string;
  createdAt: number;
  expiresAt: number;
}

export const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes

// In-memory fallback map for test environments or Redis outage resilience
interface MemoryRecord {
  payload: OAuthStatePayload;
  expiresAt: number;
}
const memoryFallbackMap = new Map<string, MemoryRecord>();

export class OAuthStateService {
  /**
   * Generates a 32-byte cryptographically secure random state token,
   * binds it to the tenant context, and stores it with a 10-minute TTL.
   */
  async createState(params: {
    organizationId: string;
    userId: string;
    provider: string;
    redirectUri: string;
    sessionToken?: string;
  }): Promise<string> {
    if (!params.sessionToken) {
      throw new ForbiddenError('Sign in before connecting an account');
    }

    const state = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const expiresAt = now + OAUTH_STATE_TTL_SECONDS * 1000;

    const sessionHash = crypto.createHash('sha256').update(params.sessionToken).digest('hex');

    const payload: OAuthStatePayload = {
      state,
      organizationId: params.organizationId,
      userId: params.userId,
      provider: params.provider.toLowerCase().replace(/_/g, '-'),
      redirectUri: params.redirectUri,
      sessionHash,
      createdAt: now,
      expiresAt
    };

    const redisKey = `${env.REDIS_KEY_PREFIX}:oauth_state:${state}`;
    const redis = getRedisClient();

    if (redis && redis.status === 'ready') {
      try {
        await redis.set(redisKey, JSON.stringify(payload), 'EX', OAUTH_STATE_TTL_SECONDS);
        return state;
      } catch (err: any) {
        logger.debug(`[OAuthStateService] Redis set error, using local fallback: ${err.message}`);
      }
    }

    // Local memory fallback
    memoryFallbackMap.set(state, { payload, expiresAt });
    this.cleanExpiredMemoryRecords();

    return state;
  }

  /**
   * Atomically consumes a state token.
   * Returns the stored state payload if valid and unexpired;
   * deletes it immediately so that any subsequent read returns null (replay defense).
   */
  async consumeState(state: string): Promise<OAuthStatePayload | null> {
    if (!state || typeof state !== 'string' || state.length < 32) {
      return null;
    }

    const redisKey = `${env.REDIS_KEY_PREFIX}:oauth_state:${state}`;
    const redis = getRedisClient();

    if (redis && redis.status === 'ready') {
      try {
        // Atomic GET and DEL in a single transaction
        const pipeline = redis.multi();
        pipeline.get(redisKey);
        pipeline.del(redisKey);
        const results = await pipeline.exec();

        if (results && results[0] && results[0][1]) {
          const raw = results[0][1] as string;
          const payload = JSON.parse(raw) as OAuthStatePayload;
          if (Date.now() > payload.expiresAt) {
            return null; // Expired
          }
          return payload;
        }
      } catch (err: any) {
        logger.debug(`[OAuthStateService] Redis consume error, falling back: ${err.message}`);
      }
    }

    // Local fallback check
    const record = memoryFallbackMap.get(state);
    if (!record) {
      return null;
    }

    // Atomic delete on first read
    memoryFallbackMap.delete(state);

    if (Date.now() > record.expiresAt) {
      return null;
    }

    return record.payload;
  }

  /**
   * Validates browser session hash against stored state session hash.
   */
  verifySessionBinding(storedState: OAuthStatePayload, rawSessionToken?: string): boolean {
    if (!storedState.sessionHash || !rawSessionToken) {
      return false;
    }
    const computedHash = crypto.createHash('sha256').update(rawSessionToken).digest('hex');
    try {
      const a = Buffer.from(computedHash, 'hex');
      const b = Buffer.from(storedState.sessionHash, 'hex');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  /**
   * Removes expired memory fallback entries.
   */
  private cleanExpiredMemoryRecords(): void {
    const now = Date.now();
    for (const [key, value] of memoryFallbackMap.entries()) {
      if (now > value.expiresAt) {
        memoryFallbackMap.delete(key);
      }
    }
  }

  /**
   * Clears state (useful for tests).
   */
  resetState(): void {
    memoryFallbackMap.clear();
  }
}

export const oauthStateService = new OAuthStateService();
