# Service du module « YouTube » : yt-dlp + ffmpeg derrière une petite API (server.cjs).
FROM node:24-alpine
RUN apk add --no-cache ffmpeg python3 tini && mkdir /opt/yt-dlp && chown node:node /opt/yt-dlp
USER node
# Dans un environnement appartenant à « node » : server.cjs y met yt-dlp à jour chaque jour.
RUN python3 -m venv /opt/yt-dlp && /opt/yt-dlp/bin/pip install --no-cache-dir "yt-dlp[default]"
ENV PATH=/opt/yt-dlp/bin:$PATH NODE_ENV=production
COPY --chown=node:node deploy/youtube/server.cjs /app/server.cjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD wget -qO /dev/null http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/server.cjs"]
