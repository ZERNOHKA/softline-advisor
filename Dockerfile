FROM node:24.12.0-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY apps/ ./apps/
COPY packages/ ./packages/
COPY scripts/ ./scripts/
COPY tests/ ./tests/
COPY migrations/ ./migrations/
RUN npm run build \
    && python3 scripts/demo_catalog.py \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24.12.0-bookworm-slim
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules/
COPY --from=build /app/dist/apps/api ./dist/apps/api/
COPY --from=build /app/dist/packages ./dist/packages/
COPY --from=build /app/dist/web ./dist/web/
COPY --from=build /app/data/processed/demo/catalog.sqlite ./data/processed/demo/catalog.sqlite
ENV NODE_ENV=production DEMO_PUBLIC=true HOST=0.0.0.0 PORT=3000 \
    QUOTE_PDF_FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
EXPOSE 3000
USER node
CMD ["node", "dist/apps/api/main.js"]
