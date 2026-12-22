FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY frontend/ ./frontend/
RUN npm --prefix frontend ci && npm --prefix frontend run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships the glibc binding. Skip npm's implicit node-gyp
# rebuild on slim and verify the packaged binary before shipping it.
RUN npm ci --omit=dev --ignore-scripts \
    && node -e "const Database = require('better-sqlite3'); new Database(':memory:').close()" \
    && npm cache clean --force
COPY server.js ./
COPY lib/ ./lib/
COPY --from=builder /app/frontend/dist/ ./frontend/dist/
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production PORT=3000 FLOWX_DB_PATH=/data/flowx.db
USER node
EXPOSE 3000
CMD ["node", "server.js"]
