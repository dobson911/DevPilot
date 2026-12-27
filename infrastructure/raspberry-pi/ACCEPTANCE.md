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
