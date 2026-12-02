# E-shop image: the API (admin, storefront, warehouse integration) and the web pages
# (shop-web: /admin and the storefront).
# Build from the repository root:  docker build -f shop/Dockerfile -t warehouse-shop:dev .
# Multi-architecture (what the release does): docker buildx build --platform linux/amd64,linux/arm64 ...
# The JavaScript build runs once, on the build machine; the production dependencies are installed
# for the target platform (sharp's image library is a binary per platform).
# The image contains no secrets; configuration comes from the environment (shop/.env.example).
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY server/package.json server/
COPY client/package.json client/
COPY shop/package.json shop/
COPY shop-web/package.json shop-web/
RUN npm ci --ignore-scripts
COPY shop shop
COPY shop-web shop-web
RUN npm run build -w shop-web && npm run build -w shop

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY server/package.json server/
COPY client/package.json client/
COPY shop/package.json shop/
COPY shop-web/package.json shop-web/
RUN npm ci --omit=dev --ignore-scripts -w shop \
  && find node_modules/@electric-sql/pglite/dist \( -name '*.map' -o \( -name '*.tar.gz' ! -name citext.tar.gz ! -name pg_trgm.tar.gz \) \) -delete

FROM node:22-bookworm-slim
ENV NODE_ENV=production SHOP_PORT=4100 SHOP_TRUST_PROXY=1 SHOP_BACKUP_DIR=/data/backups
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/shop/package.json ./shop/package.json
COPY --from=build /app/shop/dist ./shop/dist
COPY --from=build /app/shop-web/dist ./shop-web/dist
# Daily backups (lib/backup.ts) go to /data/backups: mount a volume there.
RUN mkdir -p /data/backups && chown -R node:node /data
VOLUME ["/data"]
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.SHOP_PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "shop/dist/index.js"]
