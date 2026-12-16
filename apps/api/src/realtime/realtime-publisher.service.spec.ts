import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../metrics/metrics.service';
import { RealtimePublisherService } from './realtime-publisher.service';

const mockPublish = jest.fn();
const mockDisconnect = jest.fn();
const mockOn = jest.fn();

jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    publish: mockPublish,
    disconnect: mockDisconnect,
    on: mockOn,
  }));
});

describe('RealtimePublisherService', () => {
  const configService = { get: () => 'redis://localhost:6379' } as unknown as ConfigService;
  const newService = () => new RealtimePublisherService(configService, new MetricsService());

  beforeEach(() => {
    mockPublish.mockReset();
    mockDisconnect.mockReset();
  });

  it('publishes a JSON-serialized event to the given channel', async () => {
    const service = newService();
    mockPublish.mockResolvedValue(1);

    await service.publish('flowmind:notifications', {
      type: 'APPROVAL_REQUIRED',
      organizationId: 'org-a',
      userId: 'user-1',
      data: { approvalId: 'a1' },
      timestamp: '2026-09-07T00:00:00.000Z',
    });

    expect(mockPublish).toHaveBeenCalledWith(
      'flowmind:notifications',
      JSON.stringify({
        type: 'APPROVAL_REQUIRED',
        organizationId: 'org-a',
        userId: 'user-1',
        data: { approvalId: 'a1' },
        timestamp: '2026-09-07T00:00:00.000Z',
      }),
    );
  });

  it('swallows a Redis publish failure rather than throwing (best-effort delivery)', async () => {
    const service = newService();
    mockPublish.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(
      service.publish('flowmind:notifications', {
        type: 'APPROVAL_REQUIRED',
        organizationId: 'org-a',
        data: {},
        timestamp: '2026-09-07T00:00:00.000Z',
      }),
    ).resolves.toBeUndefined();
  });

  it('disconnects its dedicated connection on module destroy', async () => {
    const service = newService();
    await service.onModuleDestroy();
    expect(mockDisconnect).toHaveBeenCalled();
  });
});
