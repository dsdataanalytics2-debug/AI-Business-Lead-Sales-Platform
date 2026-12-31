/** Addresses of our own domain that campaigns can be sent from (through the same SES account). */
import { z } from 'zod';

/** Mail services refuse or hide emails that claim to come from these but were sent by someone else. */
const FREE_MAIL = /@(?:gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|gmx|proton|protonmail)\.[a-z.]+$/;

const displayName = z
  .string()
  .transform((v) => v.replace(/[\u0000-\u001F\u007F"<>\\]+/g, ' ').trim())
  .pipe(z.string().max(80));
const dailyLimit = z.coerce.number().int().min(1).max(2000);

export const createEmailSenderSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .email('Write a full email address, such as sales@your-domain.com')
      .refine((v) => !FREE_MAIL.test(v), 'Use an address of your own domain, not Gmail or Yahoo'),
    displayName: displayName.optional().transform((v) => v || null),
    dailyLimit: dailyLimit.default(200)
  })
  .strict();
export type CreateEmailSenderInput = z.infer<typeof createEmailSenderSchema>;

export const updateEmailSenderSchema = z
  .object({ displayName: displayName.optional(), dailyLimit: dailyLimit.optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to update');
export type UpdateEmailSenderInput = z.infer<typeof updateEmailSenderSchema>;

export type EmailSenderTestStatus = 'REQUESTED' | 'SENDING' | 'SENT' | 'FAILED';

export interface EmailSenderDto {
  id: string;
  email: string;
  displayName: string | null;
  dailyLimit: number;
  isActive: boolean;
  /** Active and tested: campaigns can use it. */
  usable: boolean;
  testStatus: EmailSenderTestStatus | null;
  testToEmail: string | null;
  testError: string | null;
}

export interface EmailSenderListDto {
  /** The main address of the app, used when no sender is chosen; null when not configured. */
  mainEmail: string | null;
  senders: EmailSenderDto[];
}
