import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { promises as fs } from 'fs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

jest.setTimeout(30000);

describe('Documents (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const runId = Date.now();

  const emails = {
    orgAAdmin: `docs-e2e-org-a-admin-${runId}@example.com`,
    orgAViewer: `docs-e2e-org-a-viewer-${runId}@example.com`,
    orgBAdmin: `docs-e2e-org-b-admin-${runId}@example.com`,
  };
  const password = 'password123';

  let orgAAdminToken: string;
  let orgAViewerToken: string;
  let orgBAdminToken: string;
  let orgAId: string;
  let orgBId: string;

  const registerAndLogin = async (email: string): Promise<{ token: string; userId: string }> => {
    const registerRes = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password, name: 'E2E User' })
      .expect(201);
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return { token: loginRes.body.accessToken, userId: registerRes.body.user.id };
  };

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

    const orgAAdmin = await registerAndLogin(emails.orgAAdmin);
    orgAAdminToken = orgAAdmin.token;
    const orgAViewer = await registerAndLogin(emails.orgAViewer);
    orgAViewerToken = orgAViewer.token;
    const orgBAdmin = await registerAndLogin(emails.orgBAdmin);
    orgBAdminToken = orgBAdmin.token;

    const orgARes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ name: `Docs E2E Org A ${runId}` })
      .expect(201);
    orgAId = orgARes.body.id;

    const orgBRes = await request(app.getHttpServer())
      .post('/organizations')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .send({ name: `Docs E2E Org B ${runId}` })
      .expect(201);
    orgBId = orgBRes.body.id;

    // Add the viewer as a VIEWER member of org A directly (no invite endpoint exists yet).
    const viewerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'VIEWER' } });
    await prisma.membership.create({
      data: { userId: orgAViewer.userId, organizationId: orgAId, roleId: viewerRole.id },
    });
  });

  afterAll(async () => {
    const allEmails = Object.values(emails);
    await prisma.document.deleteMany({
      where: { organization: { id: { in: [orgAId, orgBId] } } },
    });
    await prisma.membership.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await prisma.refreshToken.deleteMany({ where: { user: { email: { in: allEmails } } } });
    await prisma.user.deleteMany({ where: { email: { in: allEmails } } });
    await fs.rm(`storage/${orgAId}`, { recursive: true, force: true });
    await fs.rm(`storage/${orgBId}`, { recursive: true, force: true });
    await app.close();
  });

  describe('upload', () => {
    it('uploads a valid PDF', async () => {
      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('%PDF-1.4 fake pdf body'), {
          filename: 'report.pdf',
          contentType: 'application/pdf',
        })
        .expect(201);

      expect(res.body.originalFilename).toBe('report.pdf');
      expect(res.body.status).toBe('UPLOADED');
      expect(res.body.organizationId).toBe(orgAId);
      expect(res.body).not.toHaveProperty('storageKey');
    });

    it('uploads a valid DOCX', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]), {
          filename: 'report.docx',
          contentType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        })
        .expect(201);
    });

    it('uploads a valid TXT', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('plain text content'), {
          filename: 'notes.txt',
          contentType: 'text/plain',
        })
        .expect(201);
    });

    it('rejects an unsupported file type', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from([0x4d, 0x5a]), {
          filename: 'malware.exe',
          contentType: 'application/octet-stream',
        })
        .expect(415);
    });

    it('rejects a missing file', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .expect(400);
    });

    it('rejects upload to a non-existent organization id', async () => {
      await request(app.getHttpServer())
        .post('/organizations/00000000-0000-4000-8000-000000000000/documents')
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' })
        .expect(403);
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .attach('file', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' })
        .expect(401);
    });

    it('rejects a user from another organization uploading into this one (tenant isolation)', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgBAdminToken}`)
        .attach('file', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' })
        .expect(403);
    });

    it('rejects a member without document:create permission (RBAC)', async () => {
      await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAViewerToken}`)
        .attach('file', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' })
        .expect(403);
    });
  });

  describe('list / get / download', () => {
    let documentId: string;

    beforeAll(async () => {
      const res = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('%PDF-1.4 listing target'), {
          filename: 'listing-target.pdf',
          contentType: 'application/pdf',
        })
        .expect(201);
      documentId = res.body.id;
    });

    it('lists only documents belonging to the requested organization', async () => {
      const res = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.some((doc: { id: string }) => doc.id === documentId)).toBe(true);
      for (const doc of res.body) {
        expect(doc.organizationId).toBe(orgAId);
      }
    });

    it('rejects a user from another organization listing this organization\'s documents', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgBAdminToken}`)
        .expect(403);
    });

    it('retrieves a single document by id', async () => {
      const res = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .expect(200);
      expect(res.body.id).toBe(documentId);
    });

    it('rejects cross-tenant document retrieval even with a valid document id', async () => {
      await request(app.getHttpServer())
        .get(`/organizations/${orgBId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgBAdminToken}`)
        .expect(404);
    });

    it('downloads the stored file content', async () => {
      const res = await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/documents/${documentId}/download`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .buffer()
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect((res.body as Buffer).toString('utf8')).toBe('%PDF-1.4 listing target');
    });
  });

  describe('delete', () => {
    it('deletes a document (database record and stored file)', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('to be deleted'), {
          filename: 'delete-me.txt',
          contentType: 'text/plain',
        })
        .expect(201);
      const documentId = uploadRes.body.id;

      await request(app.getHttpServer())
        .delete(`/organizations/${orgAId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .expect(204);

      await request(app.getHttpServer())
        .get(`/organizations/${orgAId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .expect(404);

      const stillInDb = await prisma.document.findUnique({ where: { id: documentId } });
      expect(stillInDb).toBeNull();
    });

    it('rejects a user from another organization deleting this document (tenant isolation)', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('keep me'), {
          filename: 'keep-me.txt',
          contentType: 'text/plain',
        })
        .expect(201);
      const documentId = uploadRes.body.id;

      // Org B admin is a real member of org B with delete permission, but the
      // document is scoped to org A: it 404s rather than deletes, since the
      // lookup is always (organizationId + documentId) together.
      await request(app.getHttpServer())
        .delete(`/organizations/${orgBId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgBAdminToken}`)
        .expect(404);

      const stillInDb = await prisma.document.findUnique({ where: { id: documentId } });
      expect(stillInDb).not.toBeNull();
    });

    it('rejects a member without document:delete permission (RBAC)', async () => {
      const uploadRes = await request(app.getHttpServer())
        .post(`/organizations/${orgAId}/documents`)
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .attach('file', Buffer.from('viewer cannot delete me'), {
          filename: 'viewer-cannot-delete.txt',
          contentType: 'text/plain',
        })
        .expect(201);
      const documentId = uploadRes.body.id;

      await request(app.getHttpServer())
        .delete(`/organizations/${orgAId}/documents/${documentId}`)
        .set('Authorization', `Bearer ${orgAViewerToken}`)
        .expect(403);
    });
  });
});
