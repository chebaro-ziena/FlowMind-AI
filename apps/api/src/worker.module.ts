import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProcessingModule } from './processing/processing.module';
import { WorkflowsProcessingModule } from './workflows/workflows-processing.module';

// MetricsModule/HealthModule are included here (not just in AppModule)
// because the workflow/approval-creation lifecycle metrics are recorded
// inside WorkflowExecutorService, which only ever runs in this standalone
// worker process — those counters would never appear anywhere if the worker
// didn't expose its own /metrics + /health.
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    MetricsModule,
    HealthModule,
    ProcessingModule,
    WorkflowsProcessingModule,
  ],
})
export class WorkerModule {}
