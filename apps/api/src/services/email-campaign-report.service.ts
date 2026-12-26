/**
 * M10 step F: what happened to a campaign. Read-only; scoped by organization.
 */
import prisma, { Prisma } from '@leadmate/db';
import type { EmailCampaignReportDto, EmailCampaignReportRow, EmailCampaignStatus, EmailCampaignTimelineDto, EmailResultsDto, EmailResultsPeriod } from '@leadmate/shared';
import { csvRow, findSuppressedCampaignLeadIds } from '@leadmate/core';
import { isTrackingReady } from './campaign-tracking-config.js';
import { NotFoundError } from '../lib/errors.js';
import type { EmailCampaignContext } from './email-campaign.service.js';

/** Statuses of an email that left the mailbox, whatever happened next. */
const LEFT_MAILBOX = ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'];
const EXPORT_BATCH = 500;

type CountRow = { key: string } & EmailCampaignReportRow;
type DayKey = 'sent' | 'opened' | 'clicked' | 'pdfViewed' | 'replied';

export class EmailCampaignReportService {
  private async load(id: string, organizationId: string) {
    const campaign = await prisma.emailCampaign.findFirst({
      where: { id, organizationId },
      include: { steps: { orderBy: { stepNumber: 'asc' } }, file: { select: { fileName: true } } }
    });
    if (!campaign) throw new NotFoundError('Campaign not found');
    return campaign;
  }

  async report(id: string, ctx: EmailCampaignContext): Promise<EmailCampaignReportDto> {
    const org = ctx.organizationId;
    const campaign = await this.load(id, org);
    const scope = { campaignId: id, organizationId: org };
    const left = Prisma.join(LEFT_MAILBOX);
    const day = (column: Prisma.Sql) => Prisma.sql`to_char(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${campaign.timezone}, 'YYYY-MM-DD')`;

    const contactDays = (column: Prisma.Sql) => prisma.$queryRaw<{ date: string; n: number }[]>`
        SELECT ${day(column)} AS date, count(*)::int AS n FROM email_campaign_recipients
        WHERE campaign_id = ${id} AND organization_id = ${org} AND ${column} IS NOT NULL GROUP BY 1`;

    const [contacts, countries, steps, statuses, sentDays, openDays, clickDays, pdfDays, replyDays, links, replies, [tracked]] = await Promise.all([
      prisma.emailCampaignRecipient.count({ where: scope }),
      prisma.$queryRaw<CountRow[]>`
        SELECT l.country AS key,
               count(*)::int AS contacted,
               count(*) FILTER (WHERE r.open_count > 0)::int AS opened,
               count(*) FILTER (WHERE r.click_count > 0)::int AS clicked,
               count(*) FILTER (WHERE r.file_view_count > 0)::int AS "pdfViewed",
               count(*) FILTER (WHERE r.replied_at IS NOT NULL)::int AS replied,
               count(*) FILTER (WHERE r.status = 'UNSUBSCRIBED')::int AS unsubscribed,
               count(*) FILTER (WHERE r.status = 'BOUNCED')::int AS bounced
        FROM email_campaign_recipients r
        JOIN leads l ON l.id = r.lead_id
        WHERE r.campaign_id = ${id} AND r.organization_id = ${org}
          AND EXISTS (SELECT 1 FROM email_campaign_messages m WHERE m.recipient_id = r.id AND m.status IN (${left}))
        GROUP BY l.country ORDER BY contacted DESC, l.country`,
      prisma.$queryRaw<{ step: number; sent: number; bounced: number; opened: number; clicked: number; pdfViewed: number; replied: number }[]>`
        SELECT step_number AS step,
               count(*)::int AS sent,
               count(*) FILTER (WHERE status = 'BOUNCED')::int AS bounced,
               count(*) FILTER (WHERE open_count > 0)::int AS opened,
               count(*) FILTER (WHERE click_count > 0)::int AS clicked,
               count(*) FILTER (WHERE file_view_count > 0)::int AS "pdfViewed",
               count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied
        FROM email_campaign_messages
        WHERE campaign_id = ${id} AND organization_id = ${org} AND status IN (${left})
        GROUP BY step_number`,
      prisma.emailCampaignMessage.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
      prisma.$queryRaw<{ date: string; n: number }[]>`
        SELECT ${day(Prisma.sql`sent_at`)} AS date, count(*)::int AS n FROM email_campaign_messages
        WHERE campaign_id = ${id} AND organization_id = ${org} AND sent_at IS NOT NULL AND status IN (${left}) GROUP BY 1`,
      contactDays(Prisma.sql`first_opened_at`),
      contactDays(Prisma.sql`first_clicked_at`),
      contactDays(Prisma.sql`first_file_viewed_at`),
      contactDays(Prisma.sql`replied_at`),
      prisma.$queryRaw<{ url: string; clicks: number; contacts: number }[]>`
        SELECT k.url, sum(k.click_count)::int AS clicks,
               count(DISTINCT m.recipient_id) FILTER (WHERE k.click_count > 0)::int AS contacts
        FROM email_campaign_links k JOIN email_campaign_messages m ON m.id = k.message_id
        WHERE k.campaign_id = ${id} AND k.organization_id = ${org}
        GROUP BY k.url ORDER BY clicks DESC, k.url LIMIT 20`,
      prisma.emailCampaignReply.groupBy({ by: ['isAutoReply', 'classification', 'status'], where: scope, _count: { _all: true } }),
      prisma.$queryRaw<{ open: number; click: number; pdf: number }[]>`
        SELECT count(DISTINCT m.recipient_id) FILTER (WHERE m.opens_tracked)::int AS open,
               count(DISTINCT m.recipient_id) FILTER (WHERE EXISTS (SELECT 1 FROM email_campaign_links k WHERE k.message_id = m.id))::int AS click,
               count(DISTINCT m.recipient_id) FILTER (WHERE m.file_linked)::int AS pdf
        FROM email_campaign_messages m
        WHERE m.campaign_id = ${id} AND m.organization_id = ${org} AND m.status IN (${left})`
    ]);

    const sum = (key: keyof EmailCampaignReportRow) => countries.reduce((n, c) => n + c[key], 0);
    const status = (s: string) => statuses.find((x) => x.status === s)?._count._all ?? 0;
    const replyCount = (match: (r: (typeof replies)[number]) => boolean) => replies.filter(match).reduce((n, r) => n + r._count._all, 0);

    const days = new Map<string, { date: string } & Record<DayKey, number>>();
    const fill = (rows: { date: string; n: number }[], key: DayKey) => {
      for (const r of rows) {
        const entry = days.get(r.date) ?? { date: r.date, sent: 0, opened: 0, clicked: 0, pdfViewed: 0, replied: 0 };
        entry[key] = r.n;
        days.set(r.date, entry);
      }
    };
    fill(sentDays, 'sent');
    fill(openDays, 'opened');
    fill(clickDays, 'clicked');
    fill(pdfDays, 'pdfViewed');
    fill(replyDays, 'replied');

    const topics = new Map<string, number>();
    for (const r of replies) {
      if (r.isAutoReply) continue;
      const topic = r.classification ?? 'UNCLASSIFIED';
      topics.set(topic, (topics.get(topic) ?? 0) + r._count._all);
    }

    return {
      campaignId: id,
      name: campaign.name,
      status: campaign.status as EmailCampaignStatus,
      timezone: campaign.timezone,
      trackClicks: campaign.trackClicks,
      trackOpens: campaign.trackOpens,
      fileName: campaign.file?.fileName ?? null,
      trackingReady: isTrackingReady(),
      startedAt: campaign.startedAt,
      completedAt: campaign.completedAt,
      totals: {
        contacts,
        openTracked: tracked.open,
        clickTracked: tracked.click,
        pdfSent: tracked.pdf,
        contacted: sum('contacted'),
        opened: sum('opened'),
        pdfViewed: sum('pdfViewed'),
        clicked: sum('clicked'),
        replied: sum('replied'),
        unsubscribed: sum('unsubscribed'),
        bounced: sum('bounced'),
        emailsSent: LEFT_MAILBOX.reduce((n, s) => n + status(s), 0),
        complained: status('COMPLAINED'),
        failed: status('FAILED'),
        autoReplies: replyCount((r) => r.isAutoReply),
        openReplies: replyCount((r) => r.status === 'OPEN')
      },
      steps: campaign.steps.map((s) => {
        const row = steps.find((x) => x.step === s.stepNumber);
        return {
          stepNumber: s.stepNumber,
          subject: s.subjectTemplate,
          sent: row?.sent ?? 0,
          bounced: row?.bounced ?? 0,
          opened: row?.opened ?? 0,
          clicked: row?.clicked ?? 0,
          pdfViewed: row?.pdfViewed ?? 0,
          replied: row?.replied ?? 0
        };
      }),
      days: Array.from(days.values()).sort((a, b) => a.date.localeCompare(b.date)),
      links,
      topics: Array.from(topics, ([topic, n]) => ({ topic, replies: n })).sort((a, b) => b.replies - a.replies),
      countries: countries.map(({ key, ...row }) => ({ country: key, ...row }))
    };
  }

  /** Emails sent in the last `days` days and in the same time before, over all campaigns. */
  async results(days: number, ctx: EmailCampaignContext, now: Date = new Date()): Promise<EmailResultsDto> {
    // sent_at is stored as UTC without a zone; a Date parameter would be read in the database's own zone.
    const utc = (d: Date) => Prisma.sql`CAST(${d.toISOString()}::text AS timestamp)`;
    const before = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const period = async (from: Date, to: Date): Promise<EmailResultsPeriod> => {
      const [row] = await prisma.$queryRaw<Omit<EmailResultsPeriod, 'from' | 'to'>[]>`
        SELECT count(*)::int AS sent,
               count(*) FILTER (WHERE m.opens_tracked)::int AS "openTracked",
               count(*) FILTER (WHERE m.open_count > 0)::int AS opened,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM email_campaign_links k WHERE k.message_id = m.id))::int AS "clickTracked",
               count(*) FILTER (WHERE m.click_count > 0)::int AS clicked,
               count(*) FILTER (WHERE m.file_linked)::int AS "pdfSent",
               count(*) FILTER (WHERE m.file_view_count > 0)::int AS "pdfViewed",
               count(*) FILTER (WHERE m.replied_at IS NOT NULL)::int AS replied
        FROM email_campaign_messages m
        WHERE m.organization_id = ${ctx.organizationId} AND m.status IN (${Prisma.join(LEFT_MAILBOX)})
          AND m.sent_at > ${utc(from)} AND m.sent_at <= ${utc(to)}`;
      return { from, to, ...row };
    };
    const [current, previous] = await Promise.all([period(before(days), now), period(before(2 * days), before(days))]);
    return { days, trackingReady: isTrackingReady(), current, previous };
  }

  /** Everything that happened with one contact in this campaign, oldest first. */
  async timeline(id: string, recipientId: string, ctx: EmailCampaignContext): Promise<EmailCampaignTimelineDto> {
    const recipient = await prisma.emailCampaignRecipient.findFirst({
      where: { id: recipientId, campaignId: id, organizationId: ctx.organizationId },
      include: {
        lead: { select: { name: true } },
        messages: { orderBy: { stepNumber: 'asc' }, include: { links: { where: { clickCount: { gt: 0 } }, orderBy: { position: 'asc' } } } },
        replies: { include: { answer: { select: { status: true, sentAt: true, subject: true } } } }
      }
    });
    if (!recipient) throw new NotFoundError('Contact not found in this campaign');

    const events: EmailCampaignTimelineDto['events'] = [];
    const add = (type: EmailCampaignTimelineDto['events'][number]['type'], at: Date | null, title: string, detail: string | null = null) => {
      if (at) events.push({ type, at, title, detail });
    };
    add('ADDED', recipient.createdAt, 'Added to the campaign');
    for (const m of recipient.messages) {
      const name = m.stepNumber === 1 ? 'First email' : `Follow-up ${m.stepNumber - 1}`;
      add('SENT', m.sentAt, `${name} sent`, m.subject);
      add('DELIVERED', m.deliveredAt, `${name} delivered`);
      add('OPENED', m.firstOpenedAt, `${name} opened (approximate)${m.openCount > 1 ? `, ${m.openCount} times` : ''}`);
      add('PDF_VIEWED', m.firstFileViewedAt, `Opened the PDF of: ${name.toLowerCase()}${m.fileViewCount > 1 ? ` (${m.fileViewCount} times)` : ''}`);
      for (const l of m.links) add('CLICKED', l.firstClickedAt, `Clicked a link in: ${name.toLowerCase()}${l.clickCount > 1 ? ` (${l.clickCount} times)` : ''}`, l.url);
      add('BOUNCED', m.bouncedAt, `${name} bounced`, m.safeError);
      add('COMPLAINED', m.complainedAt, `${name} was marked as spam`);
      if (m.status === 'FAILED') add('FAILED', m.updatedAt, `${name} failed`, m.safeError);
      if (m.status === 'SKIPPED') add('SKIPPED', m.updatedAt, `${name} was not sent`, m.safeError);
    }
    for (const r of recipient.replies) {
      add(r.isAutoReply ? 'AUTO_REPLY' : 'REPLIED', r.receivedAt, r.isAutoReply ? 'Automatic answer received' : 'Replied', (r.bodyText ?? '').slice(0, 300) || null);
      if (r.answer?.status === 'SENT') add('ANSWERED', r.answer.sentAt, 'We answered', r.answer.subject);
    }
    if (recipient.status === 'UNSUBSCRIBED') add('UNSUBSCRIBED', recipient.finishedAt, 'Unsubscribed');

    return {
      recipientId: recipient.id,
      leadId: recipient.leadId,
      businessName: recipient.lead.name,
      email: recipient.email,
      status: recipient.status,
      events: events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    };
  }

  /**
   * One line per contact, in chunks. Contacts on the suppression list keep
   * their result but not their address, so the file cannot be used to email them.
   */
  async *exportCsv(id: string, ctx: EmailCampaignContext): AsyncGenerator<string> {
    const org = ctx.organizationId;
    const campaign = await this.load(id, org);
    await prisma.auditLog.create({
      data: {
        organizationId: org,
        userId: ctx.userId,
        action: 'email_campaign.report_exported',
        entityType: 'EmailCampaign',
        entityId: campaign.id,
        after: { format: 'csv' }
      }
    });
    // The BOM makes Excel read the file as UTF-8.
    yield `\uFEFF${csvRow([
      'Business', 'City', 'Country', 'Email', 'Suppressed', 'Status', 'Reason not sent', 'Emails sent', 'First sent (UTC)', 'Last sent (UTC)',
      'Clicks', 'First click (UTC)', 'Replied (UTC)', 'Reply topic', 'Unsubscribed',
      'Opens (approximate)', 'First open (UTC)', 'PDF views', 'First PDF view (UTC)'
    ])}`;

    let cursor: string | undefined;
    for (;;) {
      const rows = await prisma.emailCampaignRecipient.findMany({
        where: { campaignId: id, organizationId: org },
        orderBy: { id: 'asc' },
        take: EXPORT_BATCH,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        include: {
          lead: { select: { name: true, city: true, country: true } },
          messages: { where: { status: { in: LEFT_MAILBOX } }, select: { sentAt: true }, orderBy: { stepNumber: 'asc' } },
          replies: { where: { isAutoReply: false }, select: { classification: true }, orderBy: { receivedAt: 'desc' }, take: 1 }
        }
      });
      if (rows.length === 0) return;
      const suppressed = await findSuppressedCampaignLeadIds(prisma, rows.map((r) => r.leadId), org, new Map(rows.map((r) => [r.leadId, r.email])));
      yield rows
        .map((r) =>
          csvRow([
            r.lead.name,
            r.lead.city,
            r.lead.country,
            suppressed.has(r.leadId) ? '' : r.email,
            suppressed.has(r.leadId) ? 'yes' : 'no',
            r.status,
            r.blockReason,
            r.messages.length,
            r.messages[0]?.sentAt,
            r.messages.at(-1)?.sentAt,
            r.clickCount,
            r.firstClickedAt,
            r.repliedAt,
            r.replies[0]?.classification,
            r.status === 'UNSUBSCRIBED' ? 'yes' : 'no',
            r.openCount,
            r.firstOpenedAt,
            r.fileViewCount,
            r.firstFileViewedAt
          ])
        )
        .join('');
      if (rows.length < EXPORT_BATCH) return;
      cursor = rows[rows.length - 1].id;
    }
  }
}

export const emailCampaignReportService = new EmailCampaignReportService();
