// ==UserScript==
// @name         WME House Numbers to RPP
// @namespace    http://tampermonkey.net/
// @version      2026.07.22.3
// @description  Convert existing house numbers on selected segment(s) into Residential Point Places (RPPs) — the old HN stop point is discarded and each RPP gets a fresh entry point at the house (drag to the driveway). For mountain/rural houses set far off the road. Its own 🏠 HN→RPP side-panel tab; unsaved until you save in WME.
// @match        https://www.waze.com/*editor*
// @match        https://beta.waze.com/*editor*
// @require      https://raw.githubusercontent.com/manchesterjm/WME_HN_to_RPP/master/wme-hn-to-rpp.user.js?v=2026.07.22.3
// @grant        none
// ==/UserScript==

// Stub loader — the real code loads via @require from the raw GitHub file above
// (cross-OS, no local file:// path). The ?v= query is a cache-buster: bump it in
// lockstep with @version on every release so Tampermonkey refetches. Deploy a
// change with git push. Standalone — shares nothing with the RPP GIS Probe.
