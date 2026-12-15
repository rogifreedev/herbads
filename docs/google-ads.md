# Google Ads in Herb Ads

## Einmalige Einrichtung

Die Zugangsdaten gelten für das Verwaltungskonto (MCC) der Agentur. Im [Vercel-Projekt Herb Ads](https://vercel.com/rogi-free-s-projects/herbads/settings/environment-variables) die folgenden Werte für Production als **Sensitive** hinterlegen und anschließend neu deployen. Für lokale Entwicklung dieselben Namen in `.env.local` verwenden. Keine dieser Variablen darf das Präfix `NEXT_PUBLIC_` tragen.

| Variable | Wert |
| --- | --- |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Developer Token aus dem API-Center mit Zugriff auf die gewünschten Konten |
| `GOOGLE_ADS_CLIENT_ID` | Client-ID der OAuth-Anwendung mit aktivierter Google Ads API |
| `GOOGLE_ADS_CLIENT_SECRET` | Client-Secret derselben OAuth-Anwendung |
| `GOOGLE_ADS_REFRESH_TOKEN` | Refresh-Token dieser Anwendung für einen Nutzer mit MCC-Zugriff und dem Scope `https://www.googleapis.com/auth/adwords` |

Herb Ads ermittelt die für den OAuth-Nutzer direkt zugänglichen Verwaltungskonten automatisch. Die Auswahl enthält aktive Werbekonten aus allen erreichbaren MCC-Hierarchien. Mehrfach verknüpfte Konten erscheinen einmal. Vor jedem Import prüft der Server die Zuordnung erneut und setzt den [von Google benötigten Header](https://developers.google.com/google-ads/api/rest/auth) für das jeweilige MCC.

Optional begrenzt `GOOGLE_ADS_LOGIN_CUSTOMER_ID` die Auswahl auf ein einziges MCC. Dafür die zehnstellige Kundennummer mit oder ohne Bindestriche eintragen. Ohne diese Einschränkung sollte der OAuth-Nutzer nur Zugriff auf freigegebene Agenturkonten haben. Die optionale Variable `GOOGLE_ADS_API_VERSION` überschreibt die Standardversion `v26`.

Die [Supabase-Migration](../supabase/migrations/20261214102939_google_ads_import.sql) legt Tabellen und Funktionen mit Zugriff für die serverseitige Service-Rolle an. Die App speichert dort keine Google-Zugangsdaten. Angemeldete Mitarbeiter mit Zugang zur internen App können die aktiven Werbekonten des MCC auswählen.

## Import

1. Oben den Herb-Ads-Kunden wählen und **Google Ads → Einstellungen** öffnen.
2. Kontoname und Kundennummer prüfen. Die Liste enthält aktive Werbekonten einschließlich der Konten untergeordneter Manager.
3. Zwischen 1 und 365 abgeschlossene Kalendertage wählen. Die Voreinstellung beträgt 30 Tage. Der Zeitraum endet gestern in der Zeitzone des Kontos.
4. **Importieren** startet einen einmaligen, lesenden Abruf. Bei Erfolg werden Konto und Zeitraum für den Kunden übernommen. Der Import verändert weder Google- noch Meta-Kampagnen.
5. Unter **Google Ads → Kampagnen** erscheint der Zeitraum des letzten erfolgreichen Imports. Ein Klick auf eine Kampagne zeigt die von Google einzeln ausgewiesenen Anzeigen und ihre Anzeigengruppen.

Bei einem erneuten Import ersetzt Herb Ads die Tageswerte des gewählten Kontos im überlappenden Zeitraum. Ältere Tage bleiben gespeichert. Google liefert bei [nach Tagen segmentierten Berichten](https://developers.google.com/google-ads/api/docs/reporting/zero-metrics) keine Zeilen, wenn alle abgefragten Kennzahlen null sind. Kampagnensummen stammen aus dem Kampagnenbericht und können auch dann vorliegen, wenn es keine einzelnen Anzeigenzeilen gibt.

Ein fehlgeschlagener Abruf lässt die zuletzt erfolgreich importierten Daten sichtbar. Bei einem Zeitlimit mit einem kürzeren Zeitraum erneut versuchen. Nach einem harten Abbruch gibt Herb Ads die Importsperre beim nächsten Versuch nach zehn Minuten frei.
