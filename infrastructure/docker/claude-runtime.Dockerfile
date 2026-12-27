FROM devpilot-project:local
USER root
RUN npm install --global @anthropic-ai/claude-code@2.1.358 --no-audit --no-fund \
    && npm cache clean --force
USER node
