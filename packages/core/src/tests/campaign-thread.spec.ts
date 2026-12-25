import { describe, it, expect } from 'vitest';
import { deliveredMessageIdHeader, sesMessageIdDomain } from '../campaigns/campaign-sender.js';

const SES_ID = '0102019a1b2c3d4e-0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0-000000';

describe('Follow-ups join the thread of the first email', () => {
  it('knows the SES domain from the SMTP host, and only for SES', () => {
    expect(sesMessageIdDomain('email-smtp.eu-central-1.amazonaws.com')).toBe('eu-central-1.amazonses.com');
    expect(sesMessageIdDomain('email-smtp.us-east-1.amazonaws.com')).toBe('email.amazonses.com');
    for (const host of ['smtp.hostinger.com', 'email-smtp.eu-central-1.amazonaws.com.evil.example', '', undefined]) expect(sesMessageIdDomain(host)).toBeUndefined();
  });

  it('builds the header only from an id it recognises', () => {
    expect(deliveredMessageIdHeader('<a@b.example>')).toBe('<a@b.example>');
    expect(deliveredMessageIdHeader(SES_ID, 'eu-central-1.amazonses.com')).toBe(`<${SES_ID}@eu-central-1.amazonses.com>`);
    expect(deliveredMessageIdHeader(SES_ID)).toBeNull();
    expect(deliveredMessageIdHeader('mock-123', 'eu-central-1.amazonses.com')).toBeNull();
    expect(deliveredMessageIdHeader('<a b@c>')).toBeNull();
    expect(deliveredMessageIdHeader(null)).toBeNull();
  });
});
