# OpenBot server, with computer-agent binaries for every platform served at /download.
#   docker build -t openbot .
#   docker run -p 8080:8080 -v openbot-data:/data -e ANTHROPIC_API_KEY=... openbot

# The agent binaries are cross-compiled once, on the build machine's own platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.3.11 AS agents
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
# The agent reads which browser it may fetch from the lock file at the top (own-browser.ts).
COPY tsconfig.json browser-runtime.lock.json ./
COPY src src
COPY scripts scripts
RUN bun scripts/build-computer.ts

FROM oven/bun:1.3.11 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.3.11-slim
WORKDIR /app
ENV NODE_ENV=production \
    OPENBOT_DATA=/data \
    OPENBOT_PORT=8080 \
    OPENBOT_DIST=/app/dist
COPY --from=deps /app/node_modules node_modules
COPY --from=agents /app/dist dist
COPY package.json bun.lock tsconfig.json ./
COPY src src
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD bun -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "src/server/main.ts", "serve"]
