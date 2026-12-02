# Excalidraw (https://github.com/excalidraw/excalidraw, MIT) — self-hosted image.
# Build context: the pinned upstream checkout (source.commit in application.json).
# The upstream Dockerfile needs BuildKit (--mount, BUILDPLATFORM); the classic
# builder on CT113 does not have it, hence this equivalent recipe.
FROM node:24-bookworm-slim AS build
WORKDIR /opt/node_app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NODE_OPTIONS=--max-old-space-size=4096
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --config.fetch-timeout=600000
ARG NODE_ENV=production
# No Sentry, no tracking (VITE_APP_ENABLE_TRACKING=false in .env.production).
RUN pnpm build:app:docker
# Self-hosted for real: fonts from this origin instead of excalidraw's CDN or
# esm.sh, and no third-party analytics script (the build already omits
# Sentry/tracking). The UI font Assistant is not copied by the build.
RUN cp -r packages/excalidraw/fonts/Assistant excalidraw-app/build/fonts/ && node -e ' \
  const fs = require("fs"), path = require("path"), dir = "excalidraw-app/build"; \
  const cdns = ["https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/", "https://esm.sh/@excalidraw/excalidraw/dist/prod/"]; \
  const files = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]); \
  for (const f of files(dir).filter(f => /\.(html|css|js)$/.test(f))) { \
    let s = fs.readFileSync(f, "utf8"), t = cdns.reduce((t, cdn) => t.split(cdn).join("/"), s); \
    if (f.endsWith(".html")) t = t.replace(/<script>(?:(?!<\/script>)[\s\S])*simpleanalyticscdn[\s\S]*?<\/script>/g, ""); \
    if (t !== s) fs.writeFileSync(f, t); } \
  const left = files(dir).filter(f => /\.(html|css|js)$/.test(f) && /digitaloceanspaces|esm\.sh\/@excalidraw|simpleanalyticscdn/.test(fs.readFileSync(f, "utf8"))); \
  if (left.length) { console.error("external assets left:", left); process.exit(1); }'

FROM nginx:stable-alpine-slim
COPY --from=build /opt/node_app/excalidraw-app/build /usr/share/nginx/html
# The checkout may come from a restrictive umask; nginx must read every file.
RUN chmod -R a+rX /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1/ || exit 1
