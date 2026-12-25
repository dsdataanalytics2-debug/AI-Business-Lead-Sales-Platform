# M10 — Campaign engine (build spec)

Approved by the owner on 2026-12-24/25. Rule 2.1.7 (amended): campaign email goes out only after one
person approves the whole campaign, and every email is still checked against suppression, lawful basis,
allowed country and caps. Sending is through AWS SES (SMTP); replies come to a Hostinger mailbox (IMAP).

## Steps

| Step | Scope | Status |
|---|---|---|
| A | Rule 2.1.7 amendment, decisions, SES setup guide | done |
| B | Campaign builder: campaign, 1–3 email steps (first email + up to 2 follow-ups), recipients, template variables, per-recipient preview, eligibility check, approval | done |
| C | Sending engine: BullMQ scheduler, warm-up and daily caps, send window, pause/resume/stop, auto-pause on bounces, SES events over SNS | done |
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

## Step C — sending engine

**Flow.** `APPROVED --start--> RUNNING --pause--> PAUSED --resume--> RUNNING`; `cancel` from any state
before `COMPLETED`. Start, resume and cancel need `outreach:manage`; pause needs only
`campaigns:manage` (anyone who can edit may stop sending). Every action writes an AuditLog row.
On start, `READY` recipients become `ACTIVE` with `nextSendAt = now`; `BLOCKED` stay blocked.

**Scheduler (worker, every minute, one process at a time by Redis lock).** For each `RUNNING`
campaign whose send window is open (campaign time zone, days and hours), it picks due `ACTIVE`
recipients and creates one `EmailCampaignMessage` per recipient and step (`@@unique` on recipient and
step makes a second copy impossible), then queues a send job. How many it may queue now is the
smallest of:
- the campaign's daily limit,
- the mailbox ceiling `SMTP_DAILY_LIMIT` (owner keeps it below the SES quota),
- the warm-up cap for the mailbox: days 1–7: 50, 8–14: 100, 15–21: 200, 22–28: 400, 29–35: 800,
  36–42: 1200, then 2000 (day 1 is the mailbox's first campaign email),
- the pace: sends are spread evenly over the window instead of all at the start,
- at most 20 per minute.
Days are counted in UTC.

**Switch.** The worker runs none of this unless `CAMPAIGN_SENDING_ENABLED=true`.

**Sender (worker job, rate limited, default 1 email per second).** Right before each email it checks
again: campaign still `RUNNING`, recipient still `ACTIVE`, suppression (lead contacts and the approved
address), allowed country, lawful basis, template fields. A failed check skips that contact with the
reason. The email goes through the configured email provider (SMTP to SES in production, the mock in
development) with the footer, unsubscribe link and `List-Unsubscribe` headers, Message-ID
`<message-id@sending-domain>`, and the SES headers `X-SES-CONFIGURATION-SET` / `X-SES-MESSAGE-TAGS`
(`lm_id=<message id>`) when `SES_CONFIGURATION_SET` is set. After a sent step the next step is due
`delayDays` later; after the last step the contact is `COMPLETED`.

**Errors.** Recipient rejected: contact `BOUNCED`, address suppressed. Login failure, content refused,
or the mail server failing 5 times: the campaign pauses with the reason. Daily limit or temporary
errors: the email waits 15 minutes and is tried again. An email that was being sent when the worker
stopped is not sent again (marked failed, no second copy).

**Auto-pause (own conservative limits, not SES's).** The campaign pauses when bounces are at least 3
and at least 5% of sent emails, or complaints reach 0.1% of sent emails (so one complaint pauses a
campaign under 1000 emails). A person reads the reason and resumes or cancels.

**SES events.** `POST /api/v1/webhooks/ses` receives SNS messages. The SNS signature is checked with
the signing certificate (HTTPS, host `sns.<region>.amazonaws.com` only, SSRF-guarded fetch) and the
topic must equal `SES_SNS_TOPIC_ARN`; otherwise 403. Subscription confirmations for that topic are
confirmed. Events are de-duplicated by SNS MessageId. Permanent bounce: message and contact
`BOUNCED`, address suppressed (`INVALID`). Complaint: `COMPLAINED`, suppressed (`COMPLAINT`).
Delivery: delivered time. Reject: failed. Events for single outreach emails update the delivery as
before. Transient bounces are ignored.

**Unsubscribe.** The link carries the message id, so a click also marks the contact `UNSUBSCRIBED`.
