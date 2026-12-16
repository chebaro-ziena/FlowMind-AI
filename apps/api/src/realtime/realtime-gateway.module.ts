import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimeSubscriberService } from './realtime-subscriber.service';

/**
 * The subscribing/serving half of the real-time stack — imported only by
 * AppModule (the HTTP API process), never by the worker process, since the
 * socket.io server must live in the same process as its HTTP server.
 */
@Module({
  imports: [AuthModule],
  providers: [RealtimeGateway, RealtimeSubscriberService],
})
export class RealtimeGatewayModule {}
