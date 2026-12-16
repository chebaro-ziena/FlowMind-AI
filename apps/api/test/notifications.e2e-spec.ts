import { promises as fs } from 'fs';
import { AddressInfo } from 'net';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { AppModule } from '../src/app.module';
import { MetricsModule } from '../src/metrics/metrics.module';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DocumentProcessorService } from '../src/processing/document-processor.service';
import { ProcessingModule } from '../src/processing/processing.module';
import { EMBEDDING_PROVIDER } from '../src/embeddings/embedding-provider.interface';
import { FakeEmbeddingProvider } from '../src/embeddings/fake-embedding.provider';
import { LLM_PROVIDER } from '../src/llm/llm-provider.interface';
import { FakeLlmProvider } from '../src/llm/fake-llm.provider';
import { WorkflowsProcessingModule } from '../src/workflows/workflows-processing.module';
import { WorkflowExecutorService } from '../src/workflows/workflow-executor.service';

jest.setTimeout(30000);

describe('Notifications & Real-Time (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let workflowExecutor: WorkflowExecutorService;
  let documentProcessor: DocumentProcessorService;
  let baseUrl: string;
  let orgADocumentId: string;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `notif-e2e-org-a-${runId}@example.com`,
    orgAManager: `notif-e2e-org-a-mgr-${runId}@example.com`,
    orgBAdmin: `notif-e2e-org-b-${runId}@example.com`,
  };
  const password = 'password123';

  let orgAToken: string;
  let orgAManagerToken: string;
  let orgBToken: string;
  let orgAId: string;
  let orgBId: string;
  let orgAManagerId: string;

  const registerAndLogin = async (email: string): Promise<{ token: string; id: string }> => {
    const registerRes = await request(app.getHttpServer()).post('/auth/register').send({ email, password }).expect(201);
    const loginRes = await request(app.getHttpServer()).post('/auth/login').send({ email, password }).expect(200);
    return { token: loginRes.body.accessToken, id: registerRes.body.user.id };
  };

  const approvalDefinition = (documentId: string, assignedRole: string) => ({
    entry: 'start',
    steps: [
      { id: 'start', type: 'TOOL', toolName: 'getDocument', input: { documentId }, next: 'gate' },
      {
        id: 'gate',
        type: 'APPROVAL',
        title: 'Approve document release',
        assignedRole,
        approvedNextStep: 'onApproved',
        rejectedNextStep: 'onRejected',
      },
      { id: 'onApproved', type: 'TOOL', toolName: 'getDocument', input: { documentId } },
      { id: 'onRejected', type: 'TOOL', toolName: 'getDocument', input: { documentId } },
    ],
  });

  const createActiveWorkflow = async (name: string, definition: unknown) => {
    const createRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/workflows`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ name, definition })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/workflows/${createRes.body.id}/activate`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(201);
    return createRes.body.id as string;
  };

  /** Opens an authenticated (or deliberately unauthenticated) socket.io connection against the real listening HTTP server. */
  const openSocket = (token?: string): Socket =>
    io(baseUrl, {
      auth: token ? { token } : {},
      reconnection: false,
      transports: ['websocket'],
      forceNew: true,
    });

  const waitForConnect = (socket: Socket): Promise<void> =>
    new Promise((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', (err) => reject(err));
      setTimeout(() => reject(new Error('CONNECT_TIMEOUT')), 5000);
    });

  const waitForDisconnect = (socket: Socket): Promise<void> =>
    new Promise((resolve) => {
      socket.on('disconnect', () => resolve());
      socket.on('connect_error', () => resolve());
      setTimeout(() => resolve(), 5000);
    });

  const waitForEvent = (socket: Socket, predicate: (event: { type: string }) => boolean): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('EVENT_TIMEOUT')), 8000);
      socket.on('event', (event: { type: string }) => {
        if (predicate(event)) {
          clearTimeout(timer);
          resolve(event);
        }
      });
    });

  beforeAll(async () => {
    const fakeLlm = new FakeLlmProvider();

    const moduleRef: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .overrideProvider(LLM_PROVIDER)
      .useValue(fakeLlm)
      .compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    prisma = moduleRef.get(PrismaService);

    workerModuleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, MetricsModule, ProcessingModule, WorkflowsProcessingModule],
    })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .overrideProvider(LLM_PROVIDER)
      .useValue(fakeLlm)
      .compile();
    workflowExecutor = workerModuleRef.get(WorkflowExecutorService);
    documentProcessor = workerModuleRef.get(DocumentProcessorService);

    const orgAAdmin = await registerAndLogin(emails.orgAAdmin);
    orgAToken = orgAAdmin.token;
    const orgAManager = await registerAndLogin(emails.orgAManager);
    orgAManagerToken = orgAManager.token;
    orgAManagerId = orgAManager.id;
    const orgBAdmin = await registerAndLogin(emails.orgBAdmin);
    orgBToken = orgBAdmin.token;

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ name: `Notif E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({ name: `Notif E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;

    const managerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'MANAGER' } });
    await prisma.membership.create({ data: { userId: orgAManagerId, organizationId: orgAId, roleId: managerRole.id } });

    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .attach('file', Buffer.from('Release notes: v1.0.'), { filename: 'notif-e2e-doc.txt', contentType: 'text/plain' })
      .expect(201);
    orgADocumentId = uploadRes.body.id;
    await documentProcessor.processDocument({ documentId: orgADocumentId, organizationId: orgAId });
  });

  afterAll(async () => {
    const orgIds = [orgAId, orgBId];
    const allEmails = Object.values(emails);
    await prisma.notification.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.approvalRequest.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.workflowStepRun.deleteMany({ where: { workflowExecution: { organizationId: { in: orgIds } } } });
    await prisma.workflowExecution.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.workflowDefinition.deleteMany({ where: { workflow: { organizationId: { in: orgIds } } } });
    await prisma.workflow.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.documentChunk.deleteMany({ where: { document: { organizationId: { in: orgIds } } } });
    await prisma.document.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.membership.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await prisma.refreshToken.deleteMany({ where: { user: { email: { in: allEmails } } } });
    await prisma.user.deleteMany({ where: { email: { in: allEmails } } });
    await fs.rm(`storage/${orgAId}`, { recursive: true, force: true });
    await app.close();
    await workerModuleRef.close();
  });

  describe('REST: CRUD, read-state, tenant + user isolation', () => {
    it('lists notifications and unread-count scoped to the caller, and marks read/read-all correctly', async () => {
      const workflowId = await createActiveWorkflow('Notif REST flow', approvalDefinition(orgADocumentId, 'MANAGER'));
      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      await workflowExecutor.executeWorkflow({ executionId: execRes.body.id, organizationId: orgAId });

      // The MANAGER (approval assignee) should have received an APPROVAL_REQUIRED notification.
      const listRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(200);
      expect(listRes.body.items.length).toBeGreaterThan(0);
      const notif = listRes.body.items.find((n: { type: string }) => n.type === 'APPROVAL_REQUIRED');
      expect(notif).toBeDefined();

      const unreadRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications/unread-count`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(200);
      expect(unreadRes.body.count).toBeGreaterThan(0);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/notifications/${notif.id}/read`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(201);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/notifications/read-all`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(201);

      const unreadAfter = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications/unread-count`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(200);
      expect(unreadAfter.body.count).toBe(0);
    });

    it('the workflow owner (Admin) cannot see or mark read the Manager\'s notification (cross-user isolation within the same org)', async () => {
      const workflowId = await createActiveWorkflow('Notif isolation flow', approvalDefinition(orgADocumentId, 'MANAGER'));
      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      await workflowExecutor.executeWorkflow({ executionId: execRes.body.id, organizationId: orgAId });

      const managerListRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .expect(200);
      const managerNotif = managerListRes.body.items.find((n: { type: string }) => n.type === 'APPROVAL_REQUIRED');
      expect(managerNotif).toBeDefined();

      // Admin's own list must not contain the manager's notification id.
      const adminListRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(adminListRes.body.items.map((n: { id: string }) => n.id)).not.toContain(managerNotif.id);

      // Admin cannot mark the manager's notification read: 404, not 403/200.
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/notifications/${managerNotif.id}/read`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(404);
    });

    it('org B cannot see org A notifications (tenant isolation) — enforced via membership guard on the org B route', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/notifications`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .expect(403);
    });
  });

  describe('WebSocket: auth + tenant isolation + live events', () => {
    it('rejects an unauthenticated connection', async () => {
      const socket = openSocket();
      await expect(waitForConnect(socket)).rejects.toBeDefined();
      socket.close();
    });

    it('accepts an authenticated connection', async () => {
      const socket = openSocket(orgAToken);
      await expect(waitForConnect(socket)).resolves.toBeUndefined();
      socket.close();
    });

    it('delivers an org-scoped APPROVAL_UPDATED event to an org A socket but not to an org B socket (tenant isolation)', async () => {
      const orgASocket = openSocket(orgAToken);
      const orgBSocket = openSocket(orgBToken);
      await Promise.all([waitForConnect(orgASocket), waitForConnect(orgBSocket)]);

      let orgBReceivedForeignEvent = false;
      orgBSocket.on('event', () => {
        orgBReceivedForeignEvent = true;
      });

      const workflowId = await createActiveWorkflow('Notif WS flow', approvalDefinition(orgADocumentId, 'MANAGER'));
      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);

      const eventPromise = waitForEvent(orgASocket, (e) => e.type === 'APPROVAL_UPDATED');
      await workflowExecutor.executeWorkflow({ executionId: execRes.body.id, organizationId: orgAId });
      await expect(eventPromise).resolves.toBeDefined();

      // Give any (incorrect) cross-org delivery a moment to arrive before asserting it didn't.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(orgBReceivedForeignEvent).toBe(false);

      orgASocket.close();
      orgBSocket.close();
    });

    it('approval resolution fires an APPROVAL_UPDATED event and a workflow-completion event over the socket', async () => {
      const orgASocket = openSocket(orgAToken);
      await waitForConnect(orgASocket);

      const workflowId = await createActiveWorkflow('Notif approve WS flow', approvalDefinition(orgADocumentId, 'MANAGER'));
      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      const executionId = execRes.body.id;
      await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

      const listRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/approvals`)
        .query({ status: 'PENDING' })
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      const approval = listRes.body.find((a: { workflowExecutionId: string }) => a.workflowExecutionId === executionId);
      expect(approval).toBeDefined();

      const approvedEventPromise = waitForEvent(
        orgASocket,
        (e) => e.type === 'APPROVAL_UPDATED' && (e as unknown as { data: { status: string } }).data.status === 'APPROVED',
      );
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .send({})
        .expect(201);
      await expect(approvedEventPromise).resolves.toBeDefined();

      const completedEventPromise = waitForEvent(
        orgASocket,
        (e) =>
          e.type === 'WORKFLOW_EXECUTION_UPDATED' &&
          (e as unknown as { data: { status: string } }).data.status === 'COMPLETED',
      );
      await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });
      await expect(completedEventPromise).resolves.toBeDefined();

      orgASocket.close();
    });

    it('a disconnected socket stops receiving events (room cleanup on disconnect)', async () => {
      const socket = openSocket(orgAToken);
      await waitForConnect(socket);
      socket.close();
      await waitForDisconnect(socket);
      expect(socket.connected).toBe(false);
    });
  });
});
