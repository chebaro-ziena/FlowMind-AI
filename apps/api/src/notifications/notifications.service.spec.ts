import { NotFoundException } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  let prisma: {
    notification: {
      create: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
      updateMany: jest.Mock;
      findFirstOrThrow: jest.Mock;
    };
  };
  let realtimePublisher: { publish: jest.Mock };
  let service: NotificationsService;

  beforeEach(() => {
    prisma = {
      notification: {
        create: jest.fn().mockResolvedValue({
          id: 'n1',
          organizationId: 'org-a',
          userId: 'user-1',
          type: 'APPROVAL_REQUIRED',
          title: 't',
          message: 'm',
          data: null,
          readAt: null,
          createdAt: new Date(),
        }),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'n1' }),
      },
    };
    realtimePublisher = { publish: jest.fn().mockResolvedValue(undefined) };
    service = new NotificationsService(prisma as never, realtimePublisher as never, new MetricsService());
  });

  it('creates a notification scoped to org+user and publishes a realtime event', async () => {
    await service.create({
      organizationId: 'org-a',
      userId: 'user-1',
      type: 'APPROVAL_REQUIRED',
      title: 't',
      message: 'm',
    });
    expect(prisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ organizationId: 'org-a', userId: 'user-1' }) }),
    );
    expect(realtimePublisher.publish).toHaveBeenCalledWith(
      'flowmind:notifications',
      expect.objectContaining({ organizationId: 'org-a', userId: 'user-1' }),
    );
  });

  it('scopes list() by organizationId + userId', async () => {
    await service.list('org-a', 'user-1', { limit: 20, offset: 0, unreadOnly: false });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ organizationId: 'org-a', userId: 'user-1' }) }),
    );
  });

  it('markRead 404s when the notification does not belong to the caller (cross-user isolation)', async () => {
    prisma.notification.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.markRead('org-a', 'user-1', 'n-someone-elses')).rejects.toThrow(NotFoundException);
  });

  it('markAllRead only touches the caller\'s own unread notifications', async () => {
    await service.markAllRead('org-a', 'user-1');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-a', userId: 'user-1', readAt: null },
      data: { readAt: expect.any(Date) },
    });
  });

  it('unreadCount is scoped by org+user+readAt:null', async () => {
    await service.unreadCount('org-a', 'user-1');
    expect(prisma.notification.count).toHaveBeenCalledWith({
      where: { organizationId: 'org-a', userId: 'user-1', readAt: null },
    });
  });
});
