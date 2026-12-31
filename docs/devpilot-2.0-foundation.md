# Technische Grundlage für DevPilot 2.0

Stand für #36. Der Aufbau entwickelt die bestehende Anwendung weiter. Der native Codex-Worker aus #34 und der Live-GitHub-Nachweis aus #35 sind technische Vorarbeiten. Der native Worker wird in #41 als regulärer App-Server-Pfad integriert.

## Entscheidungen

- **API und Events.** Fastify, REST und WebSocket bleiben. Bestehende Pfade, Status, Erfolgsantworten sowie der gespeicherte Event-Verlauf bleiben der Vertrag für bestehende Clients. Änderungen an Methoden, Feldbedeutungen oder Event-Replay brauchen einen geprüften Kompatibilitäts- oder Migrationspfad.
- **Authentifizierung.** Direkter Entwicklungseinstieg nur per Loopback. Für den veröffentlichten App-Endpunkt sind HTTPS-Origin und App-Anmeldung erforderlich. Cookies und Origin-Prüfung liegen im Backend. Der separate Preview-Origin behält seine eigenen Tickets. Der Gateway hält Provider-Zugangsdaten serverseitig. Im ChatGPT-Abo-Modus gibt es keinen automatischen API-Key-Fallback.
- **Laufzeit.** Projekt-Builds, Tests und Vorschau verwenden weiterhin die isolierte Rootless-Docker-Laufzeit. Pinned Node 24 in CI und Compose ist die Referenzumgebung. Die erfolgreiche ARM64-Worker-Probe aus #34 begründet den nativen Codex-App-Server-Pfad für #41. Der bisherige Codex-Adapter bleibt bis zu einer gezielten Migration bestehen.
- **GitHub.** Der serverseitige Adapter bleibt Erweiterungspunkt. Repo-Allowlist und bestätigte SHA-Prüfung bleiben serverseitig. Stabile GitHub-Repo-IDs und paginierte Auswahl folgen in #38. Issue-Mutationen folgen in #39.
- **Persistenz.** Die getrennten SQLite-Stores bleiben erhalten. Jeder Store hat eigene additive, geordnete Migrationen und schreibt seine Version per `PRAGMA user_version` gemeinsam mit der Migration. Version 0 ist der historische unversionierte Bestand. Versionssprünge nach vorne werden beim Start abgewiesen. Read-only Vault-Zugriff migriert keine Datei.

## Schnittstellen

| Bereich | Relevante Verträge |
|---|---|
| Anmeldung und Status | `GET /api/session`, `POST /api/session/login`, `POST /api/session/logout`, `GET /api/health`. |
| Projekte, Dateien, Sitzungen | `/api/projects` und projektbezogene Endpunkte. Workspace-/Projekt-Zuordnung serverseitig prüfen. Dateispeichern mit erwarteter Version; bei Konflikt HTTP 409. |
| Läufe und Live-Ausgabe | Projektbezogene Läufe und `/api/projects/:id/runs/:runId/events` mit Sequenz und Reconnect. Session- und Run-IDs bleiben stabil. |
| API-Fehler | JSON-Fehler ergänzen `code` und `requestId`. `message`, bestehende explizite Fehlerfelder und HTTP-Status bleiben erhalten. `X-Request-ID` korreliert API-Antworten mit Logs. Unbehandelte Fehler liefern kurze deutsche Meldungen ohne Stacktrace. |
| Audit-Log | Mutierende API-Anfragen und API-Fehler protokollieren Methode, Routenvorlage, Status und Request-ID. Bodies, Querystrings und Credentials sind keine Logfelder. Das ist ein Betriebsprotokoll. Die persistente Freigabehistorie für einzelne Agentenaktionen folgt im jeweiligen Workflow. |

## Speicher und Rollback

| Datei | Version | Bestand |
|---|---:|---|
| `devpilot.sqlite` | 1 | Projekte, Worktrees, GitHub-Zuordnungen, Projektregeln und Prüfprofile. |
| `runs.sqlite` | 2 | Sessions, Läufe, Queue, Events und Reviews. Archivspalte wird bei sehr alten Daten ergänzt. Bereits migrierte Session-Titel werden beibehalten. |
| `deployments.sqlite` | 1 | Verifizierte Builds, Releases und aktive/vorherige Ziele. |
| `notifications.sqlite` | 1 | Push-Abonnements. Wird nur bei aktivierten Benachrichtigungen geöffnet. |
| `credentials.sqlite` | 1 | Verschlüsselte Zugangsdaten im separat konfigurierten Vault. Schlüssel bleibt außerhalb des Datenverzeichnisses. |

Vor einem produktiven Upgrade laufende Aufträge beenden und Anwendungsdaten, separate Vault-Daten und den getrennt aufbewahrten Schlüssel konsistent sichern. Für einen Rollback zuerst das ältere Image mit einer isoliert wiederhergestellten Sicherung prüfen. Falls der ältere Stand später geschriebene Daten nicht sicher lesen kann, keine ungeprüfte Rückmigration durchführen. Eine Rücksicherung auf den Vor-Upgrade-Stand kann zwischenzeitliche Änderungen verlieren. Testpfad und aktives Datenverzeichnis bis zum bestätigten Wechsel getrennt halten.

## Prüfbefehle

Im DevPilot-Checkout unter Windows oder in CI mit installierten Abhängigkeiten ausführen.

```text
npm run typecheck
npm run lint --workspace frontend
npm run build
node scripts/check-foundation.mjs
node scripts/check-chat-sessions.mjs
node scripts/check-notifications.mjs
node scripts/check-dynamic-preview.mjs
node scripts/check-deployments.mjs
node scripts/check-github-projects.mjs
```

Der Browser-Workflow prüft zusätzlich Chromium. Die manuellen ARM64-Workflows prüfen Runtime und Compose. Testbefehle verwenden Fixtures. Echte Provider und die Motorola-Abnahme bleiben getrennte Tests.

## Motorola-Ausgangsmessung für #32

Auf dem gleichen Motorola in Chrome über Tailscale messen. Ausgangspunkt ist ein angemeldetes Dashboard; für Alt und Neu dieselben Testdaten nutzen. Erfolgszustand, Taps, Zeit und benötigte Hilfe pro Aufgabe dokumentieren. Sicherheitsbestätigungen zählen als Interaktionen. Falls ein Ablauf fehlt, den manuellen Umweg separat erfassen. Vor einem tatsächlichen Push ausschließlich das freigegebene Testrepo verwenden.

| Aufgabe | Erfolgskriterium | Alt: Taps / Zeit / Hilfe | Neu: Taps / Zeit / Hilfe |
|---|---|---|---|
| Repo öffnen | Richtiger Branch im Projekt sichtbar | Offen | Offen |
| Issue an Codex übergeben | Der Lauf enthält den gewählten Issue-Kontext | Offen | Offen |
| Session fortsetzen | Richtige Unterhaltung und letzter Stand sichtbar | Offen | Offen |
| Datei bearbeiten | Inhalt gespeichert und nach erneutem Öffnen vorhanden | Offen | Offen |
| Review und Push | Diff geprüft; bestätigter Commit erreicht den Testbranch | Offen | Offen |
