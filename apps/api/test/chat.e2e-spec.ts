import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { promises as fs } from 'fs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DocumentProcessorService } from '../src/processing/document-processor.service';
import { ProcessingModule } from '../src/processing/processing.module';
import { EMBEDDING_PROVIDER } from '../src/embeddings/embedding-provider.interface';
import { FakeEmbeddingProvider } from '../src/embeddings/fake-embedding.provider';
import { LLM_PROVIDER } from '../src/llm/llm-provider.interface';
import { FakeLlmProvider } from '../src/llm/fake-llm.provider';

jest.setTimeout(30000);

describe('Chat / Agent + RAG (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let documentProcessor: DocumentProcessorService;
  let fakeLlm: FakeLlmProvider;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `chat-e2e-org-a-${runId}@example.com`,
    orgAOther: `chat-e2e-org-a-other-${runId}@example.com`,
    orgBAdmin: `chat-e2e-org-b-${runId}@example.com`,
  };
  const password = 'password123';

  let orgAToken: string;
  let orgAOtherToken: string;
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

  const uploadAndProcess = async (
    orgId: string,
    token: string,
    content: string,
    filename: string,
  ): Promise<string> => {
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from(content), { filename, contentType: 'text/plain' })
      .expect(201);
    const documentId = uploadRes.body.id;
    await documentProcessor.processDocument({ documentId, organizationId: orgId });
    return documentId;
  };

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
      imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, ProcessingModule],
    })
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .compile();
    documentProcessor = workerModuleRef.get(DocumentProcessorService);

    orgAToken = await registerAndLogin(emails.orgAAdmin);
    orgAOtherToken = await registerAndLogin(emails.orgAOther);
    orgBToken = await registerAndLogin(emails.orgBAdmin);

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ name: `Chat E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({ name: `Chat E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;

    // orgAOther is a real member of org A with full chat/tool permissions
    // (EMPLOYEE: document:read + conversation:read/create) but is not the
    // creator of any conversation, to exercise ownership isolation below —
    // any 404s it hits must come from that ownership check, not from RBAC.
    const orgAOtherUser = await prisma.user.findUniqueOrThrow({
      where: { email: emails.orgAOther },
    });
    const employeeRole = await prisma.role.findUniqueOrThrow({ where: { name: 'EMPLOYEE' } });
    await prisma.membership.create({
      data: { userId: orgAOtherUser.id, organizationId: orgAId, roleId: employeeRole.id },
    });

    orgADocumentId = await uploadAndProcess(
      orgAId,
      orgAToken,
      'Employees at this company get 20 days of paid vacation per year, requested via the HR portal.',
      'org-a-handbook.txt',
    );
    await uploadAndProcess(
      orgBId,
      orgBToken,
      'Organization B secret bonus structure: executives receive a 40 percent annual bonus.',
      'org-b-secret.txt',
    );
  });

  afterAll(async () => {
    const orgIds = [orgAId, orgBId];
    const allEmails = Object.values(emails);
    await prisma.aIMessage.deleteMany({ where: { conversation: { organizationId: { in: orgIds } } } });
    await prisma.aIConversation.deleteMany({ where: { organizationId: { in: orgIds } } });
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

  describe('POST /chat — agent + RAG regression', () => {
    it('uses the searchKnowledge tool and answers grounded in the organization\'s own documents, with sources', async () => {
      fakeLlm.queueToolCall('searchKnowledge', { query: 'vacation days' });
      fakeLlm.queueFinalAnswer('You get 20 days of vacation per year [S1].');

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'How many vacation days do employees get?' })
        .expect(201);

      expect(res.body.answer).toBe('You get 20 days of vacation per year [S1].');
      expect(res.body.conversationId).toEqual(expect.any(String));
      expect(res.body.sources.length).toBeGreaterThan(0);
      expect(res.body.sources[0]).toMatchObject({ filename: 'org-a-handbook.txt' });
      expect(res.body.sources[0]).not.toHaveProperty('content');
      expect(res.body.sources[0].score).toBeGreaterThan(0);
      expect(res.body.toolCalls).toEqual([
        { name: 'searchKnowledge', success: true, timestamp: expect.any(String) },
      ]);

      // The persisted assistant message carries both sources and tool-call metadata.
      const conversation = await prisma.aIConversation.findUnique({
        where: { id: res.body.conversationId },
        include: { messages: true },
      });
      expect(conversation?.messages).toHaveLength(2);
      const assistantMessage = conversation?.messages.find((m) => m.role === 'ASSISTANT');
      expect(assistantMessage?.sources).toBeTruthy();
      expect(assistantMessage?.toolCalls).toBeTruthy();
    });

    it('answers directly without any tool call when none is needed', async () => {
      fakeLlm.queueFinalAnswer('Hello! How can I help you today?');

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'Hi there' })
        .expect(201);

      expect(res.body.answer).toBe('Hello! How can I help you today?');
      expect(res.body.sources).toEqual([]);
      expect(res.body.toolCalls).toEqual([]);
    });

    it('never returns another organization\'s content even when the tool call targets it (tenant isolation enforced in retrieval)', async () => {
      fakeLlm.queueToolCall('searchKnowledge', { query: 'executive bonus structure' });
      fakeLlm.queueFinalAnswer("I don't have information about that in this organization's knowledge base.");

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'What is the executive bonus structure?' })
        .expect(201);

      const filenames = res.body.sources.map((s: { filename: string }) => s.filename);
      expect(filenames).not.toContain('org-b-secret.txt');
    });

    it('rejects a getDocument tool call targeting another organization\'s document (tenant isolation)', async () => {
      const orgBDoc = await prisma.document.findFirstOrThrow({ where: { organizationId: orgBId } });
      fakeLlm.queueToolCall('getDocument', { documentId: orgBDoc.id });
      fakeLlm.queueFinalAnswer('I could not find that document.');

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: `Tell me about document ${orgBDoc.id}` })
        .expect(201);

      expect(res.body.toolCalls).toEqual([{ name: 'getDocument', success: false, timestamp: expect.any(String) }]);
      expect(res.body.answer).toBe('I could not find that document.');
    });

    it('supports a multi-step tool sequence (searchKnowledge then getDocument) within the call limit', async () => {
      fakeLlm.queueToolCall('searchKnowledge', { query: 'vacation' });
      fakeLlm.queueToolCall('getDocument', { documentId: orgADocumentId });
      fakeLlm.queueFinalAnswer('Full policy: 20 days per year, from the employee handbook.');

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'Give me the full vacation policy text' })
        .expect(201);

      expect(res.body.toolCalls.map((t: { name: string }) => t.name)).toEqual([
        'searchKnowledge',
        'getDocument',
      ]);
      expect(res.body.toolCalls.every((t: { success: boolean }) => t.success)).toBe(true);
      expect(res.body.answer).toBe('Full policy: 20 days per year, from the employee handbook.');
    });

    it('bounds the agent loop at AGENT_MAX_TOOL_CALLS and terminates safely instead of looping forever', async () => {
      // Queue more tool-call requests than the configured limit (default 3).
      for (let i = 0; i < 5; i += 1) {
        fakeLlm.queueToolCall('searchKnowledge', { query: `attempt ${i}` });
      }

      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'Keep searching until you find something' })
        .expect(201);

      expect(res.body.toolCalls.length).toBeLessThanOrEqual(3);
      expect(typeof res.body.answer).toBe('string');
      expect(res.body.answer.length).toBeGreaterThan(0);
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .send({ message: 'hi' })
        .expect(401);
    });

    it('rejects a user who is not a member of the organization', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/chat`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .send({ message: 'hi' })
        .expect(403);
    });
  });

  describe('conversations', () => {
    it('creates a conversation, sends messages, and preserves history in the prompt', async () => {
      fakeLlm.queueToolCall('searchKnowledge', { query: 'vacation days' });
      fakeLlm.queueFinalAnswer('You get 20 days [S1].');
      fakeLlm.queueFinalAnswer('Unused days do not carry over, per policy.');

      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ title: 'Vacation questions' })
        .expect(201);
      const conversationId = createRes.body.id;

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'How many vacation days do employees get?' })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'Can employees carry over unused vacation days?' })
        .expect(201);

      // The second call's prompt must include the first exchange as history.
      const historyContents = fakeLlm.lastRequest?.messages.map((m) => m.content ?? '') ?? [];
      expect(historyContents).toContain('How many vacation days do employees get?');
      expect(historyContents).toContain('You get 20 days [S1].');
      expect(historyContents[historyContents.length - 1]).toBe(
        'Can employees carry over unused vacation days?',
      );

      const getRes = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/conversations/${conversationId}`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .expect(200);
      expect(getRes.body.messages).toHaveLength(4);
    });

    it('rejects a user from another organization creating/reading conversations here', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .send({})
        .expect(403);

      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/conversations`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .expect(403);
    });

    it('rejects reading or messaging a conversation owned by a different user in the same organization', async () => {
      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({})
        .expect(201);
      const conversationId = createRes.body.id;

      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/conversations/${conversationId}`)
        .set('Authorization', `Bearer ${orgAOtherToken}`)
        .expect(404);

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations/${conversationId}/messages`)
        .set('Authorization', `Bearer ${orgAOtherToken}`)
        .send({ message: 'hi' })
        .expect(404);
    });

    it('rejects sending a message to a nonexistent/cross-org conversation id', async () => {
      const createRes = await request(app.getHttpServer())
        .post(`/organizations/${orgBId}/conversations`)
        .set('Authorization', `Bearer ${orgBToken}`)
        .send({})
        .expect(201);
      const orgBConversationId = createRes.body.id;

      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/conversations/${orgBConversationId}/messages`)
        .set('Authorization', `Bearer ${orgAToken}`)
        .send({ message: 'hi' })
        .expect(404);
    });

    it('lists only the caller\'s own conversations', async () => {
      const res = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/conversations`)
        .set('Authorization', `Bearer ${orgAOtherToken}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      for (const conversation of res.body) {
        expect(conversation.userId).toBe(
          (await prisma.user.findUniqueOrThrow({ where: { email: emails.orgAOther } })).id,
        );
      }
    });
  });
});
