# M10 — Campaign engine (build spec)

Approved by the owner on 2026-12-24/25. Rule 2.1.7 (amended): campaign email goes out only after one
person approves the whole campaign, and every email is still checked against suppression, lawful basis,
allowed country and caps. Sending is through AWS SES (SMTP); replies come to a Hostinger mailbox (IMAP).

## Steps

| Step | Scope | Status |
|---|---|---|
| A | Rule 2.1.7 amendment, decisions, SES setup guide | done |
| B | Campaign builder: campaign, 1–3 email steps (first email + up to 2 follow-ups), recipients, template variables, per-recipient preview, eligibility check, approval | done |
| C | Sending engine: BullMQ scheduler, warm-up and daily caps, send window, pause/resume/stop, auto-pause on bounces, SES events over SNS | planned |
| D | Tracking: signed click links, reply detection over IMAP (Message-ID match), stop follow-ups on reply/unsubscribe/bounce | planned |
| E | Reply inbox, AI reply drafts, approve-to-send | planned |
| F | Campaign report: sent, bounced, clicked, replied, unsubscribed, per-contact timeline, CSV | planned |

## Data model (step B)

- `EmailCampaign`: name, status (`DRAFT → APPROVED → RUNNING ⇄ PAUSED → COMPLETED`, or `CANCELLED`),
  optional product and Demo Library item, `allowedCountries` (ISO-2, required), `unknownBasisPolicy`
  (`BLOCK` or `TREAT_AS_LEGITIMATE_INTEREST`), `dailyLimit`, approval fields
  (`approvedByUserId`, `approvedAt`, `approvalHash`).
- `EmailCampaignStep`: `stepNumber` 1–3, `delayDays` (0 for step 1, ≥1 for follow-ups), subject and body
  templates.
- `EmailCampaignRecipient`: one per lead per campaign, the email chosen at add time, `status`
  (`READY`, `BLOCKED` with `blockReason`, later `SCHEDULED/SENT/REPLIED/...`), timestamps for later steps.

Editing a campaign or its recipients after approval puts it back to `DRAFT` (approval is tied to a hash
of steps, settings and recipient list). Running campaigns cannot be edited, only paused or cancelled.

## Template variables

`{{business_name}}`, `{{city}}`, `{{country}}`, `{{category}}`, `{{demo_link}}`, `{{demo_title}}`,
`{{sender_name}}`. A default can follow a bar: `{{city|your city}}`. An unknown variable is a validation
error. A recipient whose template uses a variable with no value and no default is `BLOCKED`
(`MISSING_FIELD`). The footer and unsubscribe link are added by the sender, not the template.

## Recipient checks (pure, `packages/core/src/campaigns`)

Blocked reasons: `NO_EMAIL`, `INVALID_EMAIL`, `SUPPRESSED`, `LAWFUL_BASIS_UNKNOWN`,
`COUNTRY_NOT_ALLOWED`, `DUPLICATE_EMAIL`, `MISSING_FIELD`. Which countries are allowed is the owner's
choice per campaign; the code holds no legal country list.

## API (step B) — `/api/v1/email-campaigns`

`CAMPAIGNS_MANAGE`: create, list, get, update, add/remove recipients, preview, check.
`OUTREACH_MANAGE`: approve. Every change writes an AuditLog row. All queries are scoped by organization.
