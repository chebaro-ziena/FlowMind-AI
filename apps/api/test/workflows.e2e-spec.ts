import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { promises as fs } from 'fs';
import request from 'supertest';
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

describe('Workflows (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let documentProcessor: DocumentProcessorService;
  let workflowExecutor: WorkflowExecutorService;
  let fakeLlm: FakeLlmProvider;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `wf-e2e-org-a-${runId}@example.com`,
    orgAViewer: `wf-e2e-org-a-viewer-${runId}@example.com`,
    orgBAdmin: `wf-e2e-org-b-${runId}@example.com`,
  };
  const password = 'password123';

  let orgAToken: string;
  let orgAViewerToken: string;
  let orgBToken: string;
  let orgAId: string;
  let orgBId: string;
  let orgADocumentId: string;

  const registerAndLogin = async (email: string): Promise<string> => {
    await request(app.getHttpServer()).post('/auth/register').send({ email, password }).expect(201);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return loginRes.body.accessToken;
  };

  const toolStepDefinition = (documentId: string) => ({
    entry: 'lookup',
    steps: [
      { id: 'lookup', type: 'TOOL', toolName: 'getDocument', input: { documentId }, next: 'branch' },
      {
        id: 'branch',
        type: 'CONDITION',
        sourceStepId: 'lookup',
        condition: { field: 'mimeType', operator: 'eq', value: 'text/plain' },
        onTrue: 'summarize',
      },
      { id: 'summarize', type: 'AI', prompt: 'Summarize {{steps.lookup.output.filename}}' },
    ],
  });

  beforeAll(async () => {
    fakeLlm = new FakeLlmProvider();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .overrideProvider(LLM_PROVIDER)
      .useValue(fakeLlm)
      .compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    prisma = moduleRef.get(PrismaService);

    workerModuleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        PrismaModule,
        MetricsModule,
        ProcessingModule,
        WorkflowsProcessingModule,
      ],
    })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .overrideProvider(LLM_PROVIDER)
      .useValue(fakeLlm)
      .compile();
    documentProcessor = workerModuleRef.get(DocumentProcessorService);
    workflowExecutor = workerModuleRef.get(WorkflowExecutorService);

    orgAToken = await registerAndLogin(emails.orgAAdmin);
    orgAViewerToken = await registerAndLogin(emails.orgAViewer);
    orgBToken = await registerAndLogin(emails.orgBAdmin);

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ name: `Workflow E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({ name: `Workflow E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;

    const orgAViewerUser = await prisma.user.findUniqueOrThrow({ where: { email: emails.orgAViewer } });
    const viewerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'VIEWER' } });
    await prisma.membership.create({
      data: { userId: orgAViewerUser.id, organizationId: orgAId, roleId: viewerRole.id },
    });

    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .attach('file', Buffer.from('Vacation policy: 20 days per year.'), {
        filename: 'wf-handbook.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    orgADocumentId = uploadRes.body.id;
    await documentProcessor.processDocument({ documentId: orgADocumentId, organizationId: orgAId });
  });

  afterAll(async () => {
    const orgIds = [orgAId, orgBId];
    const allEmails = Object.values(emails);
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
    await fs.rm(`storage/${orgBId}`, { recursive: true, force: true });
    await app.close();
    await workerModuleRef.close();
  });

  describe('CRUD + RBAC', () => {
    let workflowId: string;

    it('creates a workflow with a valid definition', async () => {
      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ name: 'Doc summary', definition: toolStepDefinition(orgADocumentId) })
        .expect(201);
      expect(res.body.status).toBe('DRAFT');
      workflowId = res.body.id;
    });

    it('rejects a cyclic definition at creation with 400', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({
          name: 'Cyclic',
          definition: {
            entry: 'a',
            steps: [
              { id: 'a', type: 'TOOL', toolName: 'getDocument', input: {}, next: 'b' },
              { id: 'b', type: 'TOOL', toolName: 'getDocument', input: {}, next: 'a' },
            ],
          },
        })
        .expect(400);
    });

    it('rejects a definition referencing a later step', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({
          name: 'Bad ref',
          definition: {
            entry: 'a',
            steps: [
              { id: 'a', type: 'TOOL', toolName: 'getDocument', input: { x: '{{steps.b.output.value}}' }, next: 'b' },
              { id: 'b', type: 'TOOL', toolName: 'getDocument', input: {} },
            ],
          },
        })
        .expect(400);
    });

    it('lists and reads back the workflow', async () => {
      const listRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(listRes.body.map((w: { id: string }) => w.id)).toContain(workflowId);

      const getRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows/${workflowId}`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(getRes.body.currentVersion).toBe(1);
    });

    it('updating the definition creates a new version', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/organizations/${orgAId}/workflows/${workflowId}`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ definition: toolStepDefinition(orgADocumentId) })
        .expect(200);
      expect(res.body.currentVersion).toBe(2);
    });

    it('a VIEWER can read but not create/update/delete workflows', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAViewerToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAViewerToken}`)
        .send({ name: 'nope', definition: toolStepDefinition(orgADocumentId) })
        .expect(403);

      await request(app.getHttpServer())
        .delete(`/organizations/${orgAId}/workflows/${workflowId}`)
        .set('Authorization', `Bearer ${orgAViewerToken}`)
        .expect(403);
    });

    it('activates then pauses the workflow', async () => {
      const activateRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/activate`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      expect(activateRes.body.status).toBe('ACTIVE');

      const pauseRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/pause`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      expect(pauseRes.body.status).toBe('PAUSED');
    });
  });

  describe('cross-tenant isolation', () => {
    let orgAWorkflowId: string;

    beforeAll(async () => {
      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ name: 'Isolation target', definition: toolStepDefinition(orgADocumentId) })
        .expect(201);
      orgAWorkflowId = res.body.id;
    });

    it('returns 404 (never 403) for a workflow in another organization', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgBId}/workflows/${orgAWorkflowId}`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .expect(404);

      await request(app.getHttpServer())
        .post(`/organizations/${orgBId}/workflows/${orgAWorkflowId}/execute`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .expect(404);
    });

    it('rejects a user who is not a member of the organization with 403', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows/${orgAWorkflowId}`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .expect(403);
    });
  });

  describe('manual execution', () => {
    it('triggers, runs to completion, and exposes step history via polling', async () => {
      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ name: 'Run me', definition: toolStepDefinition(orgADocumentId) })
        .expect(201);
      const workflowId = createRes.body.id;

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/activate`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);

      fakeLlm.queueFinalAnswer('Summary: 20 vacation days per year.');

      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      const executionId = execRes.body.id;
      expect(execRes.body.status).toBe('PENDING');

      // No BullMQ worker process runs in this test suite; drive the engine
      // directly, exactly as the queued consumer would (mirrors the
      // document-processing e2e pattern of calling the processor inline).
      await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

      const statusRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(statusRes.body.status).toBe('COMPLETED');
      const stepIds = statusRes.body.stepRuns.map((s: { stepId: string }) => s.stepId);
      expect(stepIds).toEqual(['lookup', 'branch', 'summarize']);
      expect(statusRes.body.stepRuns.every((s: { status: string }) => s.status === 'COMPLETED')).toBe(true);

      const listRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows/${workflowId}/executions`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(listRes.body.map((e: { id: string }) => e.id)).toContain(executionId);
    });

    it('rejects execution of a non-ACTIVE workflow', async () => {
      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ name: 'Never activated', definition: toolStepDefinition(orgADocumentId) })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${createRes.body.id}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(400);
    });

    it('retries a failing TOOL step then marks the execution FAILED after exhausting attempts', async () => {
      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({
          name: 'Failing lookup',
          // References a well-formed but nonexistent documentId — getDocument
          // returns { success: false, error: NOT_FOUND }, which the executor
          // treats as retryable until the step's attempt budget is exhausted.
          definition: {
            entry: 'lookup',
            steps: [
              {
                id: 'lookup',
                type: 'TOOL',
                toolName: 'getDocument',
                input: { documentId: '00000000-0000-0000-0000-000000000000' },
              },
            ],
          },
        })
        .expect(201);
      const workflowId = createRes.body.id;

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/activate`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);

      const execRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(201);
      const executionId = execRes.body.id;

      await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

      const statusRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(statusRes.body.status).toBe('FAILED');
      expect(statusRes.body.stepRuns).toHaveLength(1);
      expect(statusRes.body.stepRuns[0].status).toBe('FAILED');
      expect(statusRes.body.stepRuns[0].attempt).toBeGreaterThanOrEqual(2);
    });
  });
});
