# Social Media Toolkit + Instagram Media Sorter (Firefox)

Auto-Liker-Einstellungen werden lokal gespeichert. Firefox Sync ist nur mit optionaler Datenfreigabe möglich.

Voraussetzung: Firefox Desktop 142 oder neuer. Android wird nicht unterstützt.

[English](README.md) | [Datenschutz](PRIVACY.md) | [Sicherheit](SECURITY.md) | [Changelog](CHANGELOG.md)

Version 2.9.18; Zusammenschluss der gelieferten Social Media Toolkit 2.6.108 und Instagram Media Sorter 1.0.27.

## Funktionsumfang

- Instagram: Blockliste, automatisches/manuelles Blockieren, Kommentar-Buttons, Media Sorter auf Profilen (Fotos, Videos, Datumsreihenfolge, Alle laden).
- X: Bulk Blocker.
- TikTok: Bulk Blocker und Auto-Liker.
- Twitch: Bulk Blocker mit Sammel-Buttons im Chat.
- Ein Popup: Instagram > Bulk Blocker / Media Sorter, X > Bulk Blocker, TikTok > Bulk Blocker / Auto-Liker, Twitch > Bulk Blocker.
- Das Popup startet auf der Plattform des aktiven Tabs; außerhalb der vier Seiten auf dem zuletzt geöffneten Bereich.
- Fehlt beim Start der Blockierung ein Tab der Zielseite, wird die Seite inaktiv im Hintergrund geöffnet.

## Wichtige Hinweise zu Daten und Installation

- Die Hauptversion behält die **ID `social-media-blocker@local`**. Ein echtes signiertes Update unter dieser ID kann die vorhandene Toolkit-Blockliste übernehmen.
- **Die Media-Sorter-Einstellungen der alten eigenständigen Erweiterung lassen sich aufgrund separater Firefox-Speicherbereiche nicht automatisch übernehmen.** In v2.7.4 lassen sich die Werte aber manuell per JSON importieren (siehe CHANGELOG.md, Version 2.7.4).
- `*-test.xpi` verwendet eine **andere Test-ID** und hat deshalb einen leeren Datenbestand. Der Test ist isoliert und ist **kein Update** für das bisherige Toolkit.
- Beide bisherigen Erweiterungen während des Tests **deaktivieren, nicht deinstallieren**. Insbesondere sonst doppelte Skript-Injektion/Buttons möglich.
- Firefox Release benötigt eine signierte XPI für eine dauerhafte Installation. Unsigned XPI nur temporär unter `about:debugging#/runtime/this-firefox` laden. Die Signierung ist hier nicht durchgeführt.
- Eigene Einstellungen/Blocklisten sichern, bevor ein altes Add-on gelöscht wird. Das Entfernen einer Firefox-Erweiterung kann ihre Storage-Daten löschen.
- Installiert man die Test-ID und später die Haupt-ID, werden Testdaten nicht automatisch übernommen.

## Reproduzierbarer XPI-Build

Voraussetzung: Python 3.9 oder neuer, keine zusätzlichen Python-Pakete.

```sh
python scripts/build_xpi.py
```

Das Paket und seine SHA-256-Prüfsumme werden unter `dist/firefox-social-media-toolkit-<version>.xpi` und `dist/firefox-social-media-toolkit-<version>.xpi.sha256` erzeugt. Die Version stammt aus dem Manifest; vorhandene Dateien werden nicht überschrieben. `build-files.json` definiert explizit alle Paketdateien. Bei neuen Laufzeitdateien oder einer ausgewählten Projektlizenz muss die Liste aktualisiert werden. Der Build ist unsigniert und dient der Prüfung. Die dauerhafte Installation in Firefox erfordert eine Signierung. Identische Eingabedateien erzeugen identische ZIP-Bytes; die Firefox-Signierung ist ein separater Schritt.

## Tests

Mit Node.js 22+ im Quellordner: `node --test tests/*.test.mjs` und zusätzlich `node tests/instagram-plus-performance.mjs` etc. Alle `.mjs` unter `tests/` können einzeln ausgeführt werden.

## Einschränkungen

- DOM-Verhalten kann sich durch Instagram, X und TikTok jederzeit ändern.
- Ein Live-Test in einer angemeldeten echten Firefox-Sitzung und eine Langzeit-RAM-Messung stehen noch aus. "Kein Memory Leak" ist deshalb **nicht** belegt.
- Sortierung basiert auf dekodierten Instagram-Post-IDs (Erstellungszeit-Schätzung), nicht auf einem offiziellen Instagram-Sort-API.

## Instagram Media Sorter: Engagement und Sammelladen

Likes, Kommentare und Views werden aus verfügbaren Seiten- und Netzwerkmetadaten übernommen. Nach Wahl einer Engagement-Sortierung oder Klick auf „Alle laden“ werden fehlende Beitragsdaten unabhängig von Sortierung und Filter fortlaufend abgefragt. Ein Profilabruf mit HTTP 404 führt zum Einzelabruf. Weitere Gruppen von bis zu 12 Beiträgen werden automatisch verarbeitet, auch während und nach der Paginierung. Zwischen Einzelabrufen liegen mindestens 750 ms; pro Profil-Tab läuft jeweils nur eine Anfrage gleichzeitig. Es gibt keine Garantie für eine von Instagram akzeptierte Abrufrate. HTTP 401/403/429 und sonstige Abruffehler stoppen weitere Anfragen; einzelne Beitrags-404 werden übersprungen. Explizites Stoppen bleibt bis zum manuellen Neustart bestehen. „Abbrechen“ beim Sammelladen stoppt beide Abrufe. Beim Profilwechsel wird der alte Abruf beendet. Hintergrund-Tabs können gedrosselt werden; nach Tab-Schließung läuft kein Abruf weiter.

Beim Hover oder Tastaturfokus werden Views unten rechts angezeigt, ohne native Likes und Kommentare zu verändern. Unbekannte Werte bleiben unbekannt („n/v“). Auch Fotos werden beim aktivierten Abruf geprüft, sofern Instagram Werte liefert.

## Versionshistorie

Alle Versionsnotizen stehen in [CHANGELOG.md](CHANGELOG.md). Neue Releases werden ausschließlich dort ergänzt. Die separate [Migrationsanleitung](MIGRATION-2.9.0.md) beschreibt den Viewer-Import.

## Private Fenster

Die öffentliche Release-Kandidatenversion ist in privaten Firefox-Fenstern nicht verfügbar. Damit wird eine Vermischung von privaten und normalen Browserdaten im gemeinsamen Erweiterungsspeicher verhindert. Unterstützung für private Fenster setzt eine gesondert geprüfte Speichertrennung voraus.

