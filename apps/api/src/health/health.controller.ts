import { Controller, Get, HttpCode, HttpStatus, Inject, Logger, ServiceUnavailableException } from '@nestjs/common';
import IORedis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_HEALTH_CONNECTION } from './redis-health.token';

/**
 * /health is a pure liveness check — process is up, nothing else — so it
 * must never depend on Postgres/Redis (a dependency blip must not make the
 * orchestrator kill a healthy process). /ready checks both dependencies with
 * cheap calls on the app's existing connections and returns 503 if either is
 * unreachable, so a load balancer/orchestrator can hold traffic until the
 * app can actually serve requests.
 */
@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    // Dedicated connection (provided by HealthModule), not shared with
    // BullMQ/pub-sub connections — a readiness ping must never be blocked
    // behind an in-flight subscribe or queue command on someone else's connection.
    @Inject(REDIS_HEALTH_CONNECTION) private readonly redisPing: IORedis,
  ) {}

  @Get('health')
  check(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready(): Promise<{ status: string; checks: Record<string, string> }> {
    const [dbOk, redisOk] = await Promise.all([this.checkDatabase(), this.checkRedis()]);
    const checks = { database: dbOk ? 'ok' : 'unavailable', redis: redisOk ? 'ok' : 'unavailable' };
    if (!dbOk || !redisOk) {
      throw new ServiceUnavailableException({ status: 'not_ready', checks });
    }
    return { status: 'ready', checks };
  }

  private async checkDatabase(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.warn(`Readiness check: database unavailable: ${(error as Error).message}`);
      return false;
    }
  }

  private async checkRedis(): Promise<boolean> {
    try {
      await this.redisPing.ping();
      return true;
    } catch (error) {
      this.logger.warn(`Readiness check: redis unavailable: ${(error as Error).message}`);
      return false;
    }
  }
}
