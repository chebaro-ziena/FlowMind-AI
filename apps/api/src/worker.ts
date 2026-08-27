import { NestFactory } from '@nestjs/core';
import { DocumentProcessingWorkerService } from './processing/document-processing-worker.service';
import { WorkerModule } from './worker.module';

/** Entry point for the standalone document-processing worker process (no HTTP server). */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.get(DocumentProcessingWorkerService).start();
  app.enableShutdownHooks();
}
bootstrap();
