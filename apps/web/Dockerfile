FROM node:20-alpine
WORKDIR /repo

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY apps/web/package.json apps/web/package.json

RUN pnpm install --frozen-lockfile --filter web...

COPY apps/web apps/web
COPY tsconfig.base.json tsconfig.base.json

WORKDIR /repo/apps/web
EXPOSE 3000
CMD ["pnpm", "dev"]
