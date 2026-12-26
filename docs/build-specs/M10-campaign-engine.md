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
| D | Tracking: signed click links, reply detection over IMAP (Message-ID match), stop follow-ups on reply/unsubscribe/bounce | done |
| E | Reply inbox, AI reply drafts, approve-to-send | done |
| F | Campaign report: sent, bounced, clicked, replied, unsubscribed, per-contact timeline, CSV | done |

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

## Step D — clicks and replies

Migration `20261225180000_email_campaign_clicks_replies`: `email_campaigns.track_clicks` (default on,
part of the approval hash), click counts and first-click / replied times on recipients and messages, new
tables `email_campaign_links` (one row per link in a sent email) and `email_campaign_replies`.

**Clicks.** When a campaign has *Count link clicks* on and the worker has `PUBLIC_API_URL` and
`UNSUBSCRIBE_TOKEN_SECRET`, each http(s) link in the email (at most 50, URL ≤ 2000 characters) is sent
as `<PUBLIC_API_URL>/api/v1/c/<message id>.<position>.<signature>`. The signature is an HMAC with a
key derived from `UNSUBSCRIBE_TOKEN_SECRET` (separate purpose string). The stored email body is the
approved text with the original links. `GET /api/v1/c/:token` checks the signature, reads the target
URL from `email_campaign_links` (never from the request, so it is not an open redirect), counts the click
on the link, the email and the contact, and answers 302 with `Cache-Control: no-store`,
`Referrer-Policy: no-referrer`. `HEAD` (link scanners) redirects without counting. Bad or unknown
tokens get a 404 page. Limited to 120 requests a minute per IP. Opens: see *Opens and PDF views*.

Known limit: mail security scanners that follow links with `GET` are counted as clicks. The report
shows clicks as "clicked a link", not as proof a person read the email.

**Replies.** The IMAP mailbox reader (the same read-only poller as bounces: every `IMAP_POLL_INTERVAL_MS`, default 10 minutes; mail from the last 3 days)
treats every message that is not a bounce report as a possible reply. Match order: a Message-ID of ours
(`<uuid@sending-domain>`) in `In-Reply-To` / `References` (HEADER), or the id Amazon SES put there instead
(SES overrides our Message-ID; its id comes from the SMTP answer `250 Ok <id>` and is stored as
`provider_message_id`), else the sender address equals
the address of a campaign email sent in the last 30 days (SENDER). Mail from our own domain is ignored.
A reply is stored once per (organization, Message-ID) with the text without the quoted earlier email.
Follow-ups carry In-Reply-To/References of the earlier emails to the same contact, so they appear in the
same thread. The SES Message-ID domain is not documented by AWS: confirm it in the first real test.

A reply stops the sequence: contact `REPLIED` (no further follow-ups, queued ones are skipped), the
email gets its replied time. Automatic answers (`Auto-Submitted`, `X-Autoreply`, `Precedence:
bulk/auto_reply`, out-of-office subjects in EN/DE/FR/ES/IT/NL) are stored and flagged but do not stop
the sequence. A contact that already unsubscribed, bounced or complained keeps that status.

`IMAP_USER` must be the mailbox in `SMTP_REPLY_TO`, and `SMTP_FROM_EMAIL` must be on the sending
domain that appears in our Message-IDs.

**Web.** Builder section 1 has *Count link clicks*. Section 5 shows "Clicked a link" and "Replied"
(contacts); the contact list shows clicks per contact and a "Replied" filter. Reading and answering
replies is step E.

## Opens and PDF views (added 2026-12-26)

Migration `20261226120000_email_campaign_opens_and_files` only adds: `track_opens` and `file_id` on campaigns, open and
PDF-view counts on recipients and messages, table `email_campaign_files` (the PDF itself, never changed after upload).

**Opens.** With *Count opens* on (new campaigns: on; campaigns made before: off) the SMTP provider adds an HTML version of the
same text with a 1×1 image at `/api/v1/o/<message id>.<signature>`. Contacts in the EU/EEA, the UK, Switzerland, or without
a known country never get the image: their email stays plain text (`canTrackOpens`). Opens are approximate: some mail
programs load images by themselves, others block them.

**PDF.** One PDF per campaign (10 MB, checked by content), placed with `{{pdf_link}}`. Each contact gets an own signed link
`/api/v1/f/<message id>.<signature>`; a `GET` returns the PDF and counts a view, `HEAD` is not counted. The link is not
counted as a link click. The easy page adds the line "PDF: <link>" by itself. Staff open the file through
`GET /api/v1/email-campaigns/files/:id`, which is not counted. Like clicks, a mail scanner that follows links counts as a view.

**Public address.** Everything above and click counting need `PUBLIC_API_URL` to be a public address, set for **both** the API
and the worker. Without it emails go out uncounted and the screens say "not counted yet" instead of 0; a campaign with a PDF
link cannot be approved, and the worker pauses it, because the customer could not open the file.

**Report.** Campaign report, contact history and CSV show opens and PDF views; each rate is a share of the contacts that could
be counted. `GET /api/v1/email-campaigns/results?days=7|30|90` gives opens, clicks, PDF views and replies of all emails sent
in the period and in the period before (dashboard and Campaigns page).

## Step E — reply inbox and answers

Migration `20261225200000_email_campaign_answers`: replies get `classification`, `reference_ids`, `status`
(`OPEN`, `ANSWERED`, `CLOSED`) and `closed_at`; new table `email_campaign_answers` (one answer per reply:
`DRAFT → APPROVED → SENDING → SENT` or `FAILED`).

**Reading a reply.** Before anything is judged, the quoted email, our footer and lines of the email we sent
are removed (our footer itself talks about stopping emails). The topic comes from the existing rule-based
classifier. Automatic answers are stored as `CLOSED` without a topic.

**"Stop writing to me".** Requests to stop are recognised in English, German, French, Spanish, Italian, Dutch
and Bangla. The sender address and the address we wrote to go on the SuppressionList (EMAIL, `OPT_OUT`)
in the same transaction that stores the reply; the contact becomes `UNSUBSCRIBED`. Other wording or other
languages are not recognised: a person has to read those replies and add the suppression.

**Drafts.** `POST /api/v1/campaign-replies/:id/draft` asks the organization's configured AI (Gemini) on
request, never automatically. The AI gets: our company name, the contact's company, category and city, the
product name, description, selling price and minimum order (never the cost price), the active demo link, the
email we sent and the reply. Email addresses and phone numbers are removed first. The reply is fenced as
untrusted text. The approver sees warnings for facts the AI did not have, unknown links, amounts that are not
in the product record, and unfilled brackets. When AI is off or fails, a frame with
`[Write your answer here]` is offered; it cannot be approved unchanged.

**Approval (rule 2.1.7).** The approver sends back the exact subject and text they read; that text is stored
and sent. Until the worker picks it up it can be withdrawn. A suppressed contact gives 409
`SUPPRESSED_CONTACT` for drafting and approving, and suppression is checked again when sending.

**Sending.** The worker sends approved answers at each scheduler tick (`CAMPAIGN_SENDING_ENABLED=true`), at
most 10 per tick, with `In-Reply-To` / `References`, the footer and the unsubscribe link. The campaign's send
window and warm-up pacing do not apply (the person wrote to us); `SMTP_DAILY_LIMIT` does. Temporary errors are
retried up to 5 times, a used-up daily limit for 48 hours. A send that may have gone out is never repeated:
it becomes `FAILED` for a person to check. A bounce puts the reply back to `OPEN`.

| Route (`/api/v1/campaign-replies`) | Permission |
|---|---|
| `GET /`, `GET /:id`, `POST /:id/draft`, `PUT /:id/answer`, `POST /:id/answer/withdraw`, `/close`, `/reopen` | campaigns:manage |
| `POST /:id/answer/approve` | campaigns:manage + outreach:send |

**Web.** Campaigns → Replies: To answer / Answered / Closed, the conversation, the draft and the approval.

## Step F — report

No migration; everything is read from the campaign tables. Routes under `/api/v1/email-campaigns/:id`
(campaigns:manage):

- `GET /report`: totals, per email, per day in the campaign time zone, per country, top 20 links, reply
  topics. Contacted, clicked, replied, unsubscribed and bounced count **contacts**, once each; rates are a
  share of contacted contacts. "Emails sent" counts every email that left the mailbox, follow-ups included.
- `GET /recipients/:recipientId/timeline`: added, sent, delivered, clicked (first click and count), bounced,
  complaint, reply, our answer, unsubscribed.
- `GET /report.csv` (also needs leads:export; audited; 10 a minute): one line per contact, streamed in
  batches. Contacts on the suppression list have no address in the file. Cells that look like formulas are
  neutralised.

**Web.** Section 6 Report on a started campaign (numbers, three daily charts, tables, CSV) and *History* per
contact in section 3. Clicks can be a little too high because some mail filters open links by themselves.
