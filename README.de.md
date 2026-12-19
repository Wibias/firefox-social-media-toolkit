# Social Media Toolkit

Die [GitHub-Vorabversionen](https://github.com/Wibias/firefox-social-media-toolkit/releases) bieten ab Version 2.11.3 die unsignierte XPI direkt zum Download an. Zum temporären Testen in `about:debugging#/runtime/this-firefox` **Temporäres Add-on laden** wählen und die XPI öffnen. Für eine dauerhafte Installation in regulärem Firefox ist weiterhin eine Mozilla-Signatur erforderlich.
Auto-Liker-Einstellungen werden nur lokal gespeichert und nicht synchronisiert.

Voraussetzung: Firefox Desktop 142 oder neuer. Android wird nicht unterstützt.

[English](README.md) | [Datenschutz](PRIVACY.md) | [Sicherheit](SECURITY.md) | [Changelog](CHANGELOG.md)

## Funktionsumfang

- Instagram: Blockliste, automatisches/manuelles Blockieren, Kommentar-Buttons, Media Sorter auf Profilen (Fotos, Videos, Datumsreihenfolge, Alle laden) und optionales automatisches Sammeln sichtbarer Likes beim Scrollen.
- X: Bulk Blocker.
- TikTok: Bulk Blocker und Auto-Liker.
- Instagram, X und TikTok: optionale lokale Kommentar-Prüfung, die Kommentare mit Beleidigung, Drohung, Hassrede oder Spam-Verdacht nur markiert. Sie blockiert oder meldet nichts automatisch und lässt sich im Popup ausschalten.
- Twitch: Bulk Blocker mit Sammel-Buttons im Chat.
- Ein Popup: Instagram > Bulk Blocker / Media Sorter, X > Bulk Blocker, TikTok > Bulk Blocker / Auto-Liker, Twitch > Bulk Blocker.
- Das Popup startet auf der Plattform des aktiven Tabs; außerhalb der vier Seiten auf dem zuletzt geöffneten Bereich.
- Fehlt beim Start der Blockierung ein Tab der Zielseite, wird die Seite inaktiv im Hintergrund geöffnet.
- Beim Ausschalten der Likes-Sammlung verfallen wartende Einträge und Wiederholungen. Entfernte Accounts entfallen auch in laufenden Warteschlangen. Wird der gerade bearbeitete Account entfernt, stoppt der Auftrag dieser Plattform. Eine bereits gesendete Anfrage kann noch abgeschlossen werden.

## Installation und Upgrade

Die Add-on-ID `social-media-blocker@local` bleibt unverändert. Sichere Blocklisten und Einstellungen. Nutze für temporäre Tests ein separates Profil und deaktiviere überlappende Add-ons, statt sie zu deinstallieren. In Firefox Release ist eine signierte XPI für die dauerhafte Installation erforderlich. Zum temporären Test `manifest.json` unter `about:debugging#/runtime/this-firefox` laden.

### Einstellungen eigenständiger Add-ons übernehmen

Firefox trennt die Daten verschiedener Add-on-IDs. Alte Media-Sorter-Einstellungen lassen sich per JSON in den Media-Sorter-Einstellungen importieren. Für den alten Blob Media Viewer unter `about:debugging#/runtime/this-firefox` die Erweiterung untersuchen und das JSON aus ihrer Konsole kopieren:

```js
JSON.stringify(await browser.storage.local.get({enabledSites: [], extractDebug: false}), null, 2)
```

Unter **Media Viewer → Import / export settings** das JSON einfügen, **Import settings** drücken und die benötigten Domains freigeben. Der Import führt Einstellungen zusammen und schaltet nicht automatisch alle Websites frei. Lade betroffene Seiten neu und prüfe das Ergebnis, bevor du das alte Add-on entfernst.

### Media Viewer bedienen

Aktiviere die aktuelle Domain oder ausdrücklich **All websites**. Öffne Medien über **↗** neben einem Fund oder gesammelt mit **Open all in new tabs** im Viewer-Popup. Ist **All websites** an, schalte eine einzelne Seite über **This site** aus, um nur diese Domain auszuschließen; ist es aus, aktiviere Domains einzeln, und die Listen lassen sich mit **Remove** / **Include** verwalten. `Alt+Shift+I` öffnet den ersten Fund. Zoome mit Mausrad oder +/−. Ein Doppelklick wechselt zwischen Einpassen und 100 %. `0` oder `R` setzt den Zoom zurück, die Pfeiltasten springen im Video fünf Sekunden. Nicht jede Quelle ist in Originalauflösung verfügbar.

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

Alle Versionsnotizen stehen in [CHANGELOG.md](CHANGELOG.md). Die Upgrade-Hinweise stehen oben.

## Private Fenster

Die öffentliche Release-Kandidatenversion ist in privaten Firefox-Fenstern nicht verfügbar. Damit wird eine Vermischung von privaten und normalen Browserdaten im gemeinsamen Erweiterungsspeicher verhindert. Unterstützung für private Fenster setzt eine gesondert geprüfte Speichertrennung voraus.

