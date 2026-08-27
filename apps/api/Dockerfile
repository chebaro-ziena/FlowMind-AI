FROM node:20-alpine
WORKDIR /repo

RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY apps/api/package.json apps/api/package.json

RUN pnpm install --frozen-lockfile --filter api...

COPY apps/api apps/api
COPY tsconfig.base.json tsconfig.base.json

WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["pnpm", "dev"]
