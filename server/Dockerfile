# NdalamaHub API image. Coolify builds this with base directory /server.
# Runs as the image's built-in non-root `node` user (uid 1000).
# Secrets are never copied in: Coolify injects them as runtime env vars,
# and .dockerignore excludes every .env file.

# ---- deps: production dependencies only ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.12.1 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

# ---- runner: what ships ----
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    COREPACK_HOME=/usr/local/share/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# pnpm stays available so the runbook's `pnpm job:*` commands work in the
# container terminal. Installed as root into a shared path the node user can read.
RUN corepack enable && corepack prepare pnpm@10.12.1 --activate \
    && chmod -R a+rX /usr/local/share/corepack

# Files stay owned by root: the app only reads them, so the node user
# cannot modify the code it runs.
COPY --from=deps /app/node_modules ./node_modules
COPY . .

USER node
EXPOSE 5000
CMD ["node", "server.js"]
