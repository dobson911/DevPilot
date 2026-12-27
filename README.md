# DevPilot

> Für die aktuelle Version direkt zur [Start- und Einrichtungsanleitung](#aktuelle-start--und-einrichtungsanleitung) wechseln. Die ersten Abschnitte halten den früheren Projektstand fest.

DevPilot ist eine mobile Weboberfläche für KI-gestützte Softwareentwicklung auf einem Raspberry Pi. Über das Smartphone sollst du Projekte verwalten, Coding-Agenten mit Aufgaben beauftragen, Builds und Tests starten und Anwendungen deployen können.

## Technologien

| Bereich | Eingesetzte Technologien |
| --- | --- |
| Frontend | React, TypeScript und CSS. Vite startet den Entwicklungsserver und baut die Weboberfläche. ESLint prüft den Frontend-Code. |
| Backend | Node.js, TypeScript und Fastify für die HTTP-API. Im Entwicklungsmodus startet `tsx watch` den Server bei Änderungen neu. |
| Repository | npm Workspaces verwalten Frontend und Backend in einem gemeinsamen Repository. |

Das Frontend enthält ein Dashboard und Platzhalter für Projekte und Einstellungen. Das Backend stellt den Health-Endpunkt `GET /api/health` bereit. Die Oberfläche ruft ihn derzeit noch nicht ab.

## Projektstruktur

| Pfad | Inhalt |
| --- | --- |
| `apps/frontend/` | Mobile Weboberfläche mit Dashboard, Projekten und Einstellungen |
| `apps/backend/` | HTTP-API und später die Ausführung von Agentenaufträgen, Builds und Tests |
| `packages/shared/` | Vorgesehener Platz für gemeinsam genutzte Typen und Schnittstellen |
| `infrastructure/` | Vorgesehener Platz für Docker- und Raspberry-Pi-Konfiguration |
| `docs/` und `scripts/` | Vorgesehene Verzeichnisse für Dokumentation und Hilfsskripte |

## Geplanter Ablauf

1. Im Browser ein Projekt anlegen oder öffnen und eine Aufgabe für einen Coding-Agenten formulieren.
2. Das Frontend sendet den Auftrag an das Backend auf dem Raspberry Pi. Das Backend startet den Agenten im Arbeitsverzeichnis des Projekts.
3. Das Backend führt die angeforderten Builds und Tests aus. Status, Logs und Ergebnisse sind im Dashboard einsehbar.
4. Über die Oberfläche kann ein Deployment angestoßen und dessen Ergebnis eingesehen werden.

## Lokale Installation

Vorausgesetzt sind Git, Node.js 22 ab Version 22.13 oder Node.js 24 und neuer sowie npm ab Version 10.

```bash
git clone https://github.com/dobson911/DevPilot.git
cd DevPilot
npm ci
```

Starte Backend und Frontend in zwei Terminals im Projektverzeichnis.

```bash
npm run dev:backend
```

```bash
npm run dev:frontend
```

- **Frontend** öffnet sich unter der von Vite ausgegebenen Adresse, üblicherweise `http://localhost:5173`.
- **Backend** lässt sich unter `http://127.0.0.1:3000/api/health` prüfen.

`npm run build` baut beide Anwendungen. Der Frontend-Build läuft bereits. Der Backend-Build scheitert derzeit, weil `apps/backend/tsconfig.json` die Datei `tsconfig.base.json` erwartet, die im Projekt als `tsconfig.base` vorliegt.

## Geplante Installation auf dem Raspberry Pi

Der Raspberry Pi soll Backend, Weboberfläche und Projektarbeitsverzeichnisse bereitstellen. Vorgesehen ist, das Repository auf dem Pi einzurichten, die Abhängigkeiten zu installieren, beide Anwendungen zu bauen und sie dauerhaft zu betreiben. Danach soll die Oberfläche vom Smartphone im selben Netzwerk erreichbar sein. Die Betriebskonfiguration und der Netzwerkzugriff sind noch offen. Das Backend lauscht derzeit nur auf `127.0.0.1`.

## Aktuelle Start- und Einrichtungsanleitung

Die Abschnitte oben dokumentieren den frühen Projektstand. Für die aktuelle Version gelten die folgenden Voraussetzungen und Startschritte.

### Voraussetzungen

| Umgebung | Benötigt |
| --- | --- |
| Windows-Entwicklung | PowerShell, Git, Node.js 24 LTS oder eine neuere unterstützte Version und npm ab Version 10. |
| Raspberry Pi | Raspberry Pi OS 64 Bit (ARM64), Git, Docker Engine mit Compose-Plugin und Tailscale. Node.js für die App steckt in den Images. |
| Smartphone | Tailscale im selben Tailnet und ein aktueller Browser. Für Anmeldung, Schlüsselverwaltung und Vorschau die DevPilot-HTTPS-Adresse verwenden. |
| KI-Agenten | Rootless Docker für die isolierte Projektlaufzeit, ein API-Schlüssel für OpenAI oder Anthropic und ausgehender HTTPS-Zugriff des Modell-Gateways. |
| Private GitHub-Repositories und Pull Requests | Ein auf die betreffenden Repositories beschränktes GitHub-Token auf dem Pi. Öffentliche Repositories lassen sich ohne Token importieren. |

### Lokal starten unter Windows

Im vorhandenen Checkout in PowerShell ausführen. Für einen neuen Checkout zuerst im gewünschten Elternordner `git clone https://github.com/dobson911/DevPilot.git` ausführen.

```powershell
Set-Location 'C:\Users\Chris\Documents\GitHub\DevPilot'
git --version
node --version
npm --version
npm ci
npm run dev:backend
```

In einem zweiten PowerShell-Fenster starten.

```powershell
Set-Location 'C:\Users\Chris\Documents\GitHub\DevPilot'
npm run dev:frontend
```

Öffne **http://localhost:5173**. Vite leitet API- und WebSocket-Aufrufe an das Backend weiter. Der lokale Start dient der Entwicklung der Oberfläche und API. Für echte Agentenläufe verwende die Raspberry-Pi-Einrichtung.

In einem dritten PowerShell-Fenster kannst du den Start prüfen und die Anwendungen bauen.

```powershell
Set-Location 'C:\Users\Chris\Documents\GitHub\DevPilot'
Invoke-RestMethod 'http://127.0.0.1:3000/api/health'
npm run typecheck
npm run build
npm run lint --workspace=apps/frontend
```

### Auf dem Raspberry Pi starten

Die [Deployment-Anleitung](infrastructure/raspberry-pi/DEPLOY.md) enthält die vollständigen Linux-Befehle für den Basisbetrieb, die Agentenlaufzeit und die optionalen Integrationen. Beginne beim Abschnitt **Raspberry Pi vorbereiten**. Für den einfachen App-Start folgt **Basisbetrieb**. Er legt die Daten- und Passwortpfade fest, startet die Compose-Dienste und richtet den HTTPS-Zugriff per Tailscale ein.

Auf dem **Raspberry Pi** die vorhandenen Werkzeuge prüfen.

```bash
uname -m
git --version
docker compose version
tailscale status
```

Bei einer Neuinstallation in einem gewünschten Elternverzeichnis klonen. Bei einem vorhandenen Checkout direkt in dessen Verzeichnis wechseln.

```bash
git clone https://github.com/dobson911/DevPilot.git
cd DevPilot
```

Sobald die Variablen aus dem Abschnitt **Basisbetrieb** gesetzt sind, auf dem **Raspberry Pi** im Checkout ausführen.

```bash
docker compose -f infrastructure/docker/compose.yml up -d --build --wait
docker compose -f infrastructure/docker/compose.yml ps
curl -fsS http://127.0.0.1:7180/api/health
tailscale serve status
```

Für Agentenbetrieb den Startbefehl aus der Deployment-Anleitung mit allen aktivierten Compose-Dateien verwenden. Auf dem **Smartphone** Tailscale verbinden, die eingerichtete HTTPS-Adresse des Pi öffnen und das DevPilot-Adminpasswort eingeben.

### KI und GitHub in DevPilot verwenden

1. **KI-Anbieter einrichten.** Auf dem Pi die Laufzeit für Codex oder Claude Code und den optionalen Schlüsselspeicher gemäß [Deployment-Anleitung](infrastructure/raspberry-pi/DEPLOY.md) einschalten. In DevPilot unter **Einstellungen → KI-Anbieter** den Anbieter wählen, den API-Schlüssel eintragen und speichern.
2. **Projekt verbinden.** Unter **Projekte → GitHub-Repository importieren** das Repository als `owner/repo` eingeben. Für private Repositories und Pull Requests zuerst die GitHub-Integration auf dem Pi einrichten.
3. **Aufgabe starten.** Das Projekt öffnen, eine Chat-Session anlegen und den Agenten auswählen. Wenn du später einen Pull Request erstellen willst, richte vor dem Auftrag einen Git-Worktree für die Session ein.
4. **Ergebnis prüfen.** Prompt abschicken, den Fortschritt verfolgen, Änderungen im Git-Bereich prüfen und bei Bedarf Build oder Tests starten.
5. **Änderungen an GitHub senden.** Die gewünschten Änderungen committen und den angezeigten Commit im GitHub-Bereich für den Push freigeben. DevPilot pusht den Session-Branch und erstellt oder aktualisiert den Entwurfs-Pull-Request.

Das Adminpasswort, der Schlüssel für den verschlüsselten Speicher und das GitHub-Token gehören in private Dateien außerhalb des Checkouts. GitHub-Token und Repository-Freigaben werden auf dem Pi konfiguriert.
