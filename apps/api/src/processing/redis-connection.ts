import { ConfigService } from '@nestjs/config';
import IORedis from 'ioredis';

/** BullMQ requires maxRetriesPerRequest disabled on its Redis connections. */
export function createRedisConnection(configService: ConfigService): IORedis {
  const redisUrl = configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
  return new IORedis(redisUrl, { maxRetriesPerRequest: null });
}
