FROM node:22.23.1-bookworm-slim AS dependencies
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN npm install --global pnpm@10.34.10
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY packages/domain packages/domain

FROM dependencies AS api
COPY apps/api apps/api
WORKDIR /app/apps/api
ENV NODE_ENV=production HOST=0.0.0.0
USER node
EXPOSE 4000
CMD ["node","src/server.ts"]

FROM dependencies AS web
ENV API_URL=http://api:4000
COPY apps/web apps/web
RUN pnpm --filter @carteira/web build && chown -R node:node apps/web/.next
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["pnpm","--filter","@carteira/web","start"]
