import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { MetricsService } from '../metrics/metrics.service';
import { RealtimeGateway } from './realtime.gateway';

describe('RealtimeGateway', () => {
  let jwtService: { verifyAsync: jest.Mock };
  let authService: { getSafeUserById: jest.Mock };
  let prisma: { membership: { findMany: jest.Mock } };
  let configService: ConfigService;
  let gateway: RealtimeGateway;

  const makeSocket = (auth: Record<string, unknown> = {}) => ({
    handshake: { auth, headers: {} },
    data: {} as Record<string, unknown>,
    join: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn(),
  });

  /** Drives the socket.io middleware registered by afterInit, exactly as the real server does before a connection is accepted. */
  const runMiddleware = (socket: ReturnType<typeof makeSocket>): Promise<Error | undefined> => {
    let captured: ((socket: unknown, next: (err?: Error) => void) => void) | undefined;
    gateway.afterInit({ use: (fn: typeof captured) => (captured = fn) } as never);
    return new Promise((resolve) => captured!(socket, (err?: Error) => resolve(err)));
  };

  beforeEach(() => {
    jwtService = { verifyAsync: jest.fn() };
    authService = { getSafeUserById: jest.fn() };
    prisma = { membership: { findMany: jest.fn().mockResolvedValue([]) } };
    configService = { getOrThrow: () => 'secret' } as unknown as ConfigService;
    gateway = new RealtimeGateway(
      jwtService as unknown as JwtService,
      configService,
      authService as never,
      prisma as never,
      new MetricsService(),
    );
  });

  it('middleware rejects a connection with no token, before it is ever accepted', async () => {
    const socket = makeSocket();
    const err = await runMiddleware(socket);
    expect(err).toBeInstanceOf(Error);
    expect(socket.data.userId).toBeUndefined();
  });

  it('middleware rejects a connection with an invalid token', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('invalid'));
    const socket = makeSocket({ token: 'bad' });
    const err = await runMiddleware(socket);
    expect(err).toBeInstanceOf(Error);
  });

  it('middleware rejects a token for a user that no longer exists', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'access' });
    authService.getSafeUserById.mockResolvedValue(null);
    const socket = makeSocket({ token: 'good' });
    const err = await runMiddleware(socket);
    expect(err).toBeInstanceOf(Error);
  });

  it('middleware accepts a valid token and stashes the resolved userId', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'access' });
    authService.getSafeUserById.mockResolvedValue({ id: 'user-1', email: 'a@b.com' });
    const socket = makeSocket({ token: 'good' });
    const err = await runMiddleware(socket);
    expect(err).toBeUndefined();
    expect(socket.data.userId).toBe('user-1');
  });

  it('handleConnection joins only server-computed user/org rooms (never a client-supplied one)', async () => {
    prisma.membership.findMany.mockResolvedValue([{ organizationId: 'org-a' }, { organizationId: 'org-b' }]);
    const socket = makeSocket();
    socket.data.userId = 'user-1';

    await gateway.handleConnection(socket as never);

    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { organizationId: true },
    });
    expect(socket.join).toHaveBeenCalledWith('user:user-1');
    expect(socket.join).toHaveBeenCalledWith('org:org-a');
    expect(socket.join).toHaveBeenCalledWith('org:org-b');
    expect(socket.join).toHaveBeenCalledTimes(3);
  });

  it('forward() routes a user-scoped event to the user room, and an org-scoped event to the org room', () => {
    const to = jest.fn().mockReturnValue({ emit: jest.fn() });
    gateway.server = { to } as never;

    gateway.forward({ type: 'APPROVAL_REQUIRED', organizationId: 'org-a', userId: 'user-1', data: {}, timestamp: 't' });
    expect(to).toHaveBeenCalledWith('user:user-1');

    gateway.forward({ type: 'WORKFLOW_EXECUTION_UPDATED', organizationId: 'org-a', data: {}, timestamp: 't' });
    expect(to).toHaveBeenCalledWith('org:org-a');
  });
});
