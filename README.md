# WME House Numbers → RPP

Converts existing WME **segment house numbers** on the selected segment(s) into
**Residential Point Places (RPPs)**, carrying each HN's stop point onto the new
RPP's entry point. Built for mountain / rural areas where houses sit far off the
road — an RPP with a road-side entry point navigates to the driveway; a bare
house number does not.

Standalone SDK port (2026-07-22) of davidakachaos / LihtsaltMats'
[*WME House Numbers to RPP*](https://greasyfork.org/en/scripts/423319) (v2026.01.29.01).
The upstream core was already SDK-based; only its trigger was dead — it used
`W.selectionManager.events('selectionchanged')`, removed from current WME. This
port drops the WazeWrap / bootstrap / NavigationPoint `@require`s, drives a 300 ms
`Editing.getSelection()` poll, lives in its own **🏠 HN→RPP** side-panel tab, and
gates on WME's 50-edit save queue. Colorado use; every conversion is unsaved
until you save in WME.

## Install
Install `wme-hn-to-rpp-loader.user.js` in Tampermonkey. It `@require`s the main
file from GitHub raw (cross-OS). Deploy a code change: `git push`, then bump the
loader `@version` **and** the matching `?v=` cache-buster on the `@require` URL,
and reinstall the loader (serve it no-cache via a localhost http server).

## Files
- `wme-hn-to-rpp-loader.user.js` — Tampermonkey stub (install this).
- `wme-hn-to-rpp.user.js` — the logic (loaded via the loader's `@require`).
