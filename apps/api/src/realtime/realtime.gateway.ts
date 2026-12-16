import { Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { AccessTokenPayload } from '../auth/auth.types';
import { MetricsService } from '../metrics/metrics.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeEvent } from './realtime-event.types';

/**
 * Authenticated real-time gateway. Mirrors the HTTP JwtAuthGuard's
 * verification (same JwtService/JWT_SECRET, same AuthService user lookup)
 * rather than reimplementing JWT handling. Auth runs as a socket.io
 * middleware (registered in afterInit, before the connection is accepted)
 * rather than in handleConnection — a NestJS gateway's handleConnection only
 * fires *after* the client already sees a 'connect' event, so rejecting
 * there would still let an unauthenticated client briefly "connect" before
 * being kicked. Room membership (`user:{userId}`, `org:{organizationId}`) is
 * computed server-side from the DB right after auth — a client can never
 * request a room directly, and there is no client -> Redis publish path
 * (this gateway only ever consumes events forwarded by
 * RealtimeSubscriberService).
 */
@WebSocketGateway({
  cors: { origin: process.env.WEB_APP_URL ?? 'http://localhost:3000', credentials: true },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly metrics: MetricsService,
  ) {}

  afterInit(server: Server): void {
    server.use((socket, next) => {
      this.authenticate(socket as Socket)
        .then(() => next())
        .catch((error: Error) => {
          this.metrics.websocketAuthFailuresTotal.inc();
          this.logger.warn(`Rejected WebSocket connection: ${error.message}`);
          next(error);
        });
    });
  }

  async handleConnection(@ConnectedSocket() client: Socket): Promise<void> {
    // By the time this fires, afterInit's middleware has already verified
    // the token and set client.data.userId — join server-computed rooms only.
    const userId = client.data.userId as string;
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { organizationId: true },
    });
    await client.join(`user:${userId}`);
    for (const membership of memberships) {
      await client.join(`org:${membership.organizationId}`);
    }
    this.metrics.websocketConnectionsOpenedTotal.inc();
    this.metrics.websocketConnectionsActive.inc();
  }

  handleDisconnect(@ConnectedSocket() client: Socket): void {
    // socket.io automatically leaves all rooms on disconnect; nothing else to clean up.
    void client;
    this.metrics.websocketConnectionsClosedTotal.inc();
    this.metrics.websocketConnectionsActive.dec();
  }

  /** Verifies the handshake JWT (same JwtService/secret as JwtAuthGuard) and stashes the resolved userId on the socket; throws to reject the connection before it is ever accepted. */
  private async authenticate(client: Socket): Promise<void> {
    const token = this.extractToken(client);
    if (!token) {
      throw new UnauthorizedException('MISSING_TOKEN');
    }

    const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, {
      secret: this.configService.getOrThrow<string>('JWT_SECRET'),
    });
    if (payload.type !== 'access') {
      throw new UnauthorizedException('INVALID_TOKEN_TYPE');
    }

    const user = await this.authService.getSafeUserById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('USER_NOT_FOUND');
    }

    client.data.userId = user.id;
  }

  /** Forwards an event to the user's room if userId is set, otherwise to the whole org's room. Called only by RealtimeSubscriberService. */
  forward(event: RealtimeEvent): void {
    const room = event.userId ? `user:${event.userId}` : `org:${event.organizationId}`;
    this.server.to(room).emit('event', event);
  }

  private extractToken(client: Socket): string | undefined {
    const authToken = client.handshake.auth?.token as string | undefined;
    if (authToken) return authToken;
    const header = client.handshake.headers.authorization;
    if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length);
    return undefined;
  }
}
