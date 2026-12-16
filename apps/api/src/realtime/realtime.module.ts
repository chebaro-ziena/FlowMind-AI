import { Module } from '@nestjs/common';
import { RealtimePublisherService } from './realtime-publisher.service';

/**
 * Publish-only realtime module: safe to import from both the HTTP API
 * process and the standalone worker process (src/worker.ts). The
 * subscribing WebSocket gateway lives in RealtimeGatewayModule instead,
 * which is imported only by AppModule (the gateway must run in the same
 * process as the socket.io server).
 */
@Module({
  providers: [RealtimePublisherService],
  exports: [RealtimePublisherService],
})
export class RealtimeModule {}
