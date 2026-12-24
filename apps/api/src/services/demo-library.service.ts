/**
 * Demo Library Service
 *
 * Tenant-isolated catalogue of ready-made demo links (StoreMate CRM and the
 * company's own products). Demos are shown and copied into drafts that still
 * need human approval: no code path here sends anything.
 */

import prisma, { Prisma, Role } from '@leadmate/db';
import {
  DemoLibraryStatus,
  type CreateDemoLibraryItemInput,
  type UpdateDemoLibraryItemInput,
  type ListDemoLibraryQuery,
  type DemoLibraryItemDto,
  type DemoLibraryMatchResponse
} from '@leadmate/shared';
import { rankDemosForLead, preferredLanguageForCountry } from '@leadmate/core';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { suppressionService } from './suppression.service.js';

export interface DemoLibraryContext {
  organizationId: string;
  userId: string;
  role: Role | string;
}

const MAX_LIST = 500;

type ItemWithProduct = Prisma.DemoLibraryItemGetPayload<{ include: { product: { select: { name: true } } } }>;

function toDto(item: ItemWithProduct): DemoLibraryItemDto {
  return {
    id: item.id,
    organizationId: item.organizationId,
    productId: item.productId,
    productName: item.product?.name ?? null,
    title: item.title,
    description: item.description,
    demoUrl: item.demoUrl,
    mediaUrl: item.mediaUrl,
    industries: item.industries ?? [],
    language: item.language,
    status: item.status as DemoLibraryStatus,
    sortOrder: item.sortOrder,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

const includeProduct = { product: { select: { name: true } } } as const;

export class DemoLibraryService {
  private async assertProductInOrg(productId: string | null | undefined, organizationId: string): Promise<void> {
    if (!productId) return;
    const product = await prisma.product.findFirst({ where: { id: productId, organizationId }, select: { id: true } });
    if (!product) throw new ValidationError('Product not found in this organization');
  }

  async list(query: ListDemoLibraryQuery, ctx: DemoLibraryContext): Promise<DemoLibraryItemDto[]> {
    const where: Prisma.DemoLibraryItemWhereInput = {
      organizationId: ctx.organizationId,
      ...(query.status !== 'ALL' ? { status: query.status } : {}),
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.language ? { language: query.language } : {}),
      ...(query.industry ? { industries: { has: query.industry } } : {}),
      ...(query.q
        ? {
            OR: [
              { title: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } }
            ]
          }
        : {})
    };
    const items = await prisma.demoLibraryItem.findMany({
      where,
      include: includeProduct,
      orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }, { id: 'asc' }],
      take: MAX_LIST
    });
    return items.map(toDto);
  }

  async create(input: CreateDemoLibraryItemInput, ctx: DemoLibraryContext): Promise<DemoLibraryItemDto> {
    await this.assertProductInOrg(input.productId, ctx.organizationId);
    return prisma.$transaction(async (tx) => {
      const item = await tx.demoLibraryItem.create({
        data: {
          organizationId: ctx.organizationId,
          createdByUserId: ctx.userId,
          productId: input.productId,
          title: input.title,
          description: input.description,
          demoUrl: input.demoUrl,
          mediaUrl: input.mediaUrl,
          industries: input.industries,
          language: input.language,
          sortOrder: input.sortOrder,
          status: DemoLibraryStatus.ACTIVE
        },
        include: includeProduct
      });
      await tx.auditLog.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          action: 'demo_library.created',
          entityType: 'DemoLibraryItem',
          entityId: item.id,
          after: { title: item.title, demoUrl: item.demoUrl, productId: item.productId, language: item.language }
        }
      });
      return toDto(item);
    });
  }

  async update(id: string, input: UpdateDemoLibraryItemInput, ctx: DemoLibraryContext): Promise<DemoLibraryItemDto> {
    const existing = await prisma.demoLibraryItem.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!existing) throw new NotFoundError('Demo not found');
    if (input.productId !== undefined) await this.assertProductInOrg(input.productId, ctx.organizationId);

    const data: Prisma.DemoLibraryItemUncheckedUpdateInput = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.description !== undefined) data.description = input.description;
    if (input.demoUrl !== undefined) data.demoUrl = input.demoUrl;
    if (input.mediaUrl !== undefined) data.mediaUrl = input.mediaUrl;
    if (input.productId !== undefined) data.productId = input.productId;
    if (input.industries !== undefined) data.industries = input.industries;
    if (input.language !== undefined) data.language = input.language;
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    if (input.status !== undefined) data.status = input.status;

    const action =
      input.status === DemoLibraryStatus.ARCHIVED && existing.status !== DemoLibraryStatus.ARCHIVED
        ? 'demo_library.archived'
        : input.status === DemoLibraryStatus.ACTIVE && existing.status !== DemoLibraryStatus.ACTIVE
          ? 'demo_library.restored'
          : 'demo_library.updated';

    return prisma.$transaction(async (tx) => {
      // Scoped by organization as well as id, so a concurrent move cannot cross tenants.
      const result = await tx.demoLibraryItem.updateMany({ where: { id, organizationId: ctx.organizationId }, data });
      if (result.count === 0) throw new NotFoundError('Demo not found');
      const item = await tx.demoLibraryItem.findUniqueOrThrow({ where: { id }, include: includeProduct });
      await tx.auditLog.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          action,
          entityType: 'DemoLibraryItem',
          entityId: id,
          before: { title: existing.title, demoUrl: existing.demoUrl, status: existing.status },
          after: { title: item.title, demoUrl: item.demoUrl, status: item.status }
        }
      });
      return toDto(item);
    });
  }

  /**
   * Active demos that fit one lead. A sales executive only sees leads assigned to them,
   * and a suppressed lead gets 409 SUPPRESSED_CONTACT (no demo goes to a contact that opted out).
   */
  async matchForLead(leadId: string, ctx: DemoLibraryContext): Promise<DemoLibraryMatchResponse> {
    const lead = await prisma.lead.findFirst({
      where: {
        id: leadId,
        organizationId: ctx.organizationId,
        ...(ctx.role === Role.SALES_EXECUTIVE ? { assignedUserId: ctx.userId } : {})
      },
      select: { id: true, category: true, country: true }
    });
    if (!lead) throw new NotFoundError('Lead not found');

    await suppressionService.assertLeadNotSuppressed(lead.id, ctx.organizationId, 'demo sharing');

    const items = await prisma.demoLibraryItem.findMany({
      where: { organizationId: ctx.organizationId, status: DemoLibraryStatus.ACTIVE },
      include: includeProduct,
      orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }],
      take: MAX_LIST
    });

    const ranked = rankDemosForLead(items, { category: lead.category, country: lead.country });
    return {
      leadId: lead.id,
      preferredLanguage: preferredLanguageForCountry(lead.country),
      matches: ranked.map((r) => ({ ...toDto(r.demo), matchReasons: r.matchReasons }))
    };
  }
}

export const demoLibraryService = new DemoLibraryService();
