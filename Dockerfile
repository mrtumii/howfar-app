# Howfar API server (also serves the website at / and the web app at /app/). No npm dependencies. Built by .github/workflows/api-image.yml.
FROM node:22-alpine
WORKDIR /srv
COPY package.json ./
COPY server ./server
COPY web ./web
COPY site ./site
COPY staff ./staff
ENV NODE_ENV=production PORT=8080 HOWFAR_DB=/data/howfar.db
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/v1/health || exit 1
CMD ["node", "--no-warnings", "server/index.js"]
