# DevPilot auf Raspberry Pi OS ARM64

## Basisbetrieb

Auf dem Raspberry Pi im DevPilot-Checkout ausführen. Docker und Tailscale werden als bestehende Dienste genutzt. Den tatsächlichen MagicDNS-Namen einsetzen und vor Änderungen `tailscale serve status` prüfen.

Das Datenverzeichnis und die Passwortdatei außerhalb des Checkouts anlegen. Die Passwortdatei enthält ein eigenes Passwort mit mindestens 16 Zeichen und soll nur dem Benutzer des Dienstes lesbar sein.

```sh
export DEVPILOT_DATA_DIR="$HOME/.local/share/devpilot"
export DEVPILOT_ADMIN_PASSWORD_FILE="$HOME/.config/devpilot/admin-password"
export DEVPILOT_SERVICE_UID="$(id -u)"
export DEVPILOT_SERVICE_GID="$(id -g)"
export DEVPILOT_PUBLIC_ORIGIN="https://DEIN-PI.DEIN-TAILNET.ts.net"
export DEVPILOT_PREVIEW_ORIGIN="$DEVPILOT_PUBLIC_ORIGIN:8443"
docker compose -f infrastructure/docker/compose.yml up -d --build --wait
```

Die Ports 7180 und 7181 werden nur auf Loopback veröffentlicht. Tailscale Serve terminiert HTTPS und leitet innerhalb des Tailnets weiter.

```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:7180
sudo tailscale serve --bg --https=8443 http://127.0.0.1:7181
```

Bei belegten Serve-Ports die vorhandene Konfiguration beibehalten und einen verfügbaren Port samt Origin wählen. Für die statische Vorschau muss im Projekt `dist/index.html` oder `public/index.html` liegen. Assets sollten relativ referenziert sein. Anmeldesitzungen enden bei einem Backend-Neustart. Die SQLite-Daten und Projektdateien bleiben im Datenverzeichnis.

Dieser Basisbetrieb enthält noch keinen für Codex provisionierten Docker-Zugang. Agenten benötigen zusätzlich den internen Modell-Gateway und eine dafür konfigurierte Docker-Laufzeit.
