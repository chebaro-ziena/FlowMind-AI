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

jest.setTimeout(30000);

describe('Vector search (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let documentProcessor: DocumentProcessorService;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `vector-e2e-org-a-${runId}@example.com`,
    orgBAdmin: `vector-e2e-org-b-${runId}@example.com`,
  };
  const password = 'password123';

  let orgATokens: { token: string };
  let orgBTokens: { token: string };
  let orgAId: string;
  let orgBId: string;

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
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // The HTTP search endpoint also resolves EMBEDDING_PROVIDER (to embed
      // the query) — use the same deterministic fake as the worker side so
      // this test never depends on a live OpenAI key.
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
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

    const orgAToken = await registerAndLogin(emails.orgAAdmin);
    orgATokens = { token: orgAToken };
    const orgBToken = await registerAndLogin(emails.orgBAdmin);
    orgBTokens = { token: orgBToken };

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .send({ name: `Vector E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBTokens.token}`)
      .send({ name: `Vector E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;
  });

  afterAll(async () => {
    const allEmails = Object.values(emails);
    await prisma.documentChunk.deleteMany({
      where: { document: { organizationId: { in: [orgAId, orgBId] } } },
    });
    await prisma.document.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    await prisma.membership.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await prisma.refreshToken.deleteMany({ where: { user: { email: { in: allEmails } } } });
    await prisma.user.deleteMany({ where: { email: { in: allEmails } } });
    await fs.rm(`storage/${orgAId}`, { recursive: true, force: true });
    await fs.rm(`storage/${orgBId}`, { recursive: true, force: true });
    await app.close();
    await workerModuleRef.close();
  });

  it('stores an embedding of the configured dimension alongside a processed chunk', async () => {
    const documentId = await uploadAndProcess(
      orgAId,
      orgATokens.token,
      'How do employees request vacation time off from work.',
      'dimension-check.txt',
    );

    const rows = await prisma.$queryRaw<{ dims: number; model: string }[]>`
      SELECT vector_dims(embedding) AS dims, "embeddingModel" AS model
      FROM "DocumentChunk"
      WHERE "documentId" = ${documentId}
    `;

    expect(rows).toHaveLength(1);
    expect(rows[0].dims).toBe(1536);
    expect(rows[0].model).toBe('fake-embedding-model');
  });

  it('ranks semantically similar chunks above unrelated ones', async () => {
    await uploadAndProcess(
      orgAId,
      orgATokens.token,
      'Employees can request vacation time off through the HR portal.',
      'vacation-policy.txt',
    );
    await uploadAndProcess(
      orgAId,
      orgATokens.token,
      'The database uses PostgreSQL with the pgvector extension for storage.',
      'unrelated-tech.txt',
    );

    const res = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents/search`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .send({ query: 'how do I request vacation time', topK: 10 })
      .expect(201);

    expect(res.body.length).toBeGreaterThan(0);
    const contents: string[] = res.body.map((r: { content: string }) => r.content);
    const vacationIndex = contents.findIndex((c) => c.includes('vacation'));
    const unrelatedIndex = contents.findIndex((c) => c.includes('pgvector'));
    expect(vacationIndex).toBeGreaterThanOrEqual(0);
    if (unrelatedIndex >= 0) {
      expect(vacationIndex).toBeLessThan(unrelatedIndex);
    }
    for (const result of res.body) {
      expect(result).not.toHaveProperty('storageKey');
      expect(typeof result.similarity).toBe('number');
    }
  });

  it('never returns another organization\'s chunks (tenant isolation enforced in the query)', async () => {
    await uploadAndProcess(
      orgAId,
      orgATokens.token,
      'Organization A confidential vacation policy details.',
      'org-a-secret.txt',
    );
    await uploadAndProcess(
      orgBId,
      orgBTokens.token,
      'Organization B confidential vacation policy details.',
      'org-b-secret.txt',
    );

    const orgASearch = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents/search`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .send({ query: 'confidential vacation policy', topK: 20 })
      .expect(201);
    expect(orgASearch.body.some((r: { content: string }) => r.content.includes('Organization B'))).toBe(
      false,
    );

    const orgBSearch = await request(app.getHttpServer())
      .post(`/organizations/${orgBId}/documents/search`)
      .set('Authorization', `Bearer ${orgBTokens.token}`)
      .send({ query: 'confidential vacation policy', topK: 20 })
      .expect(201);
    expect(orgBSearch.body.some((r: { content: string }) => r.content.includes('Organization A'))).toBe(
      false,
    );
  });

  it('rejects a user searching an organization they do not belong to', async () => {
    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents/search`)
      .set('Authorization', `Bearer ${orgBTokens.token}`)
      .send({ query: 'anything' })
      .expect(403);
  });

  it('excludes chunks belonging to documents that are not READY (e.g. still UPLOADED)', async () => {
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .attach('file', Buffer.from('Unprocessed vacation content that should not be searchable yet.'), {
        filename: 'not-processed.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    // Intentionally do NOT run documentProcessor — document stays UPLOADED, no embedding yet.

    const res = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents/search`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .send({ query: 'vacation content should not be searchable', topK: 20 })
      .expect(201);

    expect(res.body.some((r: { documentId: string }) => r.documentId === uploadRes.body.id)).toBe(
      false,
    );
  });

  it('excludes chunks from FAILED documents', async () => {
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .attach('file', Buffer.from('   '), { filename: 'empty.txt', contentType: 'text/plain' })
      .expect(201);
    const documentId = uploadRes.body.id;

    await documentProcessor.processDocument({ documentId, organizationId: orgAId });

    const doc = await prisma.document.findUnique({ where: { id: documentId } });
    expect(doc?.status).toBe('FAILED');

    const chunkCount = await prisma.documentChunk.count({ where: { documentId } });
    expect(chunkCount).toBe(0);
  });

  it('rejects an out-of-range topK', async () => {
    await request(app.getHttpServer())
      .post(`/organizations/${orgAId}/documents/search`)
      .set('Authorization', `Bearer ${orgATokens.token}`)
      .send({ query: 'anything', topK: 999 })
      .expect(400);
  });
});
