FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN corepack enable && pnpm install --filter @atlasai/api... --frozen-lockfile=false

FROM deps AS build
COPY . .
RUN corepack enable && pnpm --filter @atlasai/contracts build && pnpm --filter @atlasai/api build

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
RUN corepack enable && pnpm install --prod --filter @atlasai/api --frozen-lockfile=false
EXPOSE 8787
CMD ["node", "apps/api/dist/index.js"]
