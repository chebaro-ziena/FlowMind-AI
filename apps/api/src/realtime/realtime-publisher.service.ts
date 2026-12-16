import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import IORedis from 'ioredis';
import { MetricsService } from '../metrics/metrics.service';
import { createRedisConnection } from '../processing/redis-connection';
import { RealtimeChannel, RealtimeEvent } from './realtime-event.types';

/**
 * Publish-only side of the Redis Pub/Sub transport. Usable from any process
 * (HTTP API request handlers and the standalone worker process) since it
 * only ever calls PUBLISH — never SUBSCRIBE — so it never conflicts with a
 * connection already in subscriber mode. Uses its own dedicated ioredis
 * connection built from the existing createRedisConnection() factory,
 * mirroring how BullMQ's Queue/Worker each get their own connection.
 */
@Injectable()
export class RealtimePublisherService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimePublisherService.name);
  private readonly connection: IORedis;

  constructor(
    configService: ConfigService,
    private readonly metrics: MetricsService,
  ) {
    this.connection = createRedisConnection(configService);
    this.connection.on('error', () => this.metrics.redisConnectionFailuresTotal.inc());
  }

  async publish(channel: RealtimeChannel, event: RealtimeEvent): Promise<void> {
    try {
      await this.connection.publish(channel, JSON.stringify(event));
    } catch (error) {
      // Real-time delivery is best-effort: a Redis hiccup must never fail
      // the approval/workflow transition that triggered the event. The
      // Notification row (if any) is already durably persisted separately.
      this.metrics.redisPubsubPublishFailuresTotal.inc();
      this.logger.warn(`Failed to publish realtime event on ${channel}: ${(error as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.connection.disconnect();
  }
}
