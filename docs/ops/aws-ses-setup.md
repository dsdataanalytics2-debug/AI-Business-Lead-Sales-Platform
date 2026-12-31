# AWS SES setup for campaign email (owner steps)

LeadAtlas sends campaign email through **Amazon SES** and receives replies in a **Hostinger mailbox**.
You (the owner) create every AWS resource. The app only needs the SMTP settings at the end, put into
`.env` on the server. Never paste keys or passwords into chat, tickets or code.

AWS changes its console and rules from time to time. Where this guide says "check", confirm the
current value in the AWS console or documentation before you rely on it.

---

## 0. Before you start

- A domain you control at Hostinger (DNS is edited in hPanel → Domains → DNS / Nameservers).
  A separate sending domain (for example `getleadatlas.com` next to your main domain) keeps your main
  domain's reputation safe if a campaign goes badly.
- A Hostinger mailbox for replies, for example `sales@your-domain.com`.
- A payment card for the AWS account.

## 1. Create the AWS account and protect it

1. Sign up at aws.amazon.com.
2. Turn on MFA for the root user, then stop using the root user day to day: create an IAM user (or IAM
   Identity Center user) with admin rights for yourself and turn on MFA for it too.
3. **Billing → Budgets:** create a monthly cost budget with an email alert (for example $20), so an
   unexpected bill is noticed early.

## 2. Pick one region and stay in it

SES settings belong to one region. For customers in Europe, choose an EU region, for example
**Europe (Frankfurt) `eu-central-1`** or **Europe (Ireland) `eu-west-1`**. Check that SES is offered there.
Write the region down: the SMTP host contains it (`email-smtp.<region>.amazonaws.com`).

## 3. Verify the sending domain (DKIM)

1. SES console → **Configuration → Identities → Create identity → Domain**.
2. Enter the sending domain. Keep **Easy DKIM** on (RSA 2048-bit). If SES offers to publish DNS
   records in Route 53, say no: your DNS is at Hostinger.
3. SES shows **3 CNAME records**. In Hostinger hPanel → DNS, add each one as a CNAME with exactly the
   name and value SES shows. (If hPanel adds your domain to the name automatically, enter only the part
   before your domain.)
4. Wait until the identity shows **Verified** and DKIM shows **Successful**. This can take from minutes
   to a few hours.

## 4. Custom MAIL FROM domain (SPF)

1. On the same identity → **Custom MAIL FROM domain → Edit**. Use a subdomain such as
   `mail.your-domain.com`. For "Behavior on MX failure", choose "Use default MAIL FROM domain", so mail still goes out if the record breaks.
2. SES shows an **MX record** and an **SPF TXT record** for that subdomain. Add both in Hostinger DNS
   exactly as shown.
3. Your main domain's existing SPF record (for the Hostinger mailbox) stays as it is. Do not create a
   second SPF record on the same name; a name may have only one SPF record.

## 5. DMARC

Add one TXT record at `_dmarc.your-domain.com`. Start in monitoring mode:

```
v=DMARC1; p=none; rua=mailto:dmarc-reports@your-domain.com
```

After a few weeks of clean reports, move to `p=quarantine`. If a `_dmarc` record already exists, edit
it instead of adding a second one.

## 6. Test in the sandbox

A new SES account starts in the **sandbox**: it can send only to verified addresses, and only a small
number per day (check the current limits under **Account dashboard**).

1. **Identities → Create identity → Email address:** verify your own test mailbox (for example a Gmail
   address and your Hostinger reply mailbox). Click the link in the email SES sends.
2. Send a test from the SES console (**Identities → your domain → Send test email**) to one of them.
3. In the received mail, open "Show original" (Gmail). Check that **SPF, DKIM and DMARC** all say PASS.

## 7. Request production access

SES console → **Account dashboard → Request production access**. AWS reviews this by hand, and the
review can take a day or more. Answer honestly. AWS mainly wants to know:

- **What you send:** B2B sales emails to businesses about your CRM (StoreMate) and products.
- **Where the addresses come from:** say exactly that. For example, your own customer and partner lists,
  addresses businesses publish on their own websites, and inbound leads, each stored with its source and
  lawful basis.
- **How people opt out:** every email has an unsubscribe link and one-click unsubscribe headers;
  unsubscribed addresses are blocked from all future email.
- **How bounces and complaints are handled:** bounced and complaining addresses are suppressed
  automatically; sending starts small (about 50–60 a day) and grows slowly.

AWS may refuse or ask questions if the list sounds purchased or scraped without consent. After approval,
the dashboard shows your **daily sending quota** and **maximum send rate**. The app's daily limits must
stay below these numbers.

**Keep these rates low** (check the current thresholds in the SES documentation): AWS reviews accounts
whose bounce rate or complaint rate gets too high, and can pause sending. Clean lists and a slow warm-up
protect the account.

## 8. Create SMTP credentials

1. SES console → **SMTP settings**. Note the **SMTP endpoint** (`email-smtp.<region>.amazonaws.com`) and
   ports (465 for TLS, 587 for STARTTLS).
2. **Create SMTP credentials.** This makes an IAM user that may only send email. Download the
   credentials file once. These SMTP credentials are not the same as an IAM access key.
3. Keep the file safe (password manager). You need it only for the server's `.env`.

## 9. Bounce and complaint notifications

SES reports every delivery, bounce and complaint. With SES, bounces do **not** come back to the Hostinger
mailbox, so this step is required before real sending: without it the app cannot stop emailing bad
addresses or pause on complaints.

1. SES → **Configuration sets → Create set** (for example `leadatlas-campaigns`).
2. SNS → **Topics → Create topic**, type **Standard** (for example `leadatlas-ses-events`), in the same
   region. Copy its **ARN** (`arn:aws:sns:<region>:<account>:leadatlas-ses-events`).
3. Back in the configuration set: **Event destinations → Add destination → Amazon SNS**, choose the topic,
   events: *Delivery, Bounce, Complaint, Reject* (Send is optional).
4. Put `SES_CONFIGURATION_SET` (worker) and `SES_SNS_TOPIC_ARN` (API) in the server `.env` (step 10)
   and restart the API and the worker. The app then adds the configuration set and a message tag
   (`lm_id`) to every email, so each event is matched to the right email.
5. SNS → the topic → **Create subscription**, protocol **HTTPS**, endpoint
   `https://<your-app-domain>/api/v1/webhooks/ses`. The app checks Amazon's signature, accepts only the
   topic in `SES_SNS_TOPIC_ARN` and confirms the subscription itself; after a few seconds the
   subscription shows **Confirmed**.
6. Test: in the SES console send a test email to `bounce@simulator.amazonses.com` with the configuration
   set. The subscription's delivery status should show success, and the API log shows the event.

## 10. Put the settings on the server

Fill these in the server's `.env` only (never in git). The names are already in `.env.example`:

```
OUTREACH_EMAIL_PROVIDER=smtp
SMTP_HOST=email-smtp.<region>.amazonaws.com
SMTP_PORT=465
SMTP_USER=<SES SMTP username>
SMTP_PASS=<SES SMTP password>
SMTP_FROM_EMAIL=sales@your-sending-domain.com
SMTP_FROM_NAME=<your company name>
SMTP_REPLY_TO=sales@your-domain.com        # the Hostinger mailbox that receives replies
SMTP_DAILY_LIMIT=60                        # start low; raise slowly, always below the SES quota
EMAIL_FOOTER_TEXT=<company name, postal address, why the recipient gets this email>

# Replies and bounces are read from the Hostinger mailbox.
# IMAP_USER must be the same mailbox as SMTP_REPLY_TO, or replies are never seen.
IMAP_HOST=imap.hostinger.com
IMAP_PORT=993
IMAP_USER=sales@your-domain.com
IMAP_PASS=<Hostinger mailbox password>

# Campaign sending (worker) and SES events (API)
SES_CONFIGURATION_SET=leadatlas-campaigns
SES_SNS_TOPIC_ARN=arn:aws:sns:<region>:<account>:leadatlas-ses-events
CAMPAIGN_SEND_RATE_PER_SECOND=1            # at or below the SES maximum send rate
CAMPAIGN_SENDING_ENABLED=true              # last: only after every step above works
```

`SMTP_FROM_EMAIL` must be on the domain verified in step 3. Restart the API and the worker after changing
`.env`. Campaign sending stays off until `CAMPAIGN_SENDING_ENABLED=true`; even then only campaigns a person
approved and started are sent, Monday to Friday in the campaign's hours by default, under the warm-up
limits (50 a day in week 1, then 100, 200, 400, 800, 1200 and 2000) and never above `SMTP_DAILY_LIMIT`.

## 11. More sending addresses

Campaigns can be sent from more addresses than `SMTP_FROM_EMAIL`. No extra password is needed: they all use
the same SES account, and replies keep going to the mailbox in `SMTP_REPLY_TO`.

1. An address on a domain that is already verified needs nothing in SES. For another domain, do steps 3 to 5
   for it first, in the same region.
2. In the app, an admin opens Settings → "আমাদের Email", adds the address and sends the test email. The address
   can be chosen for a campaign only after the test was accepted, so `CAMPAIGN_SENDING_ENABLED` must be `true`.
3. `SMTP_DAILY_LIMIT` is the total of all addresses together. Each address also has its own daily limit, and the
   warm-up counts per address and per domain, so adding addresses does not make a new domain send faster.

## Checklist

- [ ] AWS account with MFA and a cost budget alert
- [ ] One EU region chosen
- [ ] Sending domain verified, DKIM successful
- [ ] Custom MAIL FROM with MX + SPF
- [ ] DMARC record (`p=none` to start)
- [ ] Sandbox test: SPF, DKIM, DMARC all PASS
- [ ] Production access approved; daily quota noted
- [ ] SMTP credentials stored safely
- [ ] Configuration set + SNS topic + HTTPS subscription confirmed, simulator bounce received
- [ ] Server `.env` filled, worker restarted
