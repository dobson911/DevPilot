FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update \
    && apt-get install -y --no-install-recommends git python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*
COPY git-operations.mjs preview-tunnel.mjs /usr/local/lib/devpilot/
USER node
WORKDIR /workspace
