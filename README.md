# DevPilot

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
