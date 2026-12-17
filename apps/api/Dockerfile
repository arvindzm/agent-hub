FROM node:24-alpine AS base
WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/mausbot-client/package.json packages/mausbot-client/
COPY apps/api/package.json apps/api/

RUN npm ci --workspace=@agent-hub/shared --workspace=@agent-hub/mausbot-client --workspace=@agent-hub/api --include-workspace-root

COPY packages/shared packages/shared
COPY packages/mausbot-client packages/mausbot-client
COPY apps/api apps/api

RUN npm run build --workspace=@agent-hub/shared \
 && npm run build --workspace=@agent-hub/mausbot-client \
 && npm run build --workspace=@agent-hub/api

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ARG OPENMAUSBOT_CLI_URL=https://github.com/milind-soni/OpenMausBot/releases/download/v0.1.209/openmausbot-0.1.209.tgz
RUN npm install -g --no-audit --no-fund "${OPENMAUSBOT_CLI_URL}"
USER node

COPY --from=base --chown=node:node /app/node_modules ./node_modules
COPY --from=base --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=base --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=base --chown=node:node /app/packages/mausbot-client/dist ./packages/mausbot-client/dist
COPY --from=base --chown=node:node /app/packages/mausbot-client/package.json ./packages/mausbot-client/package.json
COPY --from=base --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=base --chown=node:node /app/apps/api/package.json ./apps/api/package.json

EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]
