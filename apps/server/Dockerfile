# One image for the API, the workers and the migration job. Build from the repository root.
FROM node:26-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY tests/package.json tests/

FROM base AS build
RUN npm ci --workspace @seat-booking/contracts --workspace @seat-booking/server --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/server apps/server
RUN npm run build --workspace @seat-booking/contracts \
 && npm run build --workspace @seat-booking/server

FROM base AS dependencies
RUN npm ci --omit=dev --workspace @seat-booking/contracts --workspace @seat-booking/server

FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app/apps/server
COPY --from=dependencies /app/node_modules /app/node_modules
COPY --from=build /app/packages/contracts/package.json /app/packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist /app/packages/contracts/dist
COPY --from=build /app/apps/server/package.json ./
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/apps/server/migrations ./migrations
COPY apps/server/worker-health.sh ./
USER node
CMD ["node", "--enable-source-maps", "dist/main.api.js"]
