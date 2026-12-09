# Teamkalender, Phase 4: Externe einladen

Stand 09.12.2026. Grundlage: [kalender-spec.md](kalender-spec.md), Abschnitt 4, und die Entscheidungen aus [kalender-phase0.md](kalender-phase0.md).

## Was gebaut ist

- **Gäste im Termin:** Im Termin-Formular gibt es das Feld „Guests from outside“. Man tippt einen Namen oder eine Mailadresse. Kontakte aus dem CRM mit Mailadresse werden vorgeschlagen, eine neue Adresse geht mit Enter.
- **Versand nur nach Rückfrage:** Nach dem Speichern fragt das CRM „Send the invitation to …?“ mit Vorschau, „Not now“ und „Send“. Nach „Not now“ steht im Termin „Invitation to … not sent yet“ mit denselben Knöpfen.
- **Die Mail:** Absender ist die Person, in deren Kalender der Termin liegt. Verschickt wird sie über kalender@, wie in Test T5. Die Mail ist deutsch, im Firmendesign, mit Firmendaten im Fuß. Sie enthält einen echten Kalenderteil (iMIP), deshalb zeigen Gmail, Outlook und Apple Mail Zusage-Knöpfe.
- **Änderungen:** Werden Zeit, Ort, Titel, Notizen oder Wiederholung geändert, fragt das CRM „Send 2 updates?“. Die Gäste bekommen dann die neue Version.
- **Gast entfernt:** Er bekommt nach Rückfrage eine Absage.
- **Termin abgesagt:** Beim Löschen gibt es das Häkchen „Tell …“, voreingestellt an. Wird es nicht abgehakt, bekommen die Gäste nichts.
- **Antworten:** Die Zusage-Knöpfe antworten an `kalender+<token>@disinfoconsulting.eu`. Jeder Gast hat einen eigenen Token, damit niemand für andere antworten kann. Der Cron-Job liest diese Antworten alle 5 Minuten, trägt sie ein und legt die Mail in den Ordner „Verarbeitet“.
- **Knöpfe in der Mail (seit 10.12.2026):** Unter den Termindaten stehen „Zusagen“, „Vielleicht“ und „Absagen“. Ein Klick öffnet beim Gast eine fertige Antwort-Mail an seine persönliche `kalender+…`-Adresse mit dem Betreff „Zusage: <Titel>“. Der Gast sendet sie nur noch ab, der Cron-Job liest sie wie die anderen Antworten. Was der Gast dazuschreibt, steht im CRM als Kommentar (Mauszeiger auf den Namen). Es sind bewusst Mail-Links und keine Webseite: Vom CRM ist dadurch nichts Neues von außen erreichbar.
- **Für alle sichtbar:** Jeder, der den Termin sehen darf, sieht unter „Who“ die Gäste und ihre Antwort. Private Termine bleiben privat.
- **Am iPhone:** Die Gäste stehen am Ende der Notizen des Termins, mit Status („Anna Muster <anna@kunde.at>: zugesagt“). Im CRM ist diese Liste ausgeblendet.
- **Gäste nur im CRM:** Gäste werden nicht als Teilnehmer auf dem Mailserver gespeichert. So verschickt dein iPhone bei einer Änderung keine eigene, kaputte Server-Einladung (Ansatz 2).

## Was du vor dem Test brauchst

- Den neuen Code auf dem Server. Die Tabellen legt das CRM beim ersten Aufruf selbst an.
- `CALENDAR_MAIL_HOST` in der `.env`. Der Wert ist schon von Phase 0 gesetzt, sonst `mail.disinfoconsulting.eu`.
- Den Cron-Job wie bisher (`cli/calendar-sync.php`). Er liest jetzt auch die Antworten.
- „Automatically Create Folders for Plus Addressing“ bei kalender@ ist aus. Das hast du schon erledigt.

## Testablauf

1. Lege im CRM einen Termin in deinem Kalender an und füge als Gast eine private Gmail-Adresse hinzu. Nach dem Speichern auf „Preview“ und dann auf „Send“ klicken.
2. In Gmail prüfen: Kommt die Einladung an? Sind die Knöpfe Ja, Vielleicht und Nein da? Stimmen Uhrzeit und Ort? Liegt sie im Posteingang und nicht im Spam?
3. In Gmail auf „Ja“ klicken. Nach höchstens 5 Minuten steht im CRM beim Gast „Accepted“, am iPhone in den Notizen „zugesagt“.
4. Im CRM die Uhrzeit ändern und das Update senden. In Gmail muss sich der Termin verschieben und darf nicht doppelt erscheinen.
5. Den Termin im CRM löschen, mit „Tell …“ angehakt. In Gmail muss der Termin als abgesagt erscheinen.
6. Dasselbe mit einer Outlook- oder Hotmail-Adresse und mit Apple Mail/iCloud (Testmatrix der Spezifikation).

## Grenzen

- **Antworten nur über die Knöpfe:** Gezählt werden die Zusage-Knöpfe des Kalenderprogramms und die Knöpfe in der Mail. Schreibt jemand mit „Antworten“ eine normale Mail, geht sie an den Organisator wie jede andere Mail.
- **Betreff der Antwort-Mail:** Ändert der Gast den Betreff so, dass er nicht mehr mit Zusage, Vielleicht oder Absage beginnt, wird die Antwort nicht erkannt.
- **Gegenvorschläge (COUNTER):** Werden nicht ausgewertet.
- **Am iPhone hinzugefügte Gäste:** Gäste, die jemand direkt am iPhone in einen Termin einträgt, laufen weiter über den Mailserver. Das CRM zeigt sie nur an („Guests a phone invited don't hear about changes made here“).
- **Einladungen von außen an euch (Teil B):** Bewusst nicht gebaut. Das CRM dürfte dafür eure persönlichen Postfächer nicht lesen.
