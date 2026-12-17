FROM node:20-bookworm-slim
COPY infra/packages.txt /tmp/veralo-packages.txt
RUN apt-get update && xargs -r apt-get install -y --no-install-recommends < /tmp/veralo-packages.txt \
    && rm -rf /var/lib/apt/lists/* /tmp/veralo-packages.txt
WORKDIR /app
COPY backend/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY --chown=node:node backend/ ./
RUN mkdir -p /tmp/veralo && chown -R node:node /app /tmp/veralo
ARG APP_VERSION=dev
LABEL org.opencontainers.image.version=$APP_VERSION
ENV NODE_ENV=production
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","src/server.js"]
