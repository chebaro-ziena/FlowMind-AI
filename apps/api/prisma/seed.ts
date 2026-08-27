import { PrismaClient } from '@prisma/client';
import { ROLE_NAMES, ROLE_PERMISSIONS } from '../src/common/permissions';

const prisma = new PrismaClient();

/**
 * Seeds the RBAC foundation: one Permission row per permission key, and one
 * Role row per role name, connected per ROLE_PERMISSIONS. No organizations
 * or users are created.
 */
async function main() {
  const allPermissionKeys = Array.from(
    new Set(Object.values(ROLE_PERMISSIONS).flat()),
  );

  await Promise.all(
    allPermissionKeys.map((key) =>
      prisma.permission.upsert({ where: { key }, update: {}, create: { key } }),
    ),
  );

  for (const roleName of ROLE_NAMES) {
    const permissionKeys = ROLE_PERMISSIONS[roleName];
    await prisma.role.upsert({
      where: { name: roleName },
      update: {
        permissions: { set: permissionKeys.map((key) => ({ key })) },
      },
      create: {
        name: roleName,
        permissions: { connect: permissionKeys.map((key) => ({ key })) },
      },
    });
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
