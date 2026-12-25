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

## 9. Bounce and complaint notifications (needed for M10 step C)

SES can report every delivery, bounce and complaint. The app will receive these over HTTPS. Set this up
when the M10 sending engine is ready; the endpoint URL will be given then.

1. SES → **Configuration sets → Create set** (for example `leadatlas-campaigns`).
2. **Event destinations → Add destination → Amazon SNS**, events: *Send, Delivery, Bounce, Complaint,
   Reject*.
3. Create an SNS topic, then add an **HTTPS subscription** to the app's webhook URL (to be provided).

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

# Replies and bounces are read from the Hostinger mailbox
IMAP_HOST=imap.hostinger.com
IMAP_PORT=993
IMAP_USER=sales@your-domain.com
IMAP_PASS=<Hostinger mailbox password>
```

`SMTP_FROM_EMAIL` must be on the domain verified in step 3. Restart the worker after changing `.env`.

## Checklist

- [ ] AWS account with MFA and a cost budget alert
- [ ] One EU region chosen
- [ ] Sending domain verified, DKIM successful
- [ ] Custom MAIL FROM with MX + SPF
- [ ] DMARC record (`p=none` to start)
- [ ] Sandbox test: SPF, DKIM, DMARC all PASS
- [ ] Production access approved; daily quota noted
- [ ] SMTP credentials stored safely
- [ ] Configuration set + SNS (when M10 step C is ready)
- [ ] Server `.env` filled, worker restarted
