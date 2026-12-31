import { Request, Response, NextFunction } from 'express';
import { ErrorCodes } from '@leadmate/shared';
import { checkRateLimitDistributed, resetLocalRateLimiterState } from '../lib/redis.js';

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const loginAttempts = new Map<string, RateLimitRecord>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
/** Failed attempts allowed per (IP, email) pair inside the window. */
const LOGIN_MAX_FAILURES_PER_ACCOUNT = 5;
/** Failed attempts allowed per IP across all emails (password-spraying guard). */
const LOGIN_MAX_FAILURES_PER_IP = 30;

function activeRecord(key: string, now: number): RateLimitRecord | undefined {
  const record = loginAttempts.get(key);
  if (!record) return undefined;
  if (now > record.resetTime) {
    loginAttempts.delete(key);
    return undefined;
  }
  return record;
}

function recordFailure(key: string, now: number): void {
  const record = activeRecord(key, now);
  if (record) {
    record.count += 1;
  } else {
    loginAttempts.set(key, { count: 1, resetTime: now + LOGIN_WINDOW_MS });
  }
}

/**
 * Login rate limiter.
 *
 * Only FAILED attempts (401 responses) count, and a successful login clears
 * the counter for that account. Counters are kept per (IP, email) so one
 * person mistyping a password cannot lock out everyone behind the same
 * office NAT, plus a looser per-IP cap against password spraying.
 */
export function loginRateLimiter(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || '127.0.0.1';
  const rawEmail = typeof req.body?.email === 'string' ? req.body.email : '';
  const email = rawEmail.trim().toLowerCase().slice(0, 320);
  const accountKey = `acct:${ip}:${email}`;
  const ipKey = `ip:${ip}`;
  const now = Date.now();

  const accountRecord = activeRecord(accountKey, now);
  const ipRecord = activeRecord(ipKey, now);
  const blockedRecord =
    accountRecord && accountRecord.count >= LOGIN_MAX_FAILURES_PER_ACCOUNT
      ? accountRecord
      : ipRecord && ipRecord.count >= LOGIN_MAX_FAILURES_PER_IP
        ? ipRecord
        : undefined;

  if (blockedRecord) {
    const retryAfterSeconds = Math.max(1, Math.ceil((blockedRecord.resetTime - now) / 1000));
    res.setHeader('Retry-After', retryAfterSeconds.toString());
    res.status(429).json({
      error: {
        code: ErrorCodes.RATE_LIMITED,
        message: 'Too many login attempts. Please try again in 15 minutes.',
        details: { retryAfterSeconds },
        requestId: req.id || 'unknown'
      }
    });
    return;
  }

  res.on('finish', () => {
    const finishedAt = Date.now();
    if (res.statusCode === 401) {
      recordFailure(accountKey, finishedAt);
      recordFailure(ipKey, finishedAt);
    } else if (res.statusCode >= 200 && res.statusCode < 300) {
      loginAttempts.delete(accountKey);
    }
  });

  next();
}

export function resetLoginRateLimiter(): void {
  loginAttempts.clear();
}

/**
 * Generic helper for distributed rate limiting with standardized 429 response.
 */
async function applyRateLimit(
  category: string,
  key: string,
  limit: number,
  windowSeconds: number,
  errorMessage: string,
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const result = await checkRateLimitDistributed(category, key, limit, windowSeconds);

  if (!result.allowed) {
    const now = Date.now();
    const retryAfterSeconds = Math.max(1, Math.ceil((result.resetTime - now) / 1000));
    res.setHeader('Retry-After', retryAfterSeconds.toString());
    res.status(429).json({
      error: {
        code: ErrorCodes.RATE_LIMITED,
        message: errorMessage,
        details: { retryAfterSeconds },
        requestId: req.id || 'unknown'
      }
    });
    return;
  }

  next();
}

/**
 * Legacy Online Presence Analysis rate limiter: 30 requests/min per user.
 */
export async function analyzeRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.id || req.ip || 'anonymous';
  await applyRateLimit(
    'analyze-presence',
    key,
    30,
    60,
    'Rate limit exceeded for online presence analysis. Please try again later.',
    req,
    res,
    next
  );
}

export function resetAnalyzeRateLimiter(): void {
  resetLocalRateLimiterState();
}

/**
 * Legacy Sales Assistant Draft rate limiter: 30 requests/min per user.
 */
export async function salesAssistantRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.id || req.ip || 'anonymous';
  await applyRateLimit(
    'sales-assistant-draft',
    key,
    30,
    60,
    'Rate limit exceeded for sales assistant draft generation. Please try again later.',
    req,
    res,
    next
  );
}

export function resetSalesAssistantRateLimiter(): void {
  resetLocalRateLimiterState();
}

/**
 * AI Product Analysis rate limiter: 20 requests/min per tenant.
 */
export async function aiProductAnalysisRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit(
    'ai-product-analysis',
    key,
    20,
    60,
    'Rate limit exceeded for AI product analysis. Please try again in a minute.',
    req,
    res,
    next
  );
}

/**
 * Buyer Discovery rate limiter: 15 requests/min per tenant.
 */
export async function buyerDiscoveryRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit(
    'buyer-discovery',
    key,
    15,
    60,
    'Rate limit exceeded for buyer discovery. Please try again in a minute.',
    req,
    res,
    next
  );
}

/**
 * Buyer Refresh (Find More Buyers) rate limiter: 15 requests/min per tenant.
 */
export async function buyerRefreshRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit(
    'buyer-refresh',
    key,
    15,
    60,
    'Rate limit exceeded for finding more buyers. Please try again in a minute.',
    req,
    res,
    next
  );
}

/**
 * Outreach Draft Generation rate limiter: 25 requests/min per user.
 */
export async function draftGenerationRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.id || req.ip || 'anonymous';
  await applyRateLimit(
    'outreach-draft-gen',
    key,
    25,
    60,
    'Rate limit exceeded for outreach draft generation. Please try again in a minute.',
    req,
    res,
    next
  );
}

/**
 * Location Search rate limiter: 60 requests/min per user/IP.
 */
export async function locationSearchRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.id || req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit(
    'location-search',
    key,
    60,
    60,
    'Rate limit exceeded for location search. Please try again shortly.',
    req,
    res,
    next
  );
}

/**
 * Public unsubscribe endpoint: 30 requests/min per IP.
 */
export async function unsubscribeRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit('unsubscribe', key, 30, 60, 'Too many requests. Please try again shortly.', req, res, next);
}

/**
 * Public campaign click redirect: 120 requests/min per IP (mail scanners open many links at once).
 */
export async function campaignClickRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit('campaign-click', key, 120, 60, 'Too many requests. Please try again shortly.', req, res, next);
}

/**
 * Invisible open-counting image: mail providers load it from a few shared addresses for many readers.
 */
export async function campaignOpenRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit('campaign-open', key, 1200, 60, 'Too many requests. Please try again shortly.', req, res, next);
}

/**
 * Public campaign PDF: 60 requests/min per IP.
 */
export async function campaignFileRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit('campaign-file', key, 60, 60, 'Too many requests. Please try again shortly.', req, res, next);
}

/**
 * PDF uploads: 20 per minute per tenant.
 */
export async function campaignFileUploadRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit('campaign-file-upload', key, 20, 60, 'Too many uploads at once. Please try again in a minute.', req, res, next);
}

/**
 * AI answers to campaign replies: 20 requests/min per tenant.
 */
export async function campaignReplyDraftRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit('campaign-reply-draft', key, 20, 60, 'Too many AI drafts at once. Please try again in a minute.', req, res, next);
}

/**
 * AI drafts of campaign emails: 10 requests/min per tenant.
 */
export async function campaignEmailDraftRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit('campaign-email-draft', key, 10, 60, 'Too many AI drafts at once. Please try again in a minute.', req, res, next);
}

/**
 * Campaign report downloads: 10 per minute per tenant.
 */
export async function campaignExportRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit('campaign-export', key, 10, 60, 'Too many downloads. Please try again in a minute.', req, res, next);
}

/** Test emails of sending addresses: 10 per hour per tenant. */
export async function emailSenderTestRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.user?.organizationId || req.ip || 'anonymous';
  await applyRateLimit('email-sender-test', key, 10, 3600, 'Too many test emails. Please try again later.', req, res, next);
}

/**
 * Public SES (SNS) webhook: 600 requests/min per IP; each request is also signature-checked.
 */
export async function sesWebhookRateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  const key = req.ip || req.socket.remoteAddress || '127.0.0.1';
  await applyRateLimit('ses-webhook', key, 600, 60, 'Too many requests.', req, res, next);
}

/**
 * Global helper to reset all local rate limiter state in tests.
 */
export function resetAllRateLimiters(): void {
  loginAttempts.clear();
  resetLocalRateLimiterState();
}
