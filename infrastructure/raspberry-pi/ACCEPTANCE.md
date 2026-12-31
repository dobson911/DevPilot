# Abnahme auf dem Motorola

## Ablauf auf dem Smartphone

1. WLAN am Motorola ausschalten und Tailscale über Mobilfunk verbinden.
2. Die konfigurierte HTTPS-Adresse von DevPilot öffnen und anmelden.
3. Ein Testprojekt anlegen. Codex auswählen und eine kleine statische Seite mit relativen Asset-URLs unter public/ sowie einen Test dafür anfordern. Das Testprogramm soll Node.js verwenden und ohne zusätzliche Pakete laufen.
4. Start, Live-Ausgabe und Abschluss prüfen. Während eines zweiten Laufs die Verbindung kurz unterbrechen und nach Wiederverbindung prüfen, ob fehlende Ereignisse ergänzt werden. Den zweiten Lauf anschließend abbrechen.
5. Die Seite im Dateibaum öffnen, dann die Vorschau starten, freigeben, öffnen und stoppen. Einen erneuten Zugriff über den alten Vorschau-Link prüfen.
6. Bei abgemeldetem DevPilot und deaktiviertem Tailscale prüfen, dass der Zugriff gesperrt ist.

## Messung auf dem Raspberry Pi

Im DevPilot-Checkout vor und während eines Agentenlaufs ausführen. Speicher und Auslastung jeweils mit Zeitpunkt notieren.

```sh
free -h
df -h "$DEVPILOT_DATA_DIR"
docker stats --no-stream
```

## Backup und Wiederherstellung auf dem Raspberry Pi

Zuerst laufende Aufträge beenden. Im Checkout dieselben Compose-Dateien wie bei der Bereitstellung verwenden. Beim Codex-Aufbau zusätzlich die Override-Datei angeben. Backup und Ziel müssen außerhalb des aktiven Datenverzeichnisses liegen.

```sh
umask 077
backup="$HOME/devpilot-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
docker compose -f infrastructure/docker/compose.yml stop backend
tar -czf "$backup" -C "$DEVPILOT_DATA_DIR" .
docker compose -f infrastructure/docker/compose.yml start backend
restore="$(mktemp -d "$HOME/devpilot-restore.XXXXXX")"
tar -xzf "$backup" -C "$restore"
```

Für die Abnahme den wiederhergestellten Ordner in einer getrennten Testinstanz prüfen. Die bestehende Instanz und ihr Datenverzeichnis während dieser Prüfung beibehalten. Im Rootless-Modus können Projektdateien dem gemappten Container-Benutzer gehören. Wenn der Backup-Benutzer Dateien nicht lesen kann, die Sicherung aus dem Rootless-Daemon mit demselben UID-Mapping erstellen und wiederherstellen. Zugangsdaten außerhalb des Datenverzeichnisses separat sichern.

| Abnahmepunkt | Ergebnis |
| --- | --- |
| Projekt, Codex, Live-Ausgabe und Vorschau über Mobilfunk | Offen |
| RAM und Speicher auf Raspberry Pi 4B | Offen |
| Backup und Wiederherstellung auf Raspberry Pi 4B | Offen |

## 2.0-Freigabeprotokoll

Den exakten Kandidaten-Commit, die CI-Laufnummern, den Pi-Stack, Android-/Chrome-Version, Testdatum und die beobachteten Ergebnisse festhalten. Für alle mobilen Schreibtests ein freigegebenes Testrepo verwenden. Die Freigabe erfordert einen realen Test mit dem verwalteten Codex-Worker.

| QA-Bereich | Nachweis auf Pi und Motorola |
|---|---|
| Architektur | Vorhandene Daten in einer isolierten Instanz migrieren. Projekt, Session und Ereignisse nach einem Neustart kontrollieren. |
| Codex | Anmeldung mit ChatGPT, Lese- und bestätigter Schreibmodus, neuer Thread, Resume nach Neustart, einmalige Freigabe, Ablauf und Abbruch. |
| GitHub | Repo und Branch importieren, Issue-Auftrag bestätigen, Worktree und Checkpoint prüfen, Diff lesen, committen, Push und Entwurfs-PR getrennt bestätigen. |
| Mobile Bedienung | Android-Installation, Startbildschirm, Einhandnavigation, Rückkehr in die Session, Neuladen und App beenden. |
| Funktionen | Datei nach dem Speichern erneut öffnen, Testlauf, Vorschau, Checkpoint und GitHub-Link verifizieren. |
| Automatisierung | Bestaetigung wiederholen und nur einen lokalen Auftrag nachweisen. Beim Netzwechsel läuft der Auftrag weiter. |
| Fehlerbehandlung | Worker im Teststack während eines Laufs stoppen, Abgleich prüfen, Wiederholung bewusst auslösen. Fehlende Berechtigung und Rate-Limit mit Fixture dokumentieren. |
| Betrieb | Privaten HTTPS-Zugang, Installations-Preflight, Neustart, verschlüsselten Restore in separatem Verzeichnis und RPO/RTO prüfen. |
| Erweiterbarkeit | Vorhandene Provider- und API-Fixtures ausführen. Optionalen Provider deaktiviert lassen und gleichen Projektablauf erneut prüfen. |

### Fünf Kernabläufe

1. **Repo öffnen:** Testrepo importieren, erwarteten Branch und SHA vergleichen.
2. **Issue an Codex:** Kontext und Basis prüfen, genau einmal bestätigen, Worktree und Checkpoint nachweisen.
3. **Session fortsetzen:** App beenden, Netz wechseln, DevPilot erneut öffnen und den richtigen Verlauf samt Worktree prüfen.
4. **Datei bearbeiten:** Speichern, erneut öffnen und den Inhalt kontrollieren. Einen zweiten Stand für den Konflikttest verwenden. Offline darf keine neue Schreibaktion entstehen.
5. **Review und Push:** Aktuellen Diff prüfen, Auswahl committen, Zielbranch und SHA bestätigen, Entwurfs-PR separat bestätigen und Link öffnen.

### Abnahmegrenzen dokumentieren

- Testbericht für jeden Pflichtpunkt mit **bestanden**, **fehlgeschlagen** oder **offen** ergänzen. Nur tatsächlich beobachtete Ergebnisse als bestanden markieren.
- Bei PWA-Tests abmelden, App neu öffnen und prüfen, dass private Inhalte und Vorschauen offline nicht erscheinen. Einen ungespeicherten Entwurf behalten, während der Service Worker ein Update anbietet.
- Reboot, Restore und Rollback im separaten Teststack durchführen. Nach dem Restore Session-Metadaten und nicht committete Dateiänderungen erneut prüfen.
- Nutzerwertung und Freigabe durch den Eigentümer separat festhalten. Die funktionale Baseline aus #32 dient als Referenz.

### Ergebnis auf dem Vergleichsstack am 31.12.2026

Gepruefter Stand fuer Vorschau, Touch-Bestaetigung und Wiederaufnahme der Laufansicht ist `8fa76c7`.

| Pruefung | Ergebnis |
| --- | --- |
| Installierte PWA auf dem Motorola beenden und wieder oeffnen | Bestanden, vom Betreiber bestaetigt. |
| Update bei offenem Dateientwurf | Bestanden, vom Betreiber bestaetigt. Das Aktivieren blieb bis zum Speichern gesperrt. Die gespeicherte Datei war nach dem Update verfuegbar. Das Update wurde als Service-Worker-Test im Vergleichsstack angeboten. |
| GitHub-Issue per Touch und ChatGPT-Abo ausfuehren | Im PC-Browser in mobiler Ansicht fuer ein bestehendes und ein frisch importiertes Testprojekt bestanden. Live-Ereignisse, Datei im isolierten Worktree, Diff, Checkpoint und idempotente Bestaetigung geprueft. |
| Abgeschlossenen Lauf erneut oeffnen | Bestanden. Eine WebSocket-Verbindung und eine erfolgreiche GitHub-Statusabfrage beobachtet. |
| Worker-Ausfall und Pi-Neustart | Bestanden im Vergleichsstack. Ein gezielt beendeter Worker fuehrte zum Fehlerstatus ohne automatische Wiederholung. Nach dem Host-Neustart wurde ein echter Abo-Lauf abgeschlossen. |

Die native Worker-Installation aus dem Repository wurde als separate Instanz auf dem Pi geprueft. Der Vorabcheck, die aktivierten Systemd-Dienste, ein echter Abo-Schreibauftrag in einem eigenen Worktree und die Fortsetzung desselben Threads in einem neuen Worker sind bestanden. Die Datei wurde ueber die DevPilot-API verifiziert. Der Zugriff auf den Launcher-Socket von der Workspace-UID wurde abgewiesen. Der schon laufende Vergleichsstack behielt seine Worker-Anbindung. Der fruehere Neustarttest bezog sich auf die manuell installierten Dienste mit demselben Dienstaufbau. Die neue Installer-Instanz wurde nicht separat neu gebootet.

Die Freigabe des Entwurfs-PR steht aus.
