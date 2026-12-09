# Syncraft for Photoshop

The Photoshop UXP source is in plugins/photoshop. Load its manifest.json using Adobe UXP Developer Tool in developer mode. The panel targets Photoshop 26.0 or later and uses a compact docked layout.

## Staging setup

1. Apply database/setup_adobe_plugins.sql to the staging Supabase project. Desktop sessions and operation receipts are accessible only through the server role.
2. Enable SYNCRAFT_ADOBE_PLUGINS=true in the staging website. Keep the existing Supabase Auth, credits, image storage and provider configuration available. Use a staging account and staging credits for the round trip.
3. For a staging plugin build, copy the Photoshop source. Set its origin in config.js, add that exact origin to the manifest network domains, and use a separate developer plugin ID. If using local HTTP, also add the HTTP launch scheme to the development manifest.
4. In Photoshop, select a reference layer or group and open Plugins → Syncraft. Connect through the browser. Verify the account, one paid operation, the saved project on the web, and an editable PSD opened in Photoshop. Repeat for Logo Extraction. Check native 4K, a document switch before PNG placement, offline reconnection, and free stage recovery.
5. Package the independent release with UXP Developer Tool using the release manifest and canonical Syncraft origin. Verify clean installs and upgrades through Creative Cloud Desktop on Windows and macOS. Publish the CCX to an HTTPS location and set SYNCRAFT_PHOTOSHOP_CCX_URL to its URL. The website link appears in supported workspace exports when the installer is configured.

Setting SYNCRAFT_ADOBE_PLUGINS=false disables the desktop APIs and download link. Clearing a session deletes its pairing record and revokes future access. If a paid operation reports an unconfirmed outcome, compare its saved receipt, project assets and credit log before clearing its reservation.

## Illustrator

The current release provides SVG export for editable paths in Illustrator. The native Illustrator panel follows the Photoshop beta.

[Adobe packaging reference](https://developer.adobe.com/uxp/guides/how-to/distribution/package/)
