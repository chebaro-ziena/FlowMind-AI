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

describe('Document processing (e2e)', () => {
  let app: INestApplication;
  let workerModuleRef: TestingModule;
  let prisma: PrismaService;
  let documentProcessor: DocumentProcessorService;
  const runId = Date.now();
  const email = `docs-processing-e2e-${runId}@example.com`;
  const password = 'password123';

  let token: string;
  let orgId: string;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    prisma = moduleRef.get(PrismaService);

    // A worker process consumes jobs from Redis in real deployments; here we
    // get the same DocumentProcessorService the standalone worker uses and
    // invoke it directly to simulate that consumption deterministically,
    // without depending on background job timing in a test.
    workerModuleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, ProcessingModule],
    })
      // Real embedding calls are out of scope for Phase 6 processing tests
      // and must not depend on a live OpenAI key — use the deterministic
      // fake provider, sized to match the pgvector(1536) column.
      .overrideProvider(EMBEDDING_PROVIDER)
      .useValue(new FakeEmbeddingProvider(1536))
      .compile();
    documentProcessor = workerModuleRef.get(DocumentProcessorService);

    await request(app.getHttpServer()).post('/auth/register').send({ email, password }).expect(201);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    token = loginRes.body.accessToken;

    const orgRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Processing E2E Org ${runId}` })
      .expect(201);
    orgId = orgRes.body.id;
  });

  afterAll(async () => {
    await prisma.documentChunk.deleteMany({ where: { document: { organizationId: orgId } } });
    await prisma.document.deleteMany({ where: { organizationId: orgId } });
    await prisma.membership.deleteMany({ where: { organizationId: orgId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.refreshToken.deleteMany({ where: { user: { email } } });
    await prisma.user.deleteMany({ where: { email } });
    await fs.rm(`storage/${orgId}`, { recursive: true, force: true });
    await app.close();
    await workerModuleRef.close();
  });

  it('uploads without waiting for processing, then reaches READY once the worker runs the pipeline', async () => {
    const uploadStartedAt = Date.now();
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .attach(
        'file',
        Buffer.from('This is meaningful document content used to verify processing end to end.'),
        { filename: 'processing-target.txt', contentType: 'text/plain' },
      )
      .expect(201);
    const uploadDurationMs = Date.now() - uploadStartedAt;
    const documentId = uploadRes.body.id;

    // The upload response itself must not have run extraction/chunking.
    expect(uploadRes.body.status).toBe('UPLOADED');
    expect(uploadDurationMs).toBeLessThan(2000);

    const noChunksYet = await prisma.documentChunk.findMany({ where: { documentId } });
    expect(noChunksYet).toHaveLength(0);

    // Simulate the worker picking the job up off the queue.
    await documentProcessor.processDocument({ documentId, organizationId: orgId });

    const readyRes = await request(app.getHttpServer())
      .get(`/organizations/${orgId}/documents/${documentId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(readyRes.body.status).toBe('READY');

    const chunks = await prisma.documentChunk.findMany({
      where: { documentId },
      orderBy: { chunkIndex: 'asc' },
    });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i));
    expect(chunks.map((c) => c.content).join('')).toContain('meaningful document content');
  });

  it('marks a document FAILED when it contains no extractable text', async () => {
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('   \n\n\t  '), {
        filename: 'empty.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    const documentId = uploadRes.body.id;

    await documentProcessor.processDocument({ documentId, organizationId: orgId });

    const failedRes = await request(app.getHttpServer())
      .get(`/organizations/${orgId}/documents/${documentId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(failedRes.body.status).toBe('FAILED');
    expect(failedRes.body.processingError).toBeTruthy();

    const chunks = await prisma.documentChunk.findMany({ where: { documentId } });
    expect(chunks).toHaveLength(0);
  });

  it('does not duplicate chunks when the same document is processed twice (retry safety)', async () => {
    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('Retry safety content that produces at least one chunk.'), {
        filename: 'retry-target.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    const documentId = uploadRes.body.id;

    await documentProcessor.processDocument({ documentId, organizationId: orgId });
    const firstRunChunks = await prisma.documentChunk.findMany({ where: { documentId } });

    // Force a reprocess by resetting status, simulating a retried job.
    await prisma.document.update({ where: { id: documentId }, data: { status: 'UPLOADED' } });
    await documentProcessor.processDocument({ documentId, organizationId: orgId });
    const secondRunChunks = await prisma.documentChunk.findMany({ where: { documentId } });

    expect(secondRunChunks).toHaveLength(firstRunChunks.length);
  });

  it('does not process a document belonging to a different organization (tenant isolation)', async () => {
    const otherOrgRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `Processing E2E Other Org ${runId}` })
      .expect(201);
    const otherOrgId = otherOrgRes.body.id;

    const uploadRes = await request(app.getHttpServer())
      .post(`/organizations/${orgId}/documents`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('Belongs to org A only.'), {
        filename: 'org-a-only.txt',
        contentType: 'text/plain',
      })
      .expect(201);
    const documentId = uploadRes.body.id;

    // A manipulated/mismatched job payload must not process org A's document.
    await documentProcessor.processDocument({ documentId, organizationId: otherOrgId });

    const stillUploaded = await prisma.document.findUnique({ where: { id: documentId } });
    expect(stillUploaded?.status).toBe('UPLOADED');

    await prisma.organization.delete({ where: { id: otherOrgId } });
  });
});
