/**
 * M10 approval hash: what a person approved. If settings, steps or the recipient
 * list change afterwards, the hash no longer matches and the campaign must be
 * approved again before anything is sent.
 */
import { createHash } from 'node:crypto';

export interface CampaignApprovalSnapshot {
  name: string;
  productId: string | null;
  demoLibraryItemId: string | null;
  allowedCountries: readonly string[];
  unknownBasisPolicy: string;
  dailyLimit: number;
  steps: readonly { stepNumber: number; delayDays: number; subjectTemplate: string; bodyTemplate: string }[];
  /** Lead ids of READY recipients. */
  readyLeadIds: readonly string[];
  /** Send window (time zone, hours, days); part of what is approved. */
  schedule?: { timezone: string; start: string; end: string; days: readonly number[] };
  /** Whether links are rewritten for click counting. */
  trackClicks?: boolean;
  trackOpens?: boolean;
  fileId?: string | null;
  /** Chosen sending address; null or missing is the main address of the app. */
  sender?: { id: string; email: string } | null;
}

export function computeCampaignApprovalHash(snapshot: CampaignApprovalSnapshot): string {
  const canonical = {
    name: snapshot.name,
    productId: snapshot.productId,
    demoLibraryItemId: snapshot.demoLibraryItemId,
    allowedCountries: [...snapshot.allowedCountries].map((c) => c.toUpperCase()).sort(),
    unknownBasisPolicy: snapshot.unknownBasisPolicy,
    dailyLimit: snapshot.dailyLimit,
    steps: [...snapshot.steps]
      .sort((a, b) => a.stepNumber - b.stepNumber)
      .map((s) => [s.stepNumber, s.delayDays, s.subjectTemplate, s.bodyTemplate]),
    readyLeadIds: [...snapshot.readyLeadIds].sort(),
    ...(snapshot.schedule
      ? {
          schedule: [
            snapshot.schedule.timezone,
            snapshot.schedule.start,
            snapshot.schedule.end,
            [...snapshot.schedule.days].sort((a, b) => a - b)
          ]
        }
      : {}),
    ...(snapshot.trackClicks !== undefined ? { trackClicks: snapshot.trackClicks } : {}),
    // Only when used, so campaigns approved before these existed keep their hash.
    ...(snapshot.trackOpens ? { trackOpens: true } : {}),
    ...(snapshot.fileId ? { fileId: snapshot.fileId } : {}),
    ...(snapshot.sender ? { sender: [snapshot.sender.id, snapshot.sender.email.toLowerCase()] } : {})
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
