/**
 * M10 step F: what happened to a campaign. Read-only; scoped by organization.
 */
import prisma, { Prisma } from '@leadmate/db';
import type { EmailCampaignReportDto, EmailCampaignReportRow, EmailCampaignStatus, EmailCampaignTimelineDto } from '@leadmate/shared';
import { csvRow, findSuppressedCampaignLeadIds } from '@leadmate/core';
import { NotFoundError } from '../lib/errors.js';
import type { EmailCampaignContext } from './email-campaign.service.js';

/** Statuses of an email that left the mailbox, whatever happened next. */
const LEFT_MAILBOX = ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'];
const EXPORT_BATCH = 500;

type CountRow = { key: string; contacted: number; clicked: number; replied: number; unsubscribed: number; bounced: number };

export class EmailCampaignReportService {
  private async load(id: string, organizationId: string) {
    const campaign = await prisma.emailCampaign.findFirst({
      where: { id, organizationId },
      include: { steps: { orderBy: { stepNumber: 'asc' } } }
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

    const [contacts, countries, steps, statuses, sentDays, clickDays, replyDays, links, replies] = await Promise.all([
      prisma.emailCampaignRecipient.count({ where: scope }),
      prisma.$queryRaw<CountRow[]>`
        SELECT l.country AS key,
               count(*)::int AS contacted,
               count(*) FILTER (WHERE r.click_count > 0)::int AS clicked,
               count(*) FILTER (WHERE r.replied_at IS NOT NULL)::int AS replied,
               count(*) FILTER (WHERE r.status = 'UNSUBSCRIBED')::int AS unsubscribed,
               count(*) FILTER (WHERE r.status = 'BOUNCED')::int AS bounced
        FROM email_campaign_recipients r
        JOIN leads l ON l.id = r.lead_id
        WHERE r.campaign_id = ${id} AND r.organization_id = ${org}
          AND EXISTS (SELECT 1 FROM email_campaign_messages m WHERE m.recipient_id = r.id AND m.status IN (${left}))
        GROUP BY l.country ORDER BY contacted DESC, l.country`,
      prisma.$queryRaw<{ step: number; sent: number; bounced: number; clicked: number; replied: number }[]>`
        SELECT step_number AS step,
               count(*)::int AS sent,
               count(*) FILTER (WHERE status = 'BOUNCED')::int AS bounced,
               count(*) FILTER (WHERE click_count > 0)::int AS clicked,
               count(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replied
        FROM email_campaign_messages
        WHERE campaign_id = ${id} AND organization_id = ${org} AND status IN (${left})
        GROUP BY step_number`,
      prisma.emailCampaignMessage.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
      prisma.$queryRaw<{ date: string; n: number }[]>`
        SELECT ${day(Prisma.sql`sent_at`)} AS date, count(*)::int AS n FROM email_campaign_messages
        WHERE campaign_id = ${id} AND organization_id = ${org} AND sent_at IS NOT NULL AND status IN (${left}) GROUP BY 1`,
      prisma.$queryRaw<{ date: string; n: number }[]>`
        SELECT ${day(Prisma.sql`first_clicked_at`)} AS date, count(*)::int AS n FROM email_campaign_recipients
        WHERE campaign_id = ${id} AND organization_id = ${org} AND first_clicked_at IS NOT NULL GROUP BY 1`,
      prisma.$queryRaw<{ date: string; n: number }[]>`
        SELECT ${day(Prisma.sql`replied_at`)} AS date, count(*)::int AS n FROM email_campaign_recipients
        WHERE campaign_id = ${id} AND organization_id = ${org} AND replied_at IS NOT NULL GROUP BY 1`,
      prisma.$queryRaw<{ url: string; clicks: number; contacts: number }[]>`
        SELECT k.url, sum(k.click_count)::int AS clicks,
               count(DISTINCT m.recipient_id) FILTER (WHERE k.click_count > 0)::int AS contacts
        FROM email_campaign_links k JOIN email_campaign_messages m ON m.id = k.message_id
        WHERE k.campaign_id = ${id} AND k.organization_id = ${org}
        GROUP BY k.url ORDER BY clicks DESC, k.url LIMIT 20`,
      prisma.emailCampaignReply.groupBy({ by: ['isAutoReply', 'classification', 'status'], where: scope, _count: { _all: true } })
    ]);

    const sum = (key: keyof EmailCampaignReportRow) => countries.reduce((n, c) => n + c[key], 0);
    const status = (s: string) => statuses.find((x) => x.status === s)?._count._all ?? 0;
    const replyCount = (match: (r: (typeof replies)[number]) => boolean) => replies.filter(match).reduce((n, r) => n + r._count._all, 0);

    const days = new Map<string, { date: string; sent: number; clicked: number; replied: number }>();
    const fill = (rows: { date: string; n: number }[], key: 'sent' | 'clicked' | 'replied') => {
      for (const r of rows) {
        const entry = days.get(r.date) ?? { date: r.date, sent: 0, clicked: 0, replied: 0 };
        entry[key] = r.n;
        days.set(r.date, entry);
      }
    };
    fill(sentDays, 'sent');
    fill(clickDays, 'clicked');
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
      startedAt: campaign.startedAt,
      completedAt: campaign.completedAt,
      totals: {
        contacts,
        contacted: sum('contacted'),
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
          clicked: row?.clicked ?? 0,
          replied: row?.replied ?? 0
        };
      }),
      days: Array.from(days.values()).sort((a, b) => a.date.localeCompare(b.date)),
      links,
      topics: Array.from(topics, ([topic, n]) => ({ topic, replies: n })).sort((a, b) => b.replies - a.replies),
      countries: countries.map(({ key, ...row }) => ({ country: key, ...row }))
    };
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
      'Clicks', 'First click (UTC)', 'Replied (UTC)', 'Reply topic', 'Unsubscribed'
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
            r.status === 'UNSUBSCRIBED' ? 'yes' : 'no'
          ])
        )
        .join('');
      if (rows.length < EXPORT_BATCH) return;
      cursor = rows[rows.length - 1].id;
    }
  }
}

export const emailCampaignReportService = new EmailCampaignReportService();
