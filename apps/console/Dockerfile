FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/console/package.json apps/console/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN corepack enable && pnpm install --filter @atlasai/console... --frozen-lockfile=false

FROM deps AS build
COPY . .
ARG VITE_ATLAS_API_BASE_URL=/api
ENV VITE_ATLAS_API_BASE_URL=$VITE_ATLAS_API_BASE_URL
RUN corepack enable && pnpm --filter @atlasai/contracts build && pnpm --filter @atlasai/console build

FROM nginx:1.27-alpine AS runtime
COPY --from=build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
