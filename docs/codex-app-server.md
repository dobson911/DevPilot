# Codex App Server

`DEVPILOT_CODEX_WORKER` selects the opt-in stdio integration. Set it to the absolute path of a managed worker launcher. The launcher receives the DevPilot workspace ID as its only argument. It must start the pinned Codex 0.180.0 App Server with stdio, keep a persistent Codex state directory and enforce the worker identity, network boundary and gateway configuration. The backend sets the working directory to the selected workspace. The launcher and its configuration must be managed outside project workspaces.

The adapter uses the existing run and event routes. DevPilot records the Codex thread ID per conversation and workspace in the run store. The first turn can seed a fresh thread with existing chat history. Later turns resume that thread. A broken transport fails the run and never resends its prompt automatically. The adapter sends a scoped interrupt when there is an active turn.

This slice denies server-side approval requests. Custom project write-directory rules fail closed on this launcher path until the worker supports those limits. Deployment of the launcher and live acceptance on the Raspberry Pi are pending.

Protocol reference: https://developers.openai.com/codex/app-server/
