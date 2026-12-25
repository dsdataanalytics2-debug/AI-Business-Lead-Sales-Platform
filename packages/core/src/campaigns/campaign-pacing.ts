/**
 * M10 step C: when and how many campaign emails may go out. Pure functions,
 * no database. The scheduler loads the counts and asks these.
 *
 * The warm-up table and the auto-pause limits are this app's own conservative
 * choices, not provider rules; the owner's SMTP_DAILY_LIMIT (kept below the
 * SES quota) is always the hard ceiling on top.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SendWindow {
  /** IANA time zone, e.g. Europe/Berlin. */
  readonly timezone: string;
  /** "HH:MM", 24h, in the time zone. */
  readonly start: string;
  readonly end: string;
  /** 0 = Sunday … 6 = Saturday. */
  readonly days: readonly number[];
}

export function isValidTimeZone(timezone: string): boolean {
  if (!timezone || typeof timezone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** "09:30" → 570; null when not a valid 24h time. */
export function parseClockTime(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday and minutes since local midnight (with seconds) in a time zone. */
export function localClock(timezone: string, now: Date): { weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  const minutes = Number(get('hour')) * 60 + Number(get('minute')) + Number(get('second')) / 60;
  return { weekday: WEEKDAYS[get('weekday')] ?? 0, minutes };
}

export interface SendWindowState {
  readonly open: boolean;
  /** Minutes since the window opened today (0 when closed). */
  readonly elapsedMinutes: number;
  readonly lengthMinutes: number;
  /** When today's window opened; null when the window is closed. */
  readonly openedAt: Date | null;
}

export function sendWindowState(window: SendWindow, now: Date): SendWindowState {
  const start = parseClockTime(window.start);
  const end = parseClockTime(window.end);
  const closed = (lengthMinutes = 0): SendWindowState => ({ open: false, elapsedMinutes: 0, lengthMinutes, openedAt: null });
  if (start === null || end === null || end <= start || !isValidTimeZone(window.timezone)) return closed();
  const length = end - start;
  const { weekday, minutes } = localClock(window.timezone, now);
  if (!window.days.includes(weekday) || minutes < start || minutes >= end) return closed(length);
  const elapsed = minutes - start;
  return {
    open: true,
    elapsedMinutes: elapsed,
    lengthMinutes: length,
    openedAt: new Date(now.getTime() - Math.round(elapsed * 60_000))
  };
}

/**
 * How many more emails may be queued now so that `dailyCap` is spread evenly
 * over the window instead of going out in the first minutes.
 */
export function pacedAllowance(input: { dailyCap: number; usedToday: number; window: SendWindowState }): number {
  const { dailyCap, usedToday, window } = input;
  if (!window.open || dailyCap <= 0 || window.lengthMinutes <= 0) return 0;
  const fraction = Math.min(1, (window.elapsedMinutes + 1) / window.lengthMinutes);
  const target = Math.min(dailyCap, Math.ceil(dailyCap * fraction));
  return Math.max(0, target - usedToday);
}

/** Mailbox warm-up: emails per day by day of sending (day 1 = first campaign email). */
export const CAMPAIGN_WARMUP_SCHEDULE: readonly { readonly fromDay: number; readonly dailyCap: number }[] = [
  { fromDay: 1, dailyCap: 50 },
  { fromDay: 8, dailyCap: 100 },
  { fromDay: 15, dailyCap: 200 },
  { fromDay: 22, dailyCap: 400 },
  { fromDay: 29, dailyCap: 800 },
  { fromDay: 36, dailyCap: 1200 },
  { fromDay: 43, dailyCap: 2000 }
];

export function utcDayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** 1 on the day of the first send (or when nothing was sent yet). */
export function warmupDay(firstSentAt: Date | null, now: Date): number {
  if (!firstSentAt) return 1;
  return Math.max(1, Math.floor((utcDayStart(now).getTime() - utcDayStart(firstSentAt).getTime()) / DAY_MS) + 1);
}

export function warmupDailyCap(firstSentAt: Date | null, now: Date): number {
  const day = warmupDay(firstSentAt, now);
  let cap = CAMPAIGN_WARMUP_SCHEDULE[0].dailyCap;
  for (const row of CAMPAIGN_WARMUP_SCHEDULE) if (day >= row.fromDay) cap = row.dailyCap;
  return cap;
}

/** Today's cap for a mailbox: the warm-up step, never above the owner's ceiling. */
export function mailboxDailyCap(input: { ceiling: number; firstSentAt: Date | null; now: Date }): number {
  return Math.max(0, Math.min(input.ceiling, warmupDailyCap(input.firstSentAt, input.now)));
}

export const CAMPAIGN_AUTO_PAUSE = {
  /** Bounces needed before the bounce rate counts (one early bounce is not a trend). */
  MIN_BOUNCES: 3,
  BOUNCE_RATE: 0.05,
  COMPLAINT_RATE: 0.001
} as const;

export interface CampaignHealthCounts {
  /** Emails that left the mailbox (sent, delivered, bounced or complained). */
  readonly sent: number;
  readonly bounced: number;
  readonly complained: number;
}

/** A reason to pause the campaign, or null when it may keep sending. */
export function campaignAutoPauseReason(counts: CampaignHealthCounts): string | null {
  const { sent, bounced, complained } = counts;
  if (sent <= 0) return null;
  if (complained > 0 && complained / sent >= CAMPAIGN_AUTO_PAUSE.COMPLAINT_RATE) {
    return `Paused automatically: ${complained} spam complaint${complained === 1 ? '' : 's'} out of ${sent} emails. Check the list and the text before resuming.`;
  }
  if (bounced >= CAMPAIGN_AUTO_PAUSE.MIN_BOUNCES && bounced / sent >= CAMPAIGN_AUTO_PAUSE.BOUNCE_RATE) {
    const pct = Math.round((bounced / sent) * 1000) / 10;
    return `Paused automatically: ${bounced} of ${sent} emails bounced (${pct}%). Remove bad addresses before resuming.`;
  }
  return null;
}

export const CAMPAIGN_SEND_RETRY = {
  /** Wait before trying a temporarily failed email again. */
  DELAY_MS: 15 * 60 * 1000,
  /** Attempts before the campaign pauses because the mail server keeps failing. */
  MAX_ATTEMPTS: 5,
  /** An email "being sent" longer than this was interrupted (worker stopped). */
  STALE_SENDING_MS: 15 * 60 * 1000,
  /** A queued email with no job after this long is queued again. */
  STALE_QUEUED_MS: 30 * 60 * 1000,
  MAX_PER_TICK: 20
} as const;

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}
