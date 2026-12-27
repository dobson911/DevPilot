FROM devpilot-project:local
USER root
RUN npm install --global @openai/codex@0.180.0 --no-audit --no-fund \
    && npm cache clean --force
USER node
