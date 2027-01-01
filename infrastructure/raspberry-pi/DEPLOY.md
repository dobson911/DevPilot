# DevPilot auf Raspberry Pi OS ARM64


## Raspberry Pi vorbereiten

Diese Schritte gehen von einer laufenden Raspberry-Pi-OS-Lite-Installation mit SSH, Git, Docker und Tailscale aus. Prüfe die vorhandene Einrichtung vor der ersten DevPilot-Installation.

### 1. Vom Windows-PC per SSH anmelden

In **Windows PowerShell** im verbundenen Tailnet ausführen. PI_BENUTZER durch den vorhandenen Linux-Benutzer auf dem Pi ersetzen.

```powershell
Test-NetConnection 100.66.201.99 -Port 22
ssh PI_BENUTZER@100.66.201.99
```

Bei einem anderen Pi seine Tailscale-IP einsetzen. Wenn SSH erreichbar ist, aber die Anmeldung abgelehnt wird, den Benutzernamen und den eingerichteten SSH-Schlüssel prüfen.

### 2. System und vorhandene Dienste prüfen

In der SSH-Sitzung **auf dem Raspberry Pi** ausführen.

```bash
cat /etc/os-release
uname -m
dpkg --print-architecture
free -h
df -h "$HOME" /var/lib/docker
git --version
curl --version
openssl version
docker compose version
docker info --format '{{.DockerRootDir}}'
systemctl is-active tailscaled
tailscale ip -4
```

Für die ARM64-Images sollten aarch64 und arm64 angezeigt werden. Prüfe den freien Platz auch am Docker-Datenpfad aus docker info, insbesondere vor den Runtime-Builds. Der Docker-Datenpfad kann sich beim Wechsel auf Rootless Docker ändern.

### 3. Tailscale-Hostname und HTTPS vorbereiten

Auf dem **Raspberry Pi** den vollständigen DNS-Namen des Geräts und vorhandene Serve-Zuordnungen prüfen.

```bash
tailscale status --self
tailscale status --json | sed -n '/"Self": {/,/"Peer": {/s/^[[:space:]]*"DNSName": "\(.*\)\.",$/\1/p' | head -n 1
tailscale serve status
```

Verwende den vollständigen Namen mit der Endung .ts.net für DEVPILOT_PUBLIC_ORIGIN. Die Vorschau verwendet denselben Hostnamen auf HTTPS-Port 8443. Falls Tailscale beim ersten Serve-Aufruf einen Freigabelink zeigt, öffne ihn und aktiviere HTTPS für das Tailnet. Verbinde das Motorola mit demselben Tailnet. Bei eigenen Zugriffsregeln müssen die berechtigten Geräte den Pi auf TCP 443 und 8443 erreichen können. DevPilot wird über Tailscale Serve innerhalb des Tailnets bereitgestellt. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

### 4. Startvariante wählen

- Für Oberfläche, Anmeldung und öffentlichen Repository-Import folgt **Basisbetrieb**.
- Wenn der Pi von Anfang an KI-Aufträge ausführen soll, zuerst die Variablen aus **Basisbetrieb** setzen, dann **Rootless Docker für den ersten Agentenlauf vorbereiten** und **Kombinierter Start mit Schlüsselverwaltung und GitHub** verwenden. Danach die beiden Tailscale-Serve-Zuordnungen aus **Basisbetrieb** einrichten.

Nach dem Start auf dem **Raspberry Pi** prüfen.

```bash
tailscale serve status
curl -fsS http://127.0.0.1:7180/api/health
```

Auf dem **Motorola** die HTTPS-Adresse aus tailscale serve status öffnen und mit dem DevPilot-Adminpasswort anmelden.

## Basisbetrieb

Auf dem Raspberry Pi im DevPilot-Checkout ausführen. Docker und Tailscale werden als bestehende Dienste genutzt. Den tatsächlichen MagicDNS-Namen einsetzen und vor Änderungen `tailscale serve status` prüfen.

Das Datenverzeichnis und die Passwortdatei außerhalb des Checkouts anlegen. Setze zuerst die unten gezeigten Variablen. Falls die Datei fehlt, nutze den Passwortblock unter **Kombinierter Start mit Schlüsselverwaltung und GitHub**, bevor du Compose startest. Die Passwortdatei enthält ein eigenes Passwort mit mindestens 6 Zeichen und soll nur dem Benutzer des Dienstes lesbar sein.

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


## RAM-Reserve für Projektaufträge

Vor neuen Agentenaufträgen, Schnellaktionen, Terminal-Sitzungen, dynamischen Vorschauen und Deployments prüft das Backend den verfügbaren Host-RAM. Unter Linux zählt MemAvailable aus /proc/meminfo. Standard sind 768 MiB Reserve vor dem Start, passend zur Projektlaufzeit mit bis zu 512 MiB pro Container. Bei zu wenig RAM bleiben laufende Aufträge aktiv. Bereits eingereihte Agentenaufträge warten und starten eigenständig, sobald wieder genug RAM verfügbar ist.

Die Schwelle lässt sich auf dem Raspberry Pi in der Compose-Umgebung mit DEVPILOT_MIN_AVAILABLE_RAM_MIB als positiver Ganzzahl in MiB setzen. Nach einer Änderung den Backend-Dienst über die vorhandene Compose-Konfiguration neu erstellen. Lesezugriffe, Stoppen und Wiederherstellen bleiben während einer RAM-Sperre zugänglich.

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

## Kombinierter Start mit Schlüsselverwaltung und GitHub

Die Befehle auf dem **Raspberry Pi** im Checkout unter Bash ausführen. Zuerst die Variablen aus **Basisbetrieb** setzen. Für Agenten müssen Docker CLI und Compose auf den Rootless-Daemon zeigen. Beim Wechsel aus dem Basisbetrieb die Hinweise zum Datenverzeichnis unter **Optionaler Codex-Betrieb** beachten.

Falls die Adminpasswortdatei noch fehlt, ein Passwort mit mindestens 6 Zeichen verdeckt eingeben. Vorhandene Dateien bleiben durch noclobber erhalten.

```bash
install -d -m 700 "$(dirname "$DEVPILOT_ADMIN_PASSWORD_FILE")" "$DEVPILOT_DATA_DIR"
if [ ! -e "$DEVPILOT_ADMIN_PASSWORD_FILE" ]; then
  (
    umask 077
    set -o noclobber
    read -r -s -p 'DevPilot-Adminpasswort: ' devpilot_password
    printf '\n'
    [ "${#devpilot_password}" -ge 6 ] &&
      printf '%s\n' "$devpilot_password" > "$DEVPILOT_ADMIN_PASSWORD_FILE"
  )
fi
```

Für die Verwaltung der KI-Schlüssel in der App einmalig den privaten Datenspeicher einrichten.

```bash
export DEVPILOT_ROOTLESS_SOCKET="$XDG_RUNTIME_DIR/docker.sock"
export DEVPILOT_CREDENTIAL_DIR="$HOME/.local/share/devpilot-credentials"
export DEVPILOT_CREDENTIAL_KEY_FILE="$HOME/.config/devpilot/credential-key"
docker info --format '{{json .SecurityOptions}}'
install -d -m 700 "$HOME/.config/devpilot" "$DEVPILOT_CREDENTIAL_DIR"
if [ ! -e "$DEVPILOT_CREDENTIAL_KEY_FILE" ]; then
  (umask 077; set -o noclobber; openssl rand -base64 32 > "$DEVPILOT_CREDENTIAL_KEY_FILE")
fi

docker build -f infrastructure/docker/project-runtime.Dockerfile -t devpilot-project:local infrastructure/docker
docker build -f infrastructure/docker/codex-runtime.Dockerfile -t devpilot-codex:local infrastructure/docker
devpilot_compose=(-f infrastructure/docker/compose.yml -f infrastructure/docker/compose.codex.yml)
```

Für Claude Code zusätzlich ausführen.

```bash
docker build -f infrastructure/docker/claude-runtime.Dockerfile -t devpilot-claude:local infrastructure/docker
devpilot_compose+=(-f infrastructure/docker/compose.claude.yml)
```

Für den privaten Import oder Push ein Fine-grained Token mit den oben genannten Rechten erstellen. Den Repository-Platzhalter ersetzen und das Token verdeckt eingeben.

```bash
export DEVPILOT_GITHUB_REPOSITORIES="owner/repo"
export DEVPILOT_GITHUB_TOKEN_FILE="$HOME/.config/devpilot/github-token"
if [ ! -e "$DEVPILOT_GITHUB_TOKEN_FILE" ]; then
  (
    umask 077
    set -o noclobber
    read -r -s -p 'GitHub-Token: ' devpilot_token
    printf '\n'
    [ -n "$devpilot_token" ] &&
      printf '%s\n' "$devpilot_token" > "$DEVPILOT_GITHUB_TOKEN_FILE"
  )
fi
devpilot_compose+=(-f infrastructure/docker/compose.github.yml)
```

In derselben Bash-Sitzung den kombinierten Stack starten und prüfen.

```bash
devpilot_compose+=(-f infrastructure/docker/compose.credentials.yml)
docker compose "${devpilot_compose[@]}" config --quiet
docker compose "${devpilot_compose[@]}" up -d --build --wait
docker compose "${devpilot_compose[@]}" ps
curl -fsS http://127.0.0.1:7180/api/health
```

Auf dem **Smartphone** die DevPilot-HTTPS-Adresse öffnen. Unter **Einstellungen → KI-Anbieter** den API-Schlüssel speichern. Ein kleines Repository importieren, eine Session anlegen und einen ersten Auftrag starten. Für den GitHub-Schreibtest einen Worktree in einem dafür vorgesehenen Test-Repository verwenden.

### Rootless Docker für den ersten Agentenlauf vorbereiten

Auf dem **Raspberry Pi** als Benutzer ausführen, der DevPilot betreiben soll. Prüfe zuerst, ob der Rootless-Kontext und die nötigen Hilfsprogramme bereits vorhanden sind.

```bash
docker context ls
command -v dockerd-rootless-setuptool.sh newuidmap newgidmap
grep -F "$(id -un):" /etc/subuid /etc/subgid
```

Docker benötigt mindestens 65.536 untergeordnete UIDs und GIDs für diesen Benutzer. Auf Debian liefert das Paket uidmap die beiden Mapping-Programme. Wenn das Installationswerkzeug oder die Zuordnungen fehlen, beschreibt die [Docker-Anleitung für Rootless Docker](https://docs.docker.com/engine/security/rootless/) die Voraussetzungen für deine Docker-Installation.

Nur wenn Rootless Docker noch fehlt, als normaler Benutzer ausführen. Die Variante mit --force lässt einen vorhandenen systemweiten Docker-Dienst weiterlaufen.

```bash
dockerd-rootless-setuptool.sh install --force
```

Anschließend auf dem **Raspberry Pi** für die gesamte Startsequenz den Rootless-Kontext auswählen. Der Socket muss zum gewählten Kontext gehören und die Ausgabe von docker info muss rootless enthalten.

```bash
unset DOCKER_HOST
export DOCKER_CONTEXT=rootless
docker context inspect rootless --format '{{.Endpoints.docker.Host}}'
docker info --format '{{json .SecurityOptions}}'
```

Wenn zuvor bereits der DevPilot-Basisbetrieb auf dem systemweiten Docker-Daemon läuft, vor dem Wechsel den alten Stack mit dessen bisheriger Compose-Konfiguration und den bisherigen Variablen stoppen. Beide Stacks verwenden dieselben Ports 7180 und 7181. Für den ersten Rootless-Start ein separates Datenverzeichnis festlegen. Anschließend den Abschnitt **Kombinierter Start mit Schlüsselverwaltung und GitHub** verwenden.

## Codex mit einem ChatGPT-Abo

Für ein berechtigtes ChatGPT-Abo kannst du den Codex-Gateway optional auf **Sign in with ChatGPT** umstellen. Die einmalige Verbindung erfolgt in einem Windows-Browser über einen SSH-Tunnel zum Pi. Danach startest du Codex-Aufträge wie gewohnt in DevPilot auf dem Motorola. Der Codex-Gateway verwendet in diesem Modus ausschließlich die Abo-Verbindung. Claude verwendet weiterhin seine eigene Anmeldung per API-Schlüssel.

1. Auf dem **Pi** zunächst Rootless Docker und den verschlüsselten Schlüsselspeicher aus **Kombinierter Start mit Schlüsselverwaltung und GitHub** vorbereiten. Für den Anmeldebefehl auf dem Pi werden Node.js 24 oder neuer und npm 10 oder neuer benötigt.
2. Unter **Windows PowerShell** eine SSH-Sitzung mit lokalem Tunnel öffnen. Den Linux-Benutzer des Pi einsetzen.

```powershell
ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:1455:127.0.0.1:1455 PI_BENUTZER@100.66.201.99
```

3. In dieser SSH-Sitzung **auf dem Raspberry Pi** in den DevPilot-Checkout wechseln. Die Pfade müssen dieselben sein wie beim späteren Compose-Start. Falls der Gateway bereits im Abo-Modus läuft, ihn während einer erneuten Anmeldung mit seiner bisherigen Compose-Konfiguration stoppen, damit nur ein Prozess den erneuerbaren Zugang verwaltet.

```bash
export DEVPILOT_CREDENTIAL_DIR="$HOME/.local/share/devpilot-credentials"
export DEVPILOT_CREDENTIAL_KEY_FILE="$HOME/.config/devpilot/credential-key"
npm ci
npm run build --workspace @devpilot/backend
node apps/backend/dist/chatgpt-plan.js
```

4. Die ausgegebene Autorisierungs-URL im **Windows-Browser** öffnen und DevPilot die Abo-Nutzung erlauben. Die Bestätigung im Browser abwarten. Die Zugangsdaten speichert DevPilot verschlüsselt auf dem Pi.
5. Beim kombinierten Compose-Start **auf dem Pi** nach dem Hinzufügen von compose.credentials.yml und vor den Compose-Startbefehlen die folgenden Zeilen ergänzen. Das Modell muss für das verbundene Konto verfügbar sein. Der Beispielwert kann bei Bedarf durch ein anderes unterstütztes Modell ersetzt werden.

```bash
export DEVPILOT_CHATGPT_PLAN_MODEL="gpt-6.2-sol"
devpilot_compose+=(-f infrastructure/docker/compose.chatgpt-plan.yml)
```

6. Am **Motorola** DevPilot öffnen und unter **Einstellungen → KI-Anbieter** den Status der ChatGPT-Verbindung prüfen. In einem Testprojekt einen kurzen Codex-Auftrag starten und auf den erfolgreichen Endstatus warten. Die Abo-Nutzung findest du in den [ChatGPT-Nutzungseinstellungen](https://chatgpt.com/settings/usage).

Die Berechtigung lässt sich in den ChatGPT-Einstellungen widerrufen. Wenn das Abo-Limit erreicht ist, schlägt der Auftrag fehl. Für eine neue Anmeldung den SSH-Tunnel erneut öffnen und den Anmeldebefehl wiederholen. [OpenAI-Anleitung zur Abo-Nutzung](https://developers.openai.com/siwc/token-sharing-open-source)

## 2.0 mit gepinntem Checkout warten

**Auf dem Raspberry Pi** den freigegebenen vollständigen Git-Commit aus den Release-Notizen einsetzen. Der Preflight liest Host-, Git- und Docker-Status.

```bash
bash infrastructure/raspberry-pi/preflight.sh \
  "$DEVPILOT_RELEASE_COMMIT" "$DEVPILOT_DATA_DIR" "$DEVPILOT_PUBLIC_ORIGIN" update
```

Der Preflight vergleicht den sauberen Git-Checkout und prüft ARM64, Rootless Docker, Tailscale, freien Speicher und Inodes. Ein gebautes OCI-Artefakt separat gegen seinen freigegebenen Image-Digest prüfen. Die Git-SHA bestätigt den Quellstand. Für eine Freigabe mit Offline-Images zusätzlich das Archiv und seine Image-IDs erfassen. Die Dockerfiles fixieren die öffentlichen Basis-Images per Multiarch-Digest. Bei einem Update den Tag und den zugehörigen Digest zusammen prüfen und Linux ARM64 sowie Linux AMD64 im Manifest kontrollieren. Debian-Pakete aus apt werden beim Build weiterhin aus den Paketquellen aufgelöst. Für die spätere Installation deshalb die geprüften Ausgabe-Images aus dem Release-Archiv verwenden.

Die beiden folgenden Beispiel-Image-Tags beim Build vergeben und für den Zielstack in einem eigenen Compose-Override eintragen. Dazu gehören auch die tatsächlich aktivierten Gateway- und Projekt-Runtime-Images.

**Pi, auf dem ARM64-Buildhost im sauberen Release-Checkout ausführen.**

```bash
bash infrastructure/raspberry-pi/release-artifact.sh create \
  "$HOME/devpilot-2.0-artifact" "$DEVPILOT_RELEASE_COMMIT" \
  devpilot-release-backend:2.0.0 devpilot-release-frontend:2.0.0
```

Den ausgegebenen Manifest-SHA256 zusammen mit dem vollständigen Git-Commit in den Freigabenotizen festhalten. Den erwarteten Hash auf dem Zielgerät aus diesen Notizen übernehmen.

**Pi, vor der Aktivierung auf dem Zielgerät ausführen.**

```bash
bash infrastructure/raspberry-pi/release-artifact.sh verify \
  "$HOME/devpilot-2.0-artifact" "$DEVPILOT_RELEASE_COMMIT" "$DEVPILOT_RELEASE_MANIFEST_SHA256"

docker image load -i "$HOME/devpilot-2.0-artifact/images.tar.gz"

bash infrastructure/raspberry-pi/release-artifact.sh installed \
  "$HOME/devpilot-2.0-artifact" "$DEVPILOT_RELEASE_COMMIT" "$DEVPILOT_RELEASE_MANIFEST_SHA256"
```

Für den Start das Rendern mit `docker compose config --images` prüfen. Die protokollierten Image-Tags verwenden und beim Start `--no-build --pull never` setzen. Die bisherige Compose-Dateiliste und ihre Image-Tags vor dem Wechsel für den Rollback sichern.

1. **Pi:** Aktuellen Commit, Compose-Projektnamen, verwendete Overlays und Image-IDs mit `docker compose images` festhalten. Den neuen Stand in einem separaten Checkout vorbereiten und bauen. Bei einem Wiederholungsversuch den bereits geprüften Checkout und dieselben Overlays verwenden.
2. **DevPilot:** Neue Aufträge während der Wartung vermeiden. Aktive und wartende Läufe im Dashboard prüfen. Beendigung verifizieren, bevor der Stack gestoppt wird.
3. **Pi:** Den Zielstack mit seinen bisherigen Compose-Argumenten stoppen. Daten und externen Credential-Vault separat sichern und die Archive prüfen. Erst danach den neuen Stack mit dem vorherigen Compose-Projektnamen und den vorgesehenen Hostpfaden starten.
4. **Pi:** `curl -fsS http://127.0.0.1:7180/api/health` und `docker compose ps` ausführen. Auf dem **Motorola** die konfigurierte private HTTPS-Adresse ueber Tailscale öffnen, anmelden und Projektliste sowie Session prüfen.
5. Scheitert der Healthcheck, den neuen Stack stoppen. Bei einer inkompatiblen Datenmigration die vorherige Version mit einem separat wiederhergestellten Sicherungsstand starten. Status und Daten am Motorola erneut verifizieren. Fehlerhaften Datenstand zur Diagnose behalten.

**Windows PowerShell** für den lokalen Notfallweg:

```powershell
ssh christoph@100.66.201.99
```

**Pi**, falls der Zugriff ueber das Smartphone ausfällt:

```bash
systemctl --user status devpilot.service
tailscale serve status
curl -fsS http://127.0.0.1:7180/api/health
```

### Deinstallation mit Datenerhalt planen

**Pi:**

```bash
bash infrastructure/raspberry-pi/preflight.sh \
  "$DEVPILOT_RELEASE_COMMIT" "$DEVPILOT_DATA_DIR" "$DEVPILOT_PUBLIC_ORIGIN" uninstall
```

Zum tatsächlichen Stoppen dieselben Compose-Overlays wie beim Start verwenden. Tailscale Serve ausschließlich für die zum Stack gehörende Route abschalten. Daten, Schlüssel und Sicherungen bleiben erhalten.

### Verschlüsselte Sicherung und isolierter Restore

**Pi:** `age`, GNU tar und Python 3 werden benötigt. Die private age-Identität auf einem getrennten Medium aufbewahren. Auf dem Pi genügt die Datei mit dem öffentlichen Empfänger. Das DevPilot-Vault-Verzeichnis und den zugehörigen Vault-Schlüssel getrennt von den Projektdaten verwahren.

```bash
age-keygen -o /pfad/zum/getrennten/medium/devpilot-backup.key
age-keygen -y /pfad/zum/getrennten/medium/devpilot-backup.key > /pfad/zum/devpilot-backup.recipient
```

**Pi, während eines Wartungsfensters:** Aufträge drainieren und den betroffenen Stack mit seiner Compose-Konfiguration stoppen. Die Sicherung liest den gesamten Datenbaum inklusive SQLite und nicht committeter Projektdateien. Ein laufender Stack ist kein konsistenter Sicherungspunkt. Liegt der Credential-Vault extern, separat mit demselben Verfahren sichern.

```bash
bash infrastructure/raspberry-pi/data-backup.sh backup \
  "$DEVPILOT_DATA_DIR" /pfad/zum/backup/devpilot.tar.gz.age /pfad/zum/devpilot-backup.recipient

bash infrastructure/raspberry-pi/data-backup.sh verify \
  /pfad/zum/backup/devpilot.tar.gz.age /pfad/zum/getrennten/medium/devpilot-backup.key

time bash infrastructure/raspberry-pi/data-backup.sh restore \
  /pfad/zum/backup/devpilot.tar.gz.age /pfad/zum/neuen/devpilot-restore \
  /pfad/zum/getrennten/medium/devpilot-backup.key
```

Für die Anzeige unter **Einstellungen → Datensicherung** setze auf dem Raspberry Pi beim oben gezeigten Backup-Aufruf das Präfix DEVPILOT_RECORD_BACKUP_STATUS=1. Das Skript schreibt Ergebnis und UTC-Zeitpunkt atomar in backup-status.json im DevPilot-Datenverzeichnis. Nach dem Wiederanlauf zeigt die App den letzten Versuch an. Die Meldung wird in der geöffneten App angezeigt.


Restore nur mit einem vertrauenswürdigen Archiv in ein neues Ziel ausführen. Bei Rootless Docker danach die gemappte Projekt-UID und den Schreibzugriff auf Testdateien prüfen. Den Restore als separaten Stack starten und Projektliste, Session und eine vorher nicht committete Datei vergleichen. Für RPO den Zeitpunkt der letzten verifizierten Sicherung erfassen. Für RTO von Beginn des Restores bis zur erfolgreichen Anmeldung und Projektprüfung messen. Backups werden in 2.0 manuell vor Updates und nach wichtigen Änderungen erstellt. Als Aufbewahrungsregel die letzten drei verifizierten Sicherungen behalten und die Sicherung vor einem Update bis zur Entscheidung über den Rollback zusätzlich aufbewahren. Alte Archive erst nach einer erfolgreichen Prüfung der verbleibenden Archive manuell entfernen. DevPilot richtet keinen automatischen Zeitplan ein und löscht keine vorhandenen Sicherungen.
