# Image SearXNG officielle, épinglée par empreinte ; réglages intégrés à l'image (pas de volume).
FROM searxng/searxng@sha256:a20a461d9fc6b6ac3715291d8aa2b180ba0ce479a0663cbe068a5ee95e77f7b9
COPY deploy/searxng/settings.yml /etc/searxng/settings.yml
# Clé de session aléatoire à chaque démarrage : rien à garder, rien dans Git.
ENTRYPOINT ["sh", "-c", "export SEARXNG_SECRET=\"$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n')\"; exec /usr/local/searxng/entrypoint.sh"]
