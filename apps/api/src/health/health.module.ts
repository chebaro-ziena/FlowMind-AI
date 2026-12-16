import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRedisConnection } from '../processing/redis-connection';
import { HealthController } from './health.controller';
import { REDIS_HEALTH_CONNECTION } from './redis-health.token';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: REDIS_HEALTH_CONNECTION,
      useFactory: (configService: ConfigService) => createRedisConnection(configService),
      inject: [ConfigService],
    },
  ],
})
export class HealthModule {}
