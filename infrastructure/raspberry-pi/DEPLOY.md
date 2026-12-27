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

## Optionaler Codex-Betrieb

Den folgenden Schritt auf dem Raspberry Pi im DevPilot-Checkout mit einem separaten, als Rootless-Dienst betriebenen Docker-Daemon ausführen. Docker CLI und Compose müssen auf diesen Daemon zeigen. Der Pfad in DEVPILOT_ROOTLESS_SOCKET muss zu demselben Daemon gehören. DevPilot prüft, dass der Agenten-Daemon Rootless-Docker ist. Für diesen Modus ein separates, leeres Datenverzeichnis verwenden, bis die Eigentümer bestehender Arbeitsordner bewusst migriert wurden.

```sh
export DEVPILOT_ROOTLESS_SOCKET="$XDG_RUNTIME_DIR/docker.sock"
export DEVPILOT_OPENAI_API_KEY_FILE="$HOME/.config/devpilot/openai-api-key"
docker info --format '{{json .SecurityOptions}}'
docker build -f infrastructure/docker/project-runtime.Dockerfile -t devpilot-project:local infrastructure/docker
docker build -f infrastructure/docker/codex-runtime.Dockerfile -t devpilot-codex:local infrastructure/docker
docker compose -f infrastructure/docker/compose.yml -f infrastructure/docker/compose.codex.yml up -d --build --wait
```

Der vertrauenswürdige Backend-Dienst steuert den Rootless-Daemon. Projektcontainer erhalten nur ihren Projektordner und ein internes Netz zum Gateway. Der echte OpenAI-Schlüssel wird nur als Datei im Gateway eingebunden.

## Claude Code und verwaltete Zugangsdaten

Optional auf dem Raspberry Pi im DevPilot-Checkout das Claude-Image bauen und die Compose-Datei `compose.claude.yml` nach `compose.codex.yml` einbinden. Für dateibasierte Anmeldung `DEVPILOT_ANTHROPIC_API_KEY_FILE` auf eine externe, private Datei setzen.

```sh
docker build -f infrastructure/docker/claude-runtime.Dockerfile -t devpilot-claude:local infrastructure/docker
```

Für die Schlüsselverwaltung in der App zusätzlich `compose.credentials.yml` einbinden. `DEVPILOT_CREDENTIAL_DIR` zeigt auf ein privates Verzeichnis für die verschlüsselte Datenbank. `DEVPILOT_CREDENTIAL_KEY_FILE` zeigt auf eine separat gesicherte Datei mit 32 zufälligen Bytes in Base64. Beispiel zum Anlegen einer neuen Datei unter Linux, nachdem das Verzeichnis existiert und noch keine Schlüsseldatei vorhanden ist:

```sh
umask 077
set -C
openssl rand -base64 32 > "$DEVPILOT_CREDENTIAL_KEY_FILE"
set +C
```

Der verwaltete Schlüsselspeicher ist für den Gateway maßgeblich. Wenn ein Schlüssel in der App entfernt wird, sind neue Aufrufe für diesen Anbieter erst wieder möglich, nachdem ein neuer Schlüssel gespeichert wurde. Die Schlüsseldatei und verschlüsselte Datenbank getrennt sichern. Die Schlüsseldatei bei einer Wiederherstellung wiederverwenden.


## Optionale Push-Benachrichtigungen

Web Push benötigt die geschützte DevPilot-HTTPS-Adresse. Chrome/Android (FCM) und Firefox (Mozilla Push) werden unterstützt. Die Zustellung setzt ausgehenden HTTPS-Zugriff des Backends auf den jeweiligen Browser-Push-Dienst voraus.

**Raspberry Pi.** Im DevPilot-Checkout mit installierten npm-Abhängigkeiten erzeugt `npx --no-install web-push generate-vapid-keys --json` ein VAPID-Schlüsselpaar. Speichere die erzeugten Felder `publicKey` und `privateKey` zusammen mit einem `subject` im Format `mailto:deine-adresse` in einer JSON-Datei außerhalb des Repositories. Erlaube Lesezugriff für den Backend-Dienst und setze `DEVPILOT_PUSH_VAPID_FILE` in der lokalen Compose-Konfiguration auf den absoluten Dateipfad. Ergänze bei den bisherigen Compose-Befehlen `-f infrastructure/docker/compose.notifications.yml`.

Aktiviere auf dem Motorola unter **Einstellungen → Benachrichtigungen** den Empfang. Starte einen Agentenlauf, wechsle zur Startseite des Telefons und prüfe Zustellung sowie den Link zum Lauf. Bei Wechsel des VAPID-Schlüsselpaars sollten die Geräte ihre Browser-Benachrichtigungen für die DevPilot-Adresse löschen und erneut anmelden.


## ARM64-Projektprofile

In **Projektlaufzeit** stehen Node.js 24 und Python 3.11 zur Auswahl. Beide Toolchains stammen aus demselben ARM64-Image. Der Container erhält das ausgewählte Profil über `DEVPILOT_TOOLCHAIN`. Jeder Lauf erhält einen frischen Paketcache im RAM mit 48 MiB Obergrenze.

Abhängigkeiten vor dem Lauf beziehen und im Projekt verfügbar machen. Node-Projekte können bereitgestellte npm-Tarballs über `npm cache add ./vendor/paket.tgz` in den aktuellen Cache laden und anschließend `npm ci --offline` ausführen. Für Python beispielsweise `python3 -m venv .venv` und `.venv/bin/pip install --no-index --find-links vendor/wheels -r requirements.txt` verwenden. Die Archive müssen zum Zielsystem ARM64 passen und alle benötigten transitiven Abhängigkeiten abdecken.


## GitHub-Import und Entwurfs-Pull-Requests

Öffentliche GitHub-Repositories lassen sich über **Projekte → GitHub-Repository importieren** beziehen. Für private Imports und Schreibvorgänge ergänze `-f infrastructure/docker/compose.github.yml`. Setze `DEVPILOT_GITHUB_REPOSITORIES` auf die kommaseparierten Repositories im Format `owner/repo`. `DEVPILOT_GITHUB_TOKEN_FILE` muss auf eine private Datei außerhalb des Repositories verweisen. Beschränke das GitHub-Token auf diese Repositories mit Contents und Pull Requests jeweils Lesen/Schreiben sowie Checks Lesen.

Für einen Pull Request einen Session-Worktree anlegen, Änderungen committen und im GitHub-Bereich den angezeigten Commit freigeben. DevPilot pusht ausschließlich den Session-Branch. Für den Import gelten 20.000 KiB Repository-Größe und 32 MiB Checkout-Größe. Der Git-Bundle-Export ist auf 512 KiB begrenzt. Damit ist die erste Version für kleinere Pi-Projekte gedacht.

## Dynamische Vorschau und interne Testversion

Die dynamische Vorschau startet einen einzelnen Projektdienst für bis zu 15 Minuten. Der Dienst lauscht innerhalb des Containers auf Loopback. Verwende relative Links und konfiguriere bei Frameworks mit absoluten Asset- oder HMR-URLs den Vorschaupfad `/p/<workspace-id>/`.

Für eine interne Testversion die Build-Schnellaktion mit einem sauberen Git-Arbeitsstand erfolgreich ausführen. Die Veröffentlichung baut den gewählten Commit in einem getrennten Worktree. Das Ergebnis muss in `dist/` liegen und eine `index.html` enthalten. Die aktive Version bleibt bei einem Build-Fehler erhalten. Der Versionswechsel kann über **Interne Testversion** zurückgenommen werden.
