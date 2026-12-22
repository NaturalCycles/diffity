# Build from the repository root: docker build -t diffity .

FROM node:26-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN npm install --global pnpm@12.3.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
# The commit being built, which the server's version names; the deploy passes it.
ARG DIFFITY_COMMIT=""
RUN pnpm build

# The UI and src/shared are bundled into dist; only the production dependencies are installed.
FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM node:26-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --home-dir /data --shell /usr/sbin/nologin diffity \
  && mkdir -p /data \
  && chown diffity:diffity /data
COPY --from=prod-deps /app/node_modules /app/node_modules
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/dist /app/dist
WORKDIR /app
ENV NODE_ENV=production \
  DIFFITY_DATA_DIR=/data \
  DIFFITY_BIND=0.0.0.0 \
  PORT=5390
USER diffity
EXPOSE 5390
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 5390) + '/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
