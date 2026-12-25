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
    readyLeadIds: [...snapshot.readyLeadIds].sort()
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
