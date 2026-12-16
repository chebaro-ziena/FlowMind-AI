import { Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma } from '@prisma/client';
import { MetricsService } from '../metrics/metrics.service';
import { PrismaService } from '../prisma/prisma.service';
import { REALTIME_CHANNELS } from '../realtime/realtime-event.types';
import { RealtimePublisherService } from '../realtime/realtime-publisher.service';
import { ListNotificationsDto } from './dto/list-notifications.dto';

const NOTIFICATION_SELECT = {
  id: true,
  organizationId: true,
  userId: true,
  type: true,
  title: true,
  message: true,
  data: true,
  readAt: true,
  createdAt: true,
} as const;

export interface CreateNotificationInput {
  organizationId: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  /** Small structured payload only (ids/status/timestamp) — never full definitions/prompts/secrets. */
  data?: Record<string, unknown>;
}

/**
 * Tenant + user scoped notification read/write. Every query filters by
 * (organizationId + userId) together — a notification can only ever be read
 * or mutated by the user it belongs to within its own org, mirroring
 * ApprovalsService's ownership-scoped lookups. Creation is the only write
 * path and is called from the approval/workflow lifecycle hooks, never from
 * a controller directly.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimePublisher: RealtimePublisherService,
    private readonly metrics: MetricsService,
  ) {}

  async create(input: CreateNotificationInput) {
    const notification = await this.prisma.notification.create({
      data: {
        organizationId: input.organizationId,
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        data: (input.data ?? undefined) as Prisma.InputJsonValue | undefined,
      },
      select: NOTIFICATION_SELECT,
    });
    this.metrics.notificationsCreatedTotal.inc({ type: notification.type });

    await this.realtimePublisher.publish(REALTIME_CHANNELS.notifications, {
      type: notification.type,
      organizationId: notification.organizationId,
      userId: notification.userId,
      data: {
        notificationId: notification.id,
        title: notification.title,
        message: notification.message,
        data: notification.data,
      },
      timestamp: notification.createdAt.toISOString(),
    });

    return notification;
  }

  async list(organizationId: string, userId: string, filters: ListNotificationsDto) {
    const where = {
      organizationId,
      userId,
      readAt: filters.unreadOnly ? null : undefined,
    };
    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        select: NOTIFICATION_SELECT,
        take: filters.limit ?? 20,
        skip: filters.offset ?? 0,
      }),
      this.prisma.notification.count({ where }),
    ]);
    return { items, total, limit: filters.limit ?? 20, offset: filters.offset ?? 0 };
  }

  async unreadCount(organizationId: string, userId: string): Promise<{ count: number }> {
    const count = await this.prisma.notification.count({
      where: { organizationId, userId, readAt: null },
    });
    return { count };
  }

  async markRead(organizationId: string, userId: string, notificationId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { id: notificationId, organizationId, userId },
      data: { readAt: new Date() },
    });
    if (result.count === 0) {
      // Covers both "doesn't exist" and "belongs to someone else" — never
      // distinguish the two in the response (avoids leaking existence of
      // another user's notification).
      throw new NotFoundException('NOTIFICATION_NOT_FOUND');
    }
    return this.prisma.notification.findFirstOrThrow({
      where: { id: notificationId, organizationId, userId },
      select: NOTIFICATION_SELECT,
    });
  }

  async markAllRead(organizationId: string, userId: string): Promise<{ updated: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { organizationId, userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
}
