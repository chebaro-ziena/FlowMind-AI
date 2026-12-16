import { NestFactory } from '@nestjs/core';
import { AppLogger } from './common/logging/app-logger.service';
import { DocumentProcessingWorkerService } from './processing/document-processing-worker.service';
import { WorkerModule } from './worker.module';
import { WorkflowExecutionWorkerService } from './workflows/workflow-execution-worker.service';

/**
 * Entry point for the standalone worker process (document processing +
 * workflow execution). Runs a minimal HTTP surface — only /health, /ready,
 * /metrics — so Prometheus can scrape the workflow/approval lifecycle
 * metrics that are only ever recorded here, not in the main API process.
 */
async function bootstrap() {
  const app = await NestFactory.create(WorkerModule, { logger: new AppLogger() });
  app.get(DocumentProcessingWorkerService).start();
  app.get(WorkflowExecutionWorkerService).start();
  app.enableShutdownHooks();
  const port = process.env.WORKER_METRICS_PORT ?? 9464;
  await app.listen(port);
}
bootstrap();
