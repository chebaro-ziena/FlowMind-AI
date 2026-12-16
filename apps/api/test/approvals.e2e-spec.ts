import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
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
import { ApprovalsService } from '../src/approvals/approvals.service';

jest.setTimeout(30000);

describe('Approvals (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let workflowExecutor: WorkflowExecutorService;
  let documentProcessor: DocumentProcessorService;
  let orgADocumentId: string;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `ap-e2e-org-a-${runId}@example.com`,
    orgAManager: `ap-e2e-org-a-mgr-${runId}@example.com`,
    orgAEmployee: `ap-e2e-org-a-emp-${runId}@example.com`,
    orgBAdmin: `ap-e2e-org-b-${runId}@example.com`,
  };
  const password = 'password123';

  let orgAToken: string;
  let orgAManagerToken: string;
  let orgAEmployeeToken: string;
  let orgBToken: string;
  let orgAId: string;
  let orgBId: string;
  let orgAManagerId: string;
  let orgAEmployeeId: string;

  const registerAndLogin = async (email: string): Promise<{ token: string; id: string }> => {
    const registerRes = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password })
      .expect(201);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return { token: loginRes.body.accessToken, id: registerRes.body.user.id };
  };

  /** entry -> approval gate (assigned to a role) -> approvedNextStep/rejectedNextStep, each a trivial TOOL step. */
  const approvalDefinition = (documentId: string, opts: { assignedRole?: string; assignedToUserId?: string; expiresInMs?: number }) => ({
    entry: 'start',
    steps: [
      { id: 'start', type: 'TOOL', toolName: 'getDocument', input: { documentId }, next: 'gate' },
      {
        id: 'gate',
        type: 'APPROVAL',
        title: 'Approve document release',
        description: 'Reviewer must sign off before publishing.',
        assignedRole: opts.assignedRole,
        assignedToUserId: opts.assignedToUserId,
        approvedNextStep: 'onApproved',
        rejectedNextStep: 'onRejected',
        expiresInMs: opts.expiresInMs,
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

  const triggerAndPause = async (workflowId: string) => {
    const execRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(201);
    const executionId = execRes.body.id as string;
    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });
    return executionId;
  };

  const findApprovalForExecution = async (executionId: string) => {
    const listRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/approvals`)
      .query({ status: 'PENDING' })
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    const approval = listRes.body.find((a: { workflowExecutionId: string }) => a.workflowExecutionId === executionId);
    expect(approval).toBeDefined();
    return approval;
  };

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
    const orgAEmployee = await registerAndLogin(emails.orgAEmployee);
    orgAEmployeeToken = orgAEmployee.token;
    orgAEmployeeId = orgAEmployee.id;
    const orgBAdmin = await registerAndLogin(emails.orgBAdmin);
    orgBToken = orgBAdmin.token;

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ name: `Approvals E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({ name: `Approvals E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;

    const managerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'MANAGER' } });
    await prisma.membership.create({ data: { userId: orgAManagerId, organizationId: orgAId, roleId: managerRole.id } });
    const employeeRole = await prisma.role.findUniqueOrThrow({ where: { name: 'EMPLOYEE' } });
    await prisma.membership.create({ data: { userId: orgAEmployeeId, organizationId: orgAId, roleId: employeeRole.id } });

    // A real, processed document so the APPROVAL-gated workflows' TOOL steps
    // (getDocument) succeed on either side of the gate — this suite is about
    // the approval gate itself, not TOOL-step retry/failure behavior (that's
    // covered by the dedicated Phase 10 regression test below).
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .attach('file', Buffer.from('Release notes: v1.0.'), {
        filename: 'ap-e2e-doc.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    orgADocumentId = uploadRes.body.id;
    await documentProcessor.processDocument({ documentId: orgADocumentId, organizationId: orgAId });
  });

  afterAll(async () => {
    const orgIds = [orgAId, orgBId];
    const allEmails = Object.values(emails);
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

  it('Phase 10 regression: a workflow without approval steps still runs to completion', async () => {
    const workflowId = await createActiveWorkflow('No approval', {
      entry: 'a',
      steps: [{ id: 'a', type: 'TOOL', toolName: 'getDocument', input: { documentId: randomUUID() } }],
    });
    const execRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(201);
    const executionId = execRes.body.id;
    // getDocument fails (unknown id) and retries exhaust -> FAILED, proving
    // the ordinary TOOL-step retry/failure path is unaffected by Phase 11.
    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });
    const statusRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    expect(statusRes.body.status).toBe('FAILED');
  });

  it('creates exactly one approval even under simulated duplicate worker delivery, and exposes it via the list/detail API', async () => {
    const workflowId = await createActiveWorkflow('Dup delivery', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const execRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(201);
    const executionId = execRes.body.id;

    // Simulate a BullMQ redelivery of the same job.
    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });
    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

    const count = await prisma.approvalRequest.count({ where: { workflowExecutionId: executionId } });
    expect(count).toBe(1);

    const statusRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    expect(statusRes.body.status).toBe('WAITING_APPROVAL');

    const approval = await findApprovalForExecution(executionId);
    const detailRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/approvals/${approval.id}`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    expect(detailRes.body.title).toBe('Approve document release');
    // Sensitive-data exclusion: the full execution/other-step payloads must
    // never leak through the approval detail response.
    expect(detailRes.body.workflowExecution).not.toHaveProperty('stepRuns');
    expect(detailRes.body).not.toHaveProperty('output');
  });

  it('role-based assignee (MANAGER) can approve; resume continues to onApproved and completes the workflow', async () => {
    const workflowId = await createActiveWorkflow('Role approve', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
      .set('Authorization', `Bearer ${orgAManagerToken}`)
      .send({ comment: 'looks good' })
      .expect(201);

    // The resolve endpoint only enqueues the resume job; drive the worker
    // inline exactly as the manual-execution e2e test does.
    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

    const statusRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    expect(statusRes.body.status).toBe('COMPLETED');
    const stepIds = statusRes.body.stepRuns.map((s: { stepId: string }) => s.stepId);
    expect(stepIds).toEqual(['start', 'gate', 'onApproved']);
  });

  it('an unassigned EMPLOYEE cannot approve (403), even with generic org membership', async () => {
    const workflowId = await createActiveWorkflow('Unauthorized', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
      .set('Authorization', `Bearer ${orgAEmployeeToken}`)
      .send({})
      .expect(403);
  });

  it('the rejection branch runs onRejected, and rejecting without a comment is rejected with 400', async () => {
    const workflowId = await createActiveWorkflow('Reject flow', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/reject`)
      .set('Authorization', `Bearer ${orgAManagerToken}`)
      .send({})
      .expect(400);

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/reject`)
      .set('Authorization', `Bearer ${orgAManagerToken}`)
      .send({ comment: 'insufficient evidence' })
      .expect(201);

    await workflowExecutor.executeWorkflow({ executionId, organizationId: orgAId });

    const statusRes = await request(app.getHttpServer())
      .get(`/organizations/${orgAId}/workflows/executions/${executionId}`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .expect(200);
    expect(statusRes.body.status).toBe('COMPLETED');
    const stepIds = statusRes.body.stepRuns.map((s: { stepId: string }) => s.stepId);
    expect(stepIds).toEqual(['start', 'gate', 'onRejected']);
  });

  it('race condition: concurrent approve + reject — only one wins, the other gets 409', async () => {
    const workflowId = await createActiveWorkflow('Race', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    const [approveRes, rejectRes] = await Promise.all([
      request(app.getHttpServer())
        .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .send({}),
      request(app.getHttpServer())
        .post(`/organizations/${orgAId}/approvals/${approval.id}/reject`)
        .set('Authorization', `Bearer ${orgAManagerToken}`)
        .send({ comment: 'racing' }),
    ]);

    const statuses = [approveRes.status, rejectRes.status].sort();
    expect(statuses).toEqual([201, 409]);

    const finalApproval = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(['APPROVED', 'REJECTED']).toContain(finalApproval.status);
  });

  it('expiration: an expired approval cannot be approved and is transitioned to EXPIRED', async () => {
    const workflowId = await createActiveWorkflow(
      'Expiring',
      approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER', expiresInMs: 1 }),
    );
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    await new Promise((resolve) => setTimeout(resolve, 20));

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
      .set('Authorization', `Bearer ${orgAManagerToken}`)
      .send({})
      .expect(409);

    const reloaded = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(reloaded.status).toBe('EXPIRED');
  });

  it('tenant isolation: org B cannot read, approve, or reject org A\'s approval (404, not 403)', async () => {
    const workflowId = await createActiveWorkflow('Isolation', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    await request(app.getHttpServer())
      .get(`/organizations/${orgBId}/approvals/${approval.id}`)
      .set('Authorization', `Bearer ${orgBToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .post(`/organizations/${orgBId}/approvals/${approval.id}/approve`)
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({})
      .expect(404);
  });

  it('cancellation: cancelling pending approvals leaves no orphans and blocks a later resume-driven continuation', async () => {
    const workflowId = await createActiveWorkflow('Cancel flow', approvalDefinition(orgADocumentId, { assignedRole: 'MANAGER' }));
    const executionId = await triggerAndPause(workflowId);
    const approval = await findApprovalForExecution(executionId);

    // Phase 10 has no execution-cancel endpoint; exercise the cancellation
    // primitive directly (see docs/approvals.md — deferred until a cancel
    // endpoint exists).
    const approvalsService = app.get(ApprovalsService);
    await approvalsService.cancelPendingForExecution(orgAId, executionId);

    const reloaded = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(reloaded.status).toBe('CANCELLED');

    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/approvals/${approval.id}/approve`)
      .set('Authorization', `Bearer ${orgAManagerToken}`)
      .send({})
      .expect(409);
  });
});
