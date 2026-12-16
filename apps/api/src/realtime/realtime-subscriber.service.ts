import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import IORedis from 'ioredis';
import { MetricsService } from '../metrics/metrics.service';
import { createRedisConnection } from '../processing/redis-connection';
import { REALTIME_CHANNELS, RealtimeEvent } from './realtime-event.types';
import { RealtimeGateway } from './realtime.gateway';

/**
 * Subscribe-only side of the Redis Pub/Sub transport, run only in the API
 * process alongside RealtimeGateway. Uses its own dedicated ioredis
 * connection (ioredis puts a connection in subscriber mode once SUBSCRIBE is
 * called, so it must never be shared with RealtimePublisherService's
 * publish-only connection or any other command-issuing connection).
 */
@Injectable()
export class RealtimeSubscriberService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeSubscriberService.name);
  private readonly connection: IORedis;

  constructor(
    configService: ConfigService,
    private readonly gateway: RealtimeGateway,
    private readonly metrics: MetricsService,
  ) {
    this.connection = createRedisConnection(configService);
    this.connection.on('error', () => this.metrics.redisConnectionFailuresTotal.inc());
  }

  async onModuleInit(): Promise<void> {
    const channels = Object.values(REALTIME_CHANNELS);
    await this.connection.subscribe(...channels);
    this.connection.on('message', (_channel, message) => {
      try {
        const event = JSON.parse(message) as RealtimeEvent;
        this.gateway.forward(event);
      } catch (error) {
        this.logger.warn(`Discarding malformed realtime event: ${(error as Error).message}`);
      }
    });
    this.logger.log(`Subscribed to realtime channels: ${channels.join(', ')}`);
  }

  async onModuleDestroy(): Promise<void> {
    this.connection.disconnect();
  }
}
