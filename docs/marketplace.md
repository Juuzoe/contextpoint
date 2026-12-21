# Marketplace listing

Checked on 21 December 2026 at https://marketplace.visualstudio.com/items?itemName=valten-studio.contextpoint and through the Marketplace gallery API (`extensionquery`), by item name and by a search for "contextpoint".

## Listing

- The listing exists and is public.
- Name: Contextpoint.
- Version shown: 1.1.0. It is the only version on the listing.
- Published 8 August 2026 at 10:50 UTC. Last updated 8 August 2026 at 10:59 UTC.
- Installs: 2.

## Publisher

- Marketplace publisher ID: `valten-studio`. Display name: Maksym Gavrylenko (verified).
- `package.json` names `valten-studio`. The two match.
- `checkpoint-dev` is out of date. The item names `checkpoint-dev.contextpoint` and `checkpoint-dev.checkpoint` return no results, and the search for "contextpoint" returns only `valten-studio.contextpoint`.
- No tracked file in this repository mentions `checkpoint-dev`. `package.json` moved to `valten-studio` in the Release 1.0.0 commit (e319483, 3 August 2026).

## Work from 10 December 2026

- The published 1.1.0 leaves it out.
- The listing was last updated on 8 August 2026.
- Tag v1.1.0 contains none of the 12 commits from 10 December (a0112d2 to fabccfa).
- The package downloaded from the listing has no `contextpoint.browseArchive` command and no `archive.js`. Both are on main since ccd76d3.
- main still says version 1.1.0, so the next release needs a higher version number.
