# syntax=docker/dockerfile:1.6

# ----- Stage 1: deps (install all deps for build) -----
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# ----- Stage 2: build (TypeScript -> dist) -----
FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ----- Stage 3: prod-deps (omit dev deps) -----
FROM node:20-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

# ----- Stage 4: runtime (lean image) -----
FROM node:20-alpine AS runtime
WORKDIR /app

# Run as the built-in non-root user.
ENV NODE_ENV=production \
    PORT=8787

# curl is needed for HEALTHCHECK; tini is a tiny init for clean signal handling.
RUN apk add --no-cache curl tini

# Copy compiled output and prod-only deps.
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./

# Drop privileges.
USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://localhost:8787/health || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["npm", "run", "start"]
