# DevPilot 2.0 QA-Freigabe

Abgleich für #50. Gemergter Ausgangsstand `103ed26`, aktueller Anwendungskandidat `73910b7` in PR #70. Historische Nachweise sind mit ihrem jeweiligen Anwendungsstand gekennzeichnet. Ein Kriterium zählt nur, wenn der gesamte Pflichtumfang durch die vorhandenen Nachweise abgedeckt ist. Offen bedeutet, dass der Nachweis ganz oder teilweise fehlt. Die Werte sind belegte Mindeststände.

[Pi-Abnahme](ACCEPTANCE.md) · [Browser-CI](https://github.com/dobson911/DevPilot/actions/runs/52975492254) · [Issue #50](https://github.com/dobson911/DevPilot/issues/50)

| Bereich | Belegt | Ziel |
| --- | --- | --- |
| ARCH | 6/10 | 8/10 |
| COD | 7/10 | 8/10 |
| GH | 5/10 | 8/10 |
| MOB | 4/10 | 8/10 |
| FUNC | 5/10 | 8/10 |
| AUTO | 4/10 | 8/10 |
| ERR | 3/10 | 8/10 |
| OPS | 4/10 | 8/10 |
| EXT | 3/10 | 8/10 |

## ARCH

Backend- und Adapter-Dokumentation, Pi-Isolationsproben, `check-chat-sessions.mjs`, cgroup- und Sandbox-Tests.

Fest gepinnte Eingangsversionen und vollständige Pflichtsuite auf demselben Stand abgleichen. Pi-Kapazitätsziele oder eine vereinbarte gemessene Kapazitätsgrenze belegen.

- [x] QA-ARCH-01 · P0 – Bestehende App-Struktur, Datenhaltung und API-/Event-Verträge dokumentiert; keine unbegründete Parallelarchitektur.
- [ ] QA-ARCH-02 · P0 – Reproduzierbarer Build mit Lockfile, gepinnten Node/Codex/Image-Versionen, grüner ARM64-Smoke-Test.
- [x] QA-ARCH-03 · P0 – Separater Admin-/Worker-Sicherheitsbereich; Sentinel-Tests beweisen keinen Zugriff auf Host-Secrets oder fremde Projekte.
- [x] QA-ARCH-04 · P0 – Eine maßgebliche Datenquelle je Domäne, Migration transaktional/kompatibel.
- [x] QA-ARCH-05 · P0 – Statusautomaten, Idempotenz, Leases und Recovery durch Integrationstests belegt.
- [x] QA-ARCH-06 · P0 – Automatisierte Unit-/Integration-/Security-/E2E-Suite für P0 grün.
- [x] QA-ARCH-07 · P0 – Keine Nachlässigkeit bei Ressourcen: cgroup/Netzwerk/Prozessgrenzen effektiv getestet.
- [ ] QA-ARCH-08 · P0 – Architektur erfüllt die vereinbarten Pi-Performanceziele oder eine ausdrücklich genehmigte, gemessene Kapazitätsgrenze.
- [ ] QA-ARCH-09 · P1 – Rolling Prozess-Recovery bzw. Upgrade-Probe zeigt keine verlorenen Sessions oder lokalen Änderungen und stabile Adapter-Kompatibilität.
- [ ] QA-ARCH-10 · P2 – Zweite unterstützte ARM64-Konfiguration mit gleicher Installations- und Restore-Qualität dokumentiert.

## COD

Pi-Abo-Turn ohne API-Key, Refresh/Widerruf/Wiederanmeldung, App-Server- und Session-Tests, Arbeitsmodi und expliziter Dateikontext.

Die dynamische Modellliste und die vollständige Capability-Abnahme fehlen. Die Anzeige des Thread-Modells und des unbekannten Restkontingents ist live belegt. Für den funktionalen Reconnect gilt der vereinbarte Browser-Nachweis.

- [x] QA-COD-01 · P0 – Reale offiziell zulässige ChatGPT-Plan-Anmeldung am Zielgerät + erfolgreicher kleiner Turn ohne API-Key.
- [ ] QA-COD-02 · P0 – Modell-/Denkaufwand nur aus tatsächlich unterstützten Settings; gesicherter Account-/Limitstatus oder ehrlich „nicht verfügbar“.
- [x] QA-COD-03 · P0 – Echte persistente Thread-ID, Resume, Rename, Archive, Legacy-Historie ohne erfundene IDs.
- [x] QA-COD-04 · P0 – Streaming/Replay, Handy trennen/wiederverbinden ohne verschwundene sichtbare Events.
- [x] QA-COD-05 · P0 – Fragen/Planen tatsächlich read-only, begrenzte Entwicklung und verständliche Approval-/Interrupt-Behandlung.
- [x] QA-COD-06 · P0 – Neuer Schreibauftrag in korrektem Workspace; bei Stop/Crash/Divergenz keine doppelte Ausführung.
- [x] QA-COD-07 · P0 – Token-Refresh, Rechte-/Limitfehler, Logout, sicherer Neustart und Thread-Resume; kein automatischer Wechsel zu kostenpflichtigem Provider.
- [x] QA-COD-08 · P0 – Kontextvorschau, manuelle Dateiauswahl, sichere Übertragung, Diff/Review mit echten Ergebnissen.
- [ ] QA-COD-09 · P1 – Unabhängiger Review und Thread-Fork in separatem Workspace, Steering falls offiziell unterstützt, Modell-/Quota-Fallback transparent und bewusst.
- [ ] QA-COD-10 · P2 – Zweiter freigegebener Provider funktioniert nach identischem Session- und Sicherheitsvertrag.

## GH

Live-Test mit begrenztem Repository-Token, `check-github-issues.mjs`, privater Touch-Issue- und Draft-PR-Ablauf.

Repo-Umbenennung und Rechtewechsel, leere/offline/stale Repos und vollständige Fehler-/Token-Matrix nachweisen. Live-Review, Git-Fixture für Branchschutz und Divergenz sowie Browser-Bestätigung decken GH-06 ab.

- [x] QA-GH-01 · P0 – Eigene GitHub-App oder begründet minimaler bestehender Token, benannte Repo-Berechtigungen geprüft.
- [ ] QA-GH-02 · P0 – Repos paginiert, Suche, Favoriten, public/private, Repo-Rename und Rechtewechsel korrekt.
- [ ] QA-GH-03 · P0 – Branch-/Default-Branch-Auswahl, Remote-SHA, leerer Repo-/Offline-/Stale-Zustand korrekt.
- [x] QA-GH-04 · P0 – Issue-Liste, Create, Edit, Close/Reopen, Kommentare, Labels; PRs nicht fälschlich als Issues anzeigen.
- [x] QA-GH-05 · P0 – Issue → Codex übernimmt Repo, Issue, Basis-SHA und bestätigten Workspace genau einmal.
- [x] QA-GH-06 · P0 – Git-Status/Stage/Diff/Commit/Push getrennt, protected branch und non-fast-forward sicher.
- [ ] QA-GH-07 · P0 – Kein Token im Workspace, Logs, Git-URL, Browser oder Testfixture; Rate-Limit/403/429-Handling.
- [x] QA-GH-08 · P0 – Vorhandener Draft-PR-/CI-Workflow und GitHub-Link ohne Regression, Push/PR getrennte bestätigte Aktionen.
- [ ] QA-GH-09 · P1 – PR-Liste, Detail, Review- und Check-Status, sichere Konfliktassistenz, optional Remote-Repo-Erstellung mit engster Berechtigung.
- [ ] QA-GH-10 · P2 – Webhook-/CI-Benachrichtigungsintegration ohne ständiges Polling und mit korrekter Secret-/Replay-Prüfung; nur wenn sinnvoll.

## MOB

Motorola-PWA und Dirty-Buffer-Update sowie `check-browser.mjs` für Editor und mobile Oberfläche.

Navigation, Deep Links und Zurück-Taste über alle Kontexte prüfen. Die fünf Kernabläufe und 360/390 px sind im mobilen Chromium belegt. Native Android-Tastatur und gerätespezifische Fälle bleiben separat aufgeführt. Tap-Messung entfällt. Der Eigentümer hat für die Bedienung 4/5 akzeptiert.

- [x] QA-MOB-01 · P0 – Vier globale Menüs, vier Projekt-Tabs, ein Hauptinhalt; weitere Bestandstools auffindbar.
- [ ] QA-MOB-02 · P0 – Repo, Branch, Workspace, Session bleiben beim Wechsel konsistent; Deep Links/Zurück-Taste führen in denselben Kontext.
- [ ] QA-MOB-03 · P0 – Tests auf realem Motorola/Android Chrome, 360 und 390 px ohne Seitenscroll/Überlappung; Tastatur verdeckt keinen kritischen CTA.
- [ ] QA-MOB-04 · P0 – Start zeigt Weiterarbeiten/Inbox statt Pflicht-Dashboard; letzter Kontext mit maximal zwei Aktionen erreichbar.
- [x] QA-MOB-05 · P0 – Fünf Hauptaufgaben (Repo öffnen, Issue→Codex, Session fortsetzen, Datei ändern, Review/Push) ohne Hilfe abgeschlossen.
- [x] QA-MOB-06 · P0 – Editor bleibt bei Dirty Buffer/Agent-Schreiblock sicher, Konflikt-Dialog nachvollziehbar.
- [ ] QA-MOB-07 · P0 – Lade-, Leer-, Fehler-, Offline- und Reconnect-Zustände ohne tote Buttons, Status semantisch/zugänglich.
- [x] QA-MOB-08 · P0 – Nutzerwertung mindestens 4/5. Bedienung und Sicherheit bei Editor und Bestätigungen funktional vergleichen. Tap-Messung entfällt.
- [ ] QA-MOB-09 · P1 – Globale Suche, Quick Actions und mobile Tastatur-/Accessibility-Verbesserungen geprüft; auf Tablet/Desktop aufklappbarer Editor/Agent.
- [ ] QA-MOB-10 · P2 – Zusätzlicher Browser/iOS-Test bei verfügbarer Hardware und nachgewiesene gleichwertige Bedienbarkeit.

## FUNC

Browser-CI, GitHub-Integrationstests und Pi-Live-Review mit Abo-Worker.

Vollständige Editor- und Bestandstool-Regression, Berechtigungsprüfung für Kontextanhänge und fünf durchgehende Kernabläufe auf dem ursprünglichen Zielgerät zusammen belegen.

- [x] QA-FUNC-01 · P0 – Lokales Projekt erstellen und GitHub-Repo direkt auswählen/öffnen.
- [x] QA-FUNC-02 · P0 – Projekt-/Branch-/Workspace-Verwaltung, Issues und Status.
- [ ] QA-FUNC-03 · P0 – Texteditor: Dateibaum, Syntax, Tabs, Search, Save, Dateioperationen, Version-Konfliktschutz.
- [x] QA-FUNC-04 · P0 – Persistente Codex-Sessions und mindestens read-only Plan + Entwicklungs- und Reviewpfad.
- [x] QA-FUNC-05 · P0 – Einheitliche Diff-/Checkpoint-/Commit-/Push-/Draft-PR-Aktionen.
- [ ] QA-FUNC-06 · P0 – Bestehende Tests/Preview/Terminal/Deploy/Regeln/Benachrichtigungen weiter erreichbar, Regression geprüft.
- [ ] QA-FUNC-07 · P0 – Kontextanhänge (Text/Dateiauswahl) mit Vorschau und Berechtigung; AGENTS.md/README gezielt editierbar.
- [x] QA-FUNC-08 · P0 – Fünf vertikale Kernabläufe über echtes Testrepo/Pi gezeigt, ohne notwendiges manuelles SSH im Alltag.
- [ ] QA-FUNC-09 · P1 – Vorlagen/Ideen-Chat, projektweite Suche, unabhängiger Review, Secrets-Profile und Abhängigkeitsdiagnose komplett abgenommen.
- [ ] QA-FUNC-10 · P2 – Ein zusätzlicher optionaler Workflow (Sprache/Screenshot oder weiterer Provider) sicher integriert, nicht bloß ein Button.

## AUTO

Bestätigter Issue-Lauf, Checkpoint und Regressionstests für Wiederholung, SQLite-Lease und einmaligen Reparatur-Folgeauftrag.

Kontext und Ausschluss von Geheimdateien, projektbezogene Testprofilvorschläge, Diff-basierte Textvorschläge sowie Opt-in und Wiederanlauf in Kombination prüfen.

- [x] QA-AUTO-01 · P0 – Beim bestätigten ersten Schreibauftrag genau ein lokaler Worktree, Basis-SHA und Name vorgeschlagen.
- [ ] QA-AUTO-02 · P0 – Kontext aus Issue/Repo/Dateiauswahl vor Übernahme angezeigt; keine Geheimdateien automatisch senden.
- [x] QA-AUTO-03 · P0 – Vor Agent-Schreibturn vorhandener Checkpoint-Mechanismus geprüft, Dirty Buffer geschützt.
- [ ] QA-AUTO-04 · P0 – Projektspezifische Testprofile erkannt/vorgeschlagen, erst nach bestätigter Konfiguration ausgeführt.
- [x] QA-AUTO-05 · P0 – Fehlerhafte Tests → verständliche Analyse → Nutzer kann reparieren lassen; begrenzter Folgeauftrag, kein Endlosloop.
- [ ] QA-AUTO-06 · P0 – Commit-/PR-Texte mit aktuellem Diff als Vorschlag, nur Nutzer bestätigt Veröffentlichung.
- [x] QA-AUTO-07 · P0 – Persistente Job-Lease, max. 1 aktiver Agent default, Retry ohne doppelte Ressourcen oder GitHub-Operationen.
- [ ] QA-AUTO-08 · P0 – App-Schließen/Reconnect/Restart erzeugen keinen unbeabsichtigten Job-Stop oder Replay; Aktivitäten/Benachrichtigungen opt-in.
- [ ] QA-AUTO-09 · P1 – Opt-in Routineaufgaben (z.B. wöchentliche read-only Paket-/Testprüfung), Quota/Deadline/Concurrency/Stop-Regeln, Ergebnis-Inbox und Audit.
- [ ] QA-AUTO-10 · P2 – Wiederverwendbare Workflow-Profile mit mehreren abhängigen, begrenzten Aufgaben, stets ohne automatische Produktivveröffentlichung.

## ERR

Dateikonflikt in der Browser-Suite und verschlüsselter Pi-Restore mit Session und uncommitteter Datei.

Die kombinierte Fehlermatrix für Auth, Timeout, 429 und Git-Arbeitsbaum bleibt offen. Der frühere Worker-Ausfall und der isolierte Prozessabbruch beim Push belegen zusammen ERR-05.

- [ ] QA-ERR-01 · P0 – Normalisierte Fehlercodes + kurze deutsche Meldung + nächste Handlung + Request-ID; redigierte Diagnose.
- [ ] QA-ERR-02 · P0 – Echte Tests: OpenAI/GitHub Auth abgelaufen, denied, offline, timeout, 429/Limit; außer erlaubten Retries keine blinden Wiederholungen.
- [ ] QA-ERR-03 · P0 – Git-Konflikt, dirty worktree, Branch-Divergenz, stale head; keine destructive Auto-Lösung.
- [x] QA-ERR-04 · P0 – Dateiversionskonflikt 409, Vergleich oder bewusst Reload, kein Überschreiben.
- [x] QA-ERR-05 · P0 – Pi-Prozesscrash bei Turn/Job/Push: Ergebnis unbekannt sichtbar als recovery_required, Reconcile statt Replay.
- [ ] QA-ERR-06 · P0 – Fehler in Tests/Preview/Deployment zeigen Exit-Code, redigierte Logs, Reparatur-/Stop-/Rollback-Option.
- [ ] QA-ERR-07 · P0 – Sicherheitsblock, voller Speicher, fehlende ARM64-/cgroup-Voraussetzungen führen zu konkreter Diagnose und sicherem Halt.
- [x] QA-ERR-08 · P0 – Wiederherstellung aus Testbackup inkl. uncommitted Änderungen und Session-Metadaten belegt.
- [ ] QA-ERR-09 · P1 – Geführte Diagnose mit überprüfbarem, redigiertem Support-Export, Lösungsassistent für Git/Test/Runtime ohne unautorisierte Ausführung.
- [ ] QA-ERR-10 · P2 – Gezielte Fault-Injection-Matrix für zusätzliche Provider- und Infrastrukturstörungen grün.

## OPS

Privates HTTPS, Abo-Anmeldung, PI-UPDATE, PI-ARTIFACT und PI-ROLLBACK.

Preflight-Abdeckung, Installationswiederholung/Resume, Diagnosefehler, geführten ersten echten Testturn, privaten Zugriff nach Neustart und Backup-Benachrichtigung samt Fehlerfällen nachweisen.

- [x] QA-OPS-01 · P0 – Read-only Preflight auf realem Pi: OS/ARM64, RAM/Disk, Clock/DNS/TLS, Docker/Compose/Tailscale, cgroup/Isolation, Codex-Version.
- [ ] QA-OPS-02 · P0 – Installationsleitfaden bzw. freigegebener idempotenter Installer mit Dry Run; keine Root-/Portfreigabe ohne Grund.
- [x] QA-OPS-03 · P0 – Separater DevPilot-Login, privates HTTPS und sichere Secrets, kein Pflicht-API-Key.
- [ ] QA-OPS-04 · P0 – Geführter Verbindungsassistent: Pi → GitHub → Codex → erster echter Testturn; optionale Provider überspringbar.
- [x] QA-OPS-05 · P0 – Offizieller Loginprozess auf tatsächlichem Browser-Host dokumentiert; bei nötig einmaliger Rechner/SSH-Loopback statt falscher mobiler Login-Versprechen.
- [ ] QA-OPS-06 · P0 – Arbeitsalltag ohne SSH, nach Reboot ist App über private URL erreichbar; Health/Readiness sichtbar.
- [ ] QA-OPS-07 · P0 – Konsistentes verschlüsseltes Backup, Aufbewahrung, Benachrichtigung, Wiederherstellung getestet; Secrets reauth statt ungeschützt exportieren.
- [x] QA-OPS-08 · P0 – Gesteuertes manuelles Update mit versioniertem Image, Backup, Migration/Health, dokumentierter getesteter Rollback; keine automatische Major-Version.
- [ ] QA-OPS-09 · P1 – Geführter Update-Assistent mit Vorprüfung, Wartungsstatus, signatur-/digestgeprüften Artefakten, Upgrade-Protokoll und bestätigtem Rollback (außerhalb des Agent-Workers).
- [ ] QA-OPS-10 · P2 – Neuinstallation und Wiederherstellung auf zweitem freigegebenem Pi oder Ersatzdatenträger erfolgreich gemessen.

## EXT

Codex-App-Server-Adapter und Protokoll-Fixtures, GitHub-Fixtures und dokumentierter Worker-Rollback.

Laufzeitvalidierung und Versionierung der Schnittstellen, Provider-Kompatibilität, Connector-Berechtigungen und untrusted Projektregeln einzeln belegen.

- [ ] QA-EXT-01 · P0 – Gemeinsame typisierte und zur Laufzeit validierte Contracts, sauberer Modulzuschnitt.
- [x] QA-EXT-02 · P0 – Codex-Adapter vom UI/Store getrennt; Capability-Probe und Versionserkennung.
- [x] QA-EXT-03 · P0 – GitHub-Adapter mit Verträgen und Mocks, nicht direkt im Client verankert.
- [ ] QA-EXT-04 · P0 – Event- und Datenmodelle versioniert; unbekannter Provider-Event sicher behandelt.
- [ ] QA-EXT-05 · P0 – Bestehende Provider/Module kompatibel, optionale Features via Konfiguration/Flags, keine Duplikat-Implementierung.
- [x] QA-EXT-06 · P0 – Dokumentierter Adapter-Vertrag, Testfixtures und Upgrade-/Rollback-Strategie.
- [ ] QA-EXT-07 · P0 – Security-by-design: jeder neue Connector mit minimalem Scope, kein Zugriff auf Host-Secrets, klare Approval-Grenzen.
- [ ] QA-EXT-08 · P0 – Project Rules/AGENTS.md und Profile versionierbar, fremde Anweisungen bleiben untrusted.
- [ ] QA-EXT-09 · P1 – Geprüfte Skills-/MCP-Verwaltung (read-only Testserver, pin/review, Sperren/Deaktivieren, getrennte Tokens), mindestens ein sicherer Ausbau demonstriert.
- [ ] QA-EXT-10 · P2 – Weiterer Provider oder Plugin erfolgreich gegen dieselben Vertrags- und Security-Tests integriert.

## Zusatzgates für 2.0

| Gate | Stand |
| --- | --- |
| PWA-01/02 | Android-Installation, Browserzugriff, privates HTTPS und separater Login belegt. |
| PWA-03/04/07 | Teilbelegt durch Browser- und Mobiltests. Vollständigen Cache-Sentinel, Login/Logout und Crash-Matrix auf Zielstand zuordnen. |
| PWA-05/06 | Mobilansicht und Update mit offenem Editor belegt. Gerätematrix und alte/neue API-Clients mit Rollback ergänzen. |
| PWA-08 | Blockiert durch fehlende Pflichtnachweise und Eigentümerfreigabe. |
| W20-01/02 | ARM64-Preflight, privater QR und Anbieterpfad belegt. Installationsabbruch/Resume und vollständigen Negativtest ergänzen. |
| W20-03 | Verbindungsdiagnose belegt. DNS-, TLS-, Auth-, Speicher- und Dienstfehler samt Redaction vollständig prüfen. |
| W20-04 | Verschlüsselter Restore, Session/Worktree und RTO belegt. Falscher Schlüssel, abgeschnittenes Archiv und vorhandenes Restore-Ziel wurden abgewiesen. Speichermangel und RPO-Zuordnung ergänzen. |
| W20-05 | Update, isolierter Rollback, früherer Pi-Reboot und Dry-run-Uninstall belegt. Fehler beim Start eines isolierten Kandidaten und Wiederanlauf des alten Backends aus einer separaten Sicherung geprüft. Ein gestarteter, aber ungesunder Kandidat wurde ebenfalls isoliert geprüft und zurückgenommen. |

Die formale Freigabe erfordert alle Pflichtnachweise, eine Nutzerwertung von mindestens 4/5 und die separate Eigentümerfreigabe. Status bleibt offen.

## Ergänzende Fehlertests am Pi und Adaptertests

- Anwendungskandidat `575cf37`, Raspberry Pi 4B, Docker Rootless. Der Preflight wies eine abweichende Commit-ID, eine öffentliche URL und ein fehlendes Datenverzeichnis ab.
- Die Restore-Prüfung wies einen falschen Schlüssel, ein abgeschnittenes Archiv und ein bereits vorhandenes Ziel ab. Bei falschem Schlüssel und unvollständigem Archiv entstand kein Restore-Ziel. Der Marker im vorhandenen Ziel blieb erhalten.
- Ein isolierter Kandidat ohne konfiguriertes Admin-Passwort beendete sich beim Start mit Exitcode 1. Mit dem vorherigen Backend-Image und einer weiteren isoliert wiederhergestellten Kopie waren danach Anmeldung und Projektliste erreichbar. Der Vergleichsstack antwortete weiterhin.
- `check-codex-app-server.mjs`, `check-codex-adapter.mjs` und `check-claude-adapter.mjs` lokal auf `b8facfd` erneut bestanden. Browser-CI [52975947950](https://github.com/dobson911/DevPilot/actions/runs/52975947950) ist grün.
- Die Nachweise decken Teilpunkte der Pflichtkriterien ab. Die Mindeststände bleiben bis zur vollständigen Prüfung der jeweiligen Kriterien bestehen.

## Mobile Browser-Nachprüfung für 6f3c7e3

Der Eigentümer hat für die funktionale Nachprüfung Chromium mit mobilem Viewport akzeptiert. Die Prüfung lief am echten Pi-Vergleichsstack mit dem privaten Testrepo. Bestehende Android-Abnahmen bleiben separat im Abnahmeprotokoll nachvollziehbar.

| Kernablauf | Ergebnis |
| --- | --- |
| Repo öffnen | Privates Repo per Touch aus der Oberfläche importiert und im Projekt geöffnet. Die Browser-Suite prüft zusätzlich die Auswahl eines Branches mit angezeigtem SHA. |
| Issue an Codex | Test-Issue geöffnet, Basisvorschau und isolierten Schreibauftrag bestätigt. Echter ChatGPT-Abo-Lauf abgeschlossen und erwartete Datei im Review sichtbar. Test-Issue anschließend wieder geschlossen. |
| Session fortsetzen | Abgeschlossenen Lauf über Deep Link geöffnet, in die Einstellungen gewechselt und über Browser-Zurück zu Session und Review zurückgekehrt. |
| Datei bearbeiten | README in einem separaten Testimport bearbeitet, lokal gespeichert, Seite neu geladen und Änderung erneut gelesen. |
| Review und Push | Vorhandenen Testlauf und Entwurfs-PR geöffnet. Push erst nach Bestätigung gesendet und denselben bereits veröffentlichten SHA bestätigt. Der vorhandene PR-Link blieb erreichbar. Frühere Live-Tests belegen separat den ausgewählten Commit und das Erstellen des Entwurfs-PR. |

Ein langer Git-Wert verursachte horizontalen Überlauf und verdrängte die Navigation aus dem sichtbaren Bereich. `6f3c7e3` korrigiert den Zeilenumbruch. Der Browser-Test mit langem Branchnamen und SHA sowie die Live-Nachprüfung bei 360 und 390 px sind grün. [Browser-CI 52977212234](https://github.com/dobson911/DevPilot/actions/runs/52977212234).

Das aktualisierte Linux-ARM64-Artefakt für `6f3c7e3dec6580db3a5b3a7be1b7b2a4eea5a83b` wurde exportiert. Manifest, Archiv und installierte Image-IDs stimmen überein. Manifest-SHA256 `60f8b3c74d94ff653e8f7af534eba4c1af7c7441fa6573bb35ca295dea3c02fe`.

## GitHub-Push-Recovery und Health-Rollback

- `53c164a` speichert den bestätigten Push vor dem Remote-Schreibzugriff in SQLite. Nach einer Unterbrechung zeigt der Review den Abgleich an. Der Abgleich liest den Zielbranch, ohne den Push zu wiederholen. Push und Entwurfs-PR bleiben bis zum Abgleich gesperrt. Ist GitHub nicht erreichbar, bleibt der Eintrag für einen weiteren Abgleich erhalten.
- `check-github-projects.mjs` prüft HTTP 401, 403 und 429 ohne Start eines Git-Schreibbefehls. Die Fixture prüft geschützte und divergente Branches, fehlende Antwort nach einer angenommenen Remote-Änderung und einen tatsächlich beendeten Testprozess am Beginn des Pushs. Windows und Raspberry Pi ARM64 bestanden. Der Browser-Test prüft Wiederaufnahme und Abgleich nach Neuladen.
- Ein zusätzliches isoliertes Bare-Repository auf dem Pi verweigerte einen Non-Fast-Forward und einen durch einen Server-Hook geschützten Branch. Beide Ziel-SHAs blieben erhalten.
- Ein isolierter Kandidat auf dem Pi startete und antwortete auf seiner Testadresse. Der reguläre Health-Check erreichte ihn absichtlich nicht und meldete `unhealthy`. Anschließend wurde der frühere Backend-Stand mit einer separat wiederhergestellten Sicherung gestartet. Anmeldung und Projektliste waren erreichbar. Der Vergleichsstack blieb verfügbar.
- Diese Nachweise schließen einzelne Punkte in #50. Die übrigen Pflichtnachweise und die separate Freigabe bleiben offen.

## Abgleich des Release-Kandidaten nach PR #69

- ARCH-04 und ARCH-06. `103ed26` ist mit der automatisierten Suite, transaktionalen SQLite-Migration und isoliertem Restore belegt. [Browser-CI](https://github.com/dobson911/DevPilot/actions/runs/52980839919) · [ARM64-Runtime](https://github.com/dobson911/DevPilot/actions/runs/52980839871) · [Compose und Restore](https://github.com/dobson911/DevPilot/actions/runs/52980839848).
- COD-04. Den WebSocket während eines echten Abo-Turns im mobilen Chromium getrennt. Der Auftrag lief serverseitig bis zum Abschluss. Nach Wiederverbindung wurden die fehlenden Ereignisse ab der letzten Sequenznummer genau einmal angezeigt. Session und Lauf blieben identisch. Der Browser-Nachweis ist für den funktionalen Reconnect vereinbart.
- MOB-01 und MOB-08. Vier Hauptmenüs, vier Projekttabs und die zusätzlichen Projektwerkzeuge sind in der mobilen Browser-Abnahme belegt. Der Eigentümer hat 4/5 akzeptiert. Editor, Dirty-Buffer und getrennte Sicherheitsbestätigungen wurden funktional nachgeprüft.
- OPS-01. Read-only Pi-Preflight mit OS, ARM64, RAM, Speicher, synchronisierter Uhr, funktionierendem GitHub-DNS und HTTPS, privater Tailscale-URL, Docker Rootless, Compose, cgroup v2 und Codex 0.180.0. Die frühere Isolationsprobe belegt die Ressourcen- und Netzwerkgrenzen.
- ERR-02. PR #70 ergänzt sichere Statusmeldungen und Test-Fixtures für Codex-Timeouts, Nichterreichbarkeit, Zugriff und Kontingentlimits. Wiederholung des Turns und Wechsel der Authentifizierungsart wurden in den Fixtures ausgeschlossen. Die kombinierte Anbieter- und GitHub-Fehlermatrix bleibt teilweise offen. [Browser-CI 73910b7](https://github.com/dobson911/DevPilot/actions/runs/53128342357) · [ARM64-Runtime 73910b7](https://github.com/dobson911/DevPilot/actions/runs/53128604880).
- Release-Grenze. 8/10 je Bereich sind noch nicht erreicht. Beispielsweise fehlen die dynamische Modellliste, die Android-Tastaturprüfung und der Nachweis für vorgeschlagene Projekt-Testprofile. Tag und Produktivwechsel bleiben bis zu den vollständigen Pflichtnachweisen offen.

### Pi-Nachweis für 73910b7

Die Browser-, ARM64-Runtime- und [Compose-/Restore-CI](https://github.com/dobson911/DevPilot/actions/runs/53128757102) bestanden. Der Kandidat startete auf dem Pi aus einer separaten Kopie der verschlüsselten Testsicherung. Ein Login mit fünf Zeichen wurde abgewiesen. Mit sechs Zeichen waren Projekte erreichbar. Vorhandene Sessions und SQLite-Integrität wurden geprüft.

Der Export für das Codex-Compose-Profil umfasst Backend mit Docker-CLI, Frontend, Modell-Gateway sowie Projekt- und Codex-Runtime. Die Docker-CLI des Backend-Images startete auf ARM64. Archiv, Manifest und fünf installierte Image-IDs wurden für `73910b7c39533471ff9f525e5a99ca60ec3806ad` verifiziert. Manifest-SHA256 `4ac26310f86c43d5c134413a7c3d83b46de623d3904156e4e0f81827dfcfc21c`.
