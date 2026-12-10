FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5

WORKDIR /workspace/frontend

ARG DEV_UID=1000
ARG DEV_GID=1000

ENV HOME=/home/coglatas-dev \
    NPM_CONFIG_CACHE=/home/coglatas-dev/.npm \
    CHOKIDAR_USEPOLLING=true \
    WATCHPACK_POLLING=true \
    NG_POLL_INTERVAL=2000 \
    NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ \
    NPM_CONFIG_STRICT_ALLOW_SCRIPTS=true \
    NPM_CONFIG_ALLOW_GIT=none \
    NPM_CONFIG_ALLOW_REMOTE=none \
    NPM_CONFIG_PREFER_OFFLINE=false \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false

EXPOSE 4200

RUN test "$DEV_UID" -gt 0 && test "$DEV_GID" -gt 0 \
    && install -d -m 0750 -o "$DEV_UID" -g "$DEV_GID" \
         /home/coglatas-dev /home/coglatas-dev/.npm /workspace/frontend/node_modules \
    && for directory in /home/coglatas-dev/.npm /workspace/frontend/node_modules; do \
         install -m 0600 -o "$DEV_UID" -g "$DEV_GID" /dev/null "$directory/.coglatas-volume-owner" || exit 1; \
       done
USER ${DEV_UID}:${DEV_GID}

CMD for directory in /workspace/frontend /home/coglatas-dev/.npm /workspace/frontend/node_modules; do \
      test -w "$directory" || { echo "Development path is not writable by the configured non-root identity: $directory" >&2; exit 1; }; \
    done \
    && if [ ! -x node_modules/.bin/ng ]; then \
      npm ci \
        --prefer-online \
        --strict-allow-scripts \
        --allow-git=none \
        --allow-remote=none \
        --no-audit \
        --no-fund; \
    fi \
    && printf '%s\n' \
      '{' \
      '  "/api": {' \
      '    "target": "http://backend:8080",' \
      '    "secure": false,' \
      '    "changeOrigin": false' \
      '  },' \
      '  "/health": {' \
      '    "target": "http://backend:8080",' \
      '    "secure": false,' \
      '    "changeOrigin": false' \
      '  },' \
      '  "/healthz": {' \
      '    "target": "http://backend:8080",' \
      '    "secure": false,' \
      '    "changeOrigin": false' \
      '  }' \
      '}' > /tmp/proxy.docker.conf.json \
    && npm run ng -- serve --host 0.0.0.0 --port 4200 --poll "${NG_POLL_INTERVAL}" --proxy-config /tmp/proxy.docker.conf.json
