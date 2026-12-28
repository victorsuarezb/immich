# Municipality boundaries

`municipalities-es.json.gz` has the boundaries of the 8,132 municipalities of Spain, used to name the municipality that a photo belongs to instead of the nearest town.

- Source: `administrativeunit` collection of <https://api-features.ign.es>, downloaded on 2026-12-28.
- Attribution: derived from Unidades Administrativas CC-BY 4.0 scne.es (Instituto Geográfico Nacional de España).
- Changes: simplified to 10 m, without the land shared by several municipalities.

Run `node --max-old-space-size=6000 folder-permissions/build-municipalities.mjs` in `server` to update it.
