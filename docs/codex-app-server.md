# Codex App Server

`DEVPILOT_CODEX_WORKER` selects the opt-in stdio integration. Set it to the absolute path of a managed worker launcher. The launcher receives the DevPilot workspace ID as its only argument. It must start the pinned Codex 0.180.0 App Server with stdio, keep a persistent Codex state directory and enforce the worker identity, network boundary and gateway configuration. The backend sets the working directory to the selected workspace. The launcher and its configuration must be managed outside project workspaces.

The adapter uses the existing run and event routes. DevPilot records the Codex thread ID per conversation and workspace in the run store. The first turn can seed a fresh thread with existing chat history. Later turns resume that thread. A broken transport fails the run and never resends its prompt automatically. The adapter sends a scoped interrupt when there is an active turn.

The mobile run view can approve a single in-scope command. The request expires after 60 seconds and is scoped to the active project, run, thread, turn and workspace. Requests for additional permissions, network policy or file grants are denied. Custom project write-directory rules fail closed on this launcher path until the worker supports those limits. The native worker has passed live comparison-stack tests on Raspberry Pi ARM64, including a real ChatGPT subscription write, a resumed thread, forced worker exit, automatic startup after a host reboot and a GitHub issue run. The existing production stack uses its previous configuration.

## Native worker on Raspberry Pi

Add `compose.codex-native.yml` last to the comparison stack's existing Compose arguments. Set `DEVPILOT_NATIVE_SOCKET_DIR` to the host directory containing `worker.sock` and `DEVPILOT_NATIVE_LAUNCHER` to the executable `codex-native-launcher.mjs` on the Pi. Keep both paths visible to the rootless Docker daemon. On the tested Pi, a directory under the comparison checkout's parent was visible, while the host's `/run` path was not. The socket directory and launcher are mounted read-only in the backend.

The host process uses `codex-native-host.py`. Configure a dedicated socket directory, the comparison stack's canonical `data/projects` path and a persistent state directory outside project workspaces. Pass the host UID of the rootless backend as `--peer-uid` and the mapped project UID/GID as `--uid` and `--gid`. Determine these values on the target Pi. In the verified setup they were 1000 and 100999:100999 respectively. Install the pinned ARM64 Codex executable and its matching `codex-code-mode-host` helper outside project workspaces. The helper is required for the tested write workflow.

The host supervisor starts transient systemd workers. Its managed config points Codex at a loopback relay in a dedicated network namespace, and the relay connects to the existing comparison stack's ChatGPT subscription gateway. Start the private network first, wait for the relay's `/v1/models` health check, then start the host supervisor. Keep the provider credential in the gateway. The worker receives a local marker and the namespace has only loopback. The tested startup uses three ordered systemd services for these components. The repository installer packages the same service layout for a named comparison instance.

Run the following on the Raspberry Pi from the DevPilot checkout, as the account that owns rootless Docker. Substitute the Compose project, canonical projects directory and mapped host IDs observed on that Pi. The existing Compose stack must already be running with the ChatGPT subscription gateway. The installer uses the pinned local `devpilot-codex:local` image and checks the gateway model setting. It does not read or copy the subscription credentials.

```bash
bash infrastructure/raspberry-pi/install-native-worker.sh --check \
  compare-worker devpilot-2compare "$DEVPILOT_DATA_DIR/projects" 100999 100999

bash infrastructure/raspberry-pi/install-native-worker.sh --install \
  compare-worker devpilot-2compare "$DEVPILOT_DATA_DIR/projects" 100999 100999
```

The check validates the running Compose services, the Docker UID/GID mapping, the ARM64 binaries and the generated units. Installation requires `sudo` and creates a new instance in `/var/lib/devpilot-native/compare-worker`. It refuses to overwrite an existing instance. Apply the two environment exports printed by the installer, then append `infrastructure/docker/compose.codex-native.yml` to the comparison instance's existing Compose file list. Recreate only that backend with `docker compose up -d --no-deps --wait backend` using the same project name and environment. The Compose overlay connects the backend to the worker. Installation alone leaves existing Compose services running as before.

Check startup on the Raspberry Pi with the instance's actual name:

```bash
systemctl is-enabled devpilot-native-compare-worker-host.service
systemctl is-active devpilot-native-compare-worker-{net,gateway,host}.service
journalctl -u devpilot-native-compare-worker-host.service -b --no-pager -n 25
```

For rollback, recreate the comparison backend without the native overlay first. Then run the following on the Raspberry Pi:

```bash
sudo systemctl disable --now devpilot-native-compare-worker-host.service
sudo systemctl stop devpilot-native-compare-worker-{gateway,net}.service
```

On the Raspberry Pi, verify an authenticated comparison run after startup, check that it uses a separate worktree, and repeat a run in the same session to exercise persisted state. Inspect the worker and gateway units after reboot. To roll back the comparison backend, recreate it with the original Compose file list. Then stop the comparison-only host, relay and namespace services. Project data and the Codex state directory can be retained for a later reactivation.

Protocol reference: https://developers.openai.com/codex/app-server/
