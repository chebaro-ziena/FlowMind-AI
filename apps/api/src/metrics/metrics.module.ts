import { Global, Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

/**
 * Global so every feature module (workflows, approvals, notifications,
 * realtime) can inject MetricsService to record its own lifecycle metrics
 * without each importing MetricsModule explicitly.
 */
@Global()
@Module({
  controllers: [MetricsController],
  providers: [MetricsService],
  exports: [MetricsService],
})
export class MetricsModule {}
