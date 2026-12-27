# Lists of places

`bun run scripts/update-places.ts` writes the three lists and their [UTC extraction date](extracted-on.txt). Don't edit the files by hand.

| File | Content | Layer on `maps.dwd.de` |
|:-----|:--------|:-----------------------|
| `warning-cells.csv` | Municipalities and city quarters with their warning cells | `dwd:Warngebiete_Gemeinden` |
| `municipalities.csv` | Municipalities with their centres, older names included | `dwd:VG250_Gemeinden` |
| `centres.csv` | Centres of quarters, coasts, lakes and newer municipalities, worked out from their outlines | `dwd:Warngebiete_Gemeinden`, `dwd:Warngebiete_Kueste`, `dwd:Warngebiete_Binnenseen` |

Source: Deutscher Wetterdienst (CC BY 4.0). Places and warning areas: © GeoBasis-DE / BKG (data modified). The column `COPYRIGHT` holds the credit of each city quarter, whose boundary comes from the city or from OpenStreetMap contributors. Columns the server doesn't use were left out.
