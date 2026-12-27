FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN npm ci
COPY tsconfig.base ./
COPY apps/backend/tsconfig.json apps/backend/
COPY apps/backend/src apps/backend/src
COPY apps/frontend apps/frontend
RUN npm run build

FROM node:24-bookworm-slim AS backend
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN npm ci --omit=dev --workspace @devpilot/backend
COPY --from=build /app/apps/backend/dist apps/backend/dist
USER node
CMD ["node", "apps/backend/dist/server.js"]

FROM docker:29-cli AS docker-cli
FROM backend AS backend-docker
USER root
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

FROM nginx:stable-alpine AS frontend
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/frontend/dist /usr/share/nginx/html
