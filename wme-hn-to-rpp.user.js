// WME House Numbers → RPP — main logic (loaded via the loader's @require).
//
// Converts EXISTING segment house numbers on the selected segment(s) into
// Residential Point Places (RPPs), carrying each HN's stop point onto the new
// RPP's entry point. Built for mountain / rural areas where houses sit far off
// the road: an RPP with a road-side entry point navigates to the driveway, a
// bare HN does not.
//
// Standalone SDK port (2026-07-22) of davidakachaos / LihtsaltMats'
// "WME House Numbers to RPP" (Greasyfork 423319, v2026.01.29.01). The upstream
// core was already SDK-based; only the trigger was dead — it registered
// `W.selectionManager.events('selectionchanged')`, removed from current WME
// (same break as the Segment City Tool). This port drops the WazeWrap /
// bootstrap / NavigationPoint @requires, drives a 300ms getSelection() poll,
// lives in its own 🏠 sidebar tab, and gates on WME's 50-edit save queue.
//
// Every conversion is UNSAVED until you save in WME (SDK edits ride the normal
// stack — review with the RPP + House Numbers layers, undo with Ctrl+Z).

/* global W, getWmeSdk */

(function() {
    'use strict';

    const SCRIPT_NAME = 'WME House Numbers to RPP';
    const SCRIPT_VERSION = '2026.07.22.2';
    const LOG = '🏠 [HN→RPP]';
    const STORE = 'hn2rpp.settings';
    const SAVE_QUEUE_LIMIT = 50;   // WME saves at most 50 queued edits

    let wmeSdk = null;
    let settings = { noDuplicates: true, entryPointDistance: 5, defaultLockLevel: 1 };

    let selLineRef = null;
    let statusRef = null;
    let listBtnRef = null;
    let convertBtnRef = null;
    let listRef = null;
    let selectAllRef = null;
    let lastSelSummary = '';
    let scannedRows = [];   // {hn, checkbox} for the currently-listed segment(s)

    console.log(`%c${LOG} file executed — waiting for WME ready…`, 'color:#85f');

    // ---- settings -------------------------------------------------------------

    function loadSettings() {
        try {
            const s = localStorage.getItem(STORE);
            if (s) {
                settings = { ...settings, ...JSON.parse(s) };
            }
        } catch { /* keep defaults */ }
    }

    function saveSettings() {
        try {
            localStorage.setItem(STORE, JSON.stringify(settings));
        } catch { /* private mode — session only */ }
    }

    // ---- selection ------------------------------------------------------------

    function selectedSegmentIds() {
        if (!wmeSdk) {
            return null;
        }
        try {
            const sel = wmeSdk.Editing.getSelection();
            return (sel && sel.objectType === 'segment' && sel.ids.length) ? sel.ids.slice() : null;
        } catch {
            return null;
        }
    }

    function refreshSelectionLine() {
        if (!selLineRef) {
            return;
        }
        const ids = selectedSegmentIds();
        let summary;
        if (!wmeSdk) {
            summary = '⚠️ WME SDK unavailable — cannot run.';
        } else if (!ids) {
            summary = 'Select the road segment(s) whose house numbers you want to convert.';
        } else {
            summary = `Selected: <b>${ids.length}</b> segment(s).`;
        }
        if (summary !== lastSelSummary) {
            lastSelSummary = summary;
            selLineRef.innerHTML = summary;
            if (listBtnRef) {
                listBtnRef.disabled = !ids;
                listBtnRef.style.opacity = ids ? '1' : '0.6';
            }
        }
    }

    // ---- geometry -------------------------------------------------------------

    // A point `distanceMeters` from `start` toward `target` (the HN's stop point
    // nudged off the segment so the RPP entry point doesn't sit on the road).
    function interpolatedPoint(start, target, distanceMeters) {
        const [startLon, startLat] = start;
        const [targetLon, targetLat] = target;
        const latMid = (startLat + targetLat) / 2;
        const mPerDegLat = 111111;
        const mPerDegLon = 111111 * Math.cos((latMid * Math.PI) / 180);
        const dLon = (targetLon - startLon) * mPerDegLon;
        const dLat = (targetLat - startLat) * mPerDegLat;
        const totalDist = Math.sqrt(dLon * dLon + dLat * dLat);
        if (totalDist <= distanceMeters || totalDist === 0) {
            return target;
        }
        const t = distanceMeters / totalDist;
        return [startLon + t * (targetLon - startLon), startLat + t * (targetLat - startLat)];
    }

    // ---- duplicate guard ------------------------------------------------------

    // Existing residential-venue (RPP) house numbers by street, so a convert
    // doesn't create a second RPP for an address that already has one (and the
    // source HN is deleted instead).
    function existingRppKeys() {
        if (!settings.noDuplicates) {
            return new Set();
        }
        const keys = new Set();
        for (const venue of wmeSdk.DataModel.Venues.getAll()) {
            if (!venue.isResidential) {
                continue;
            }
            try {
                const addr = wmeSdk.DataModel.Venues.getAddress({ venueId: venue.id });
                if (addr && addr.houseNumber != null && addr.street && addr.street.id != null) {
                    keys.add(`${addr.street.id}|${String(addr.houseNumber).trim().toUpperCase()}`);
                }
            } catch { /* skip unresolvable */ }
        }
        return keys;
    }

    // ---- list HNs (pick which to convert) -------------------------------------

    function updateConvertBtn() {
        const n = scannedRows.filter((r) => r.checkbox.checked).length;
        if (convertBtnRef) {
            convertBtnRef.disabled = n === 0;
            convertBtnRef.style.opacity = n === 0 ? '0.6' : '1';
            convertBtnRef.textContent = `🏠 Convert checked (${n})`;
        }
    }

    function goTo(lon, lat) {
        try {
            wmeSdk.Map.setMapCenter({ lonLat: { lon, lat }, zoomLevel: 19 });
        } catch (e) {
            console.warn(`${LOG} go-to failed:`, e.message);
        }
    }

    async function listHouseNumbers() {
        if (!wmeSdk) {
            setStatus('✗ WME SDK unavailable.', '#c00');
            return;
        }
        const ids = selectedSegmentIds();
        if (!ids) {
            setStatus('Select road segment(s) first.', '#444');
            return;
        }
        setStatus('⏳ Fetching house numbers…', '#06c');
        scannedRows = [];
        if (listRef) {
            listRef.innerHTML = '';
        }
        const houseNumbers = await wmeSdk.DataModel.HouseNumbers.fetchHouseNumbers({ segmentIds: ids });
        houseNumbers.sort((a, b) => (parseInt(a.number, 10) || 0) - (parseInt(b.number, 10) || 0));
        if (!houseNumbers.length) {
            if (selectAllRef) {
                selectAllRef.parentElement.style.display = 'none';
            }
            updateConvertBtn();
            setStatus('No house numbers on the selected segment(s).', '#444');
            return;
        }
        houseNumbers.forEach((hn) => {
            const row = document.createElement('label');
            row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 6px;border-bottom:1px solid #eee;font-size:12px;cursor:pointer;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.addEventListener('change', updateConvertBtn);
            const span = document.createElement('span');
            span.textContent = hn.number;
            span.style.cssText = 'flex:1;';
            const go = document.createElement('button');
            go.textContent = 'Go';
            go.title = 'Pan/zoom to this house number';
            go.style.cssText = 'padding:2px 7px;background:#06c;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;';
            go.addEventListener('click', (e) => {
                e.preventDefault();
                const c = hn.geometry.coordinates;
                goTo(c[0], c[1]);
            });
            row.appendChild(cb);
            row.appendChild(span);
            row.appendChild(go);
            listRef.appendChild(row);
            scannedRows.push({ hn, checkbox: cb });
        });
        if (selectAllRef) {
            selectAllRef.parentElement.style.display = 'flex';
            selectAllRef.checked = false;
        }
        updateConvertBtn();
        setStatus(`${houseNumbers.length} house number(s) on the selection — check the ones to convert, then Convert.`, '#444');
    }

    // ---- conversion -----------------------------------------------------------

    async function convertChecked() {
        if (!wmeSdk) {
            setStatus('✗ WME SDK unavailable.', '#c00');
            return;
        }
        const houseNumbers = scannedRows.filter((r) => r.checkbox.checked).map((r) => r.hn);
        if (!houseNumbers.length) {
            setStatus('Check at least one house number to convert.', '#444');
            return;
        }
        setConverting(true);
        try {
            const dupKeys = existingRppKeys();
            const dist = settings.entryPointDistance ?? 5;
            const lock = settings.defaultLockLevel ?? 1;
            let converted = 0;
            let dedupDeleted = 0;
            let skipped = 0;
            let stoppedFull = false;

            for (const hn of houseNumbers) {
                if (wmeSdk.Editing.getUnsavedChangesCount() >= SAVE_QUEUE_LIMIT) {
                    stoppedFull = true;
                    break;
                }
                let streetId = null;
                try {
                    streetId = wmeSdk.DataModel.Segments.getAddress({ segmentId: hn.segmentId })?.street?.id;
                } catch { /* unresolved street — skipped below */ }
                if (streetId == null) {
                    skipped++;
                    continue;
                }
                const dupKey = `${streetId}|${String(hn.number).trim().toUpperCase()}`;
                if (dupKeys.has(dupKey)) {
                    // An RPP already covers this address — just remove the HN.
                    wmeSdk.DataModel.HouseNumbers.deleteHouseNumber({ houseNumberId: hn.id });
                    dedupDeleted++;
                    continue;
                }
                // Entry point = HN stop point (fractionPoint) nudged toward the
                // house; if the HN has no stop point, use the house point itself.
                const housePt = hn.geometry.coordinates;
                const entryPt = (hn.fractionPoint && hn.fractionPoint.coordinates)
                    ? interpolatedPoint(hn.fractionPoint.coordinates, housePt, dist)
                    : housePt;
                let venueId;
                try {
                    venueId = wmeSdk.DataModel.Venues.addVenue({
                        category: 'RESIDENTIAL',
                        geometry: { type: 'Point', coordinates: housePt },
                    }).toString();
                    wmeSdk.DataModel.Venues.updateAddress({ venueId, houseNumber: hn.number, streetId });
                    wmeSdk.DataModel.Venues.updateVenue({ venueId, lockRank: lock });
                    wmeSdk.DataModel.Venues.replaceNavigationPoints({
                        venueId,
                        navigationPoints: [{ point: { type: 'Point', coordinates: entryPt }, isPrimary: true }],
                    });
                    wmeSdk.DataModel.HouseNumbers.deleteHouseNumber({ houseNumberId: hn.id });
                    converted++;
                    dupKeys.add(dupKey);
                } catch (e) {
                    console.warn(`${LOG} HN ${hn.number} failed:`, e.message);
                    skipped++;
                }
            }

            setConverting(false);
            const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const parts = [`<b>${converted} converted</b>`];
            if (dedupDeleted) {
                parts.push(`${dedupDeleted} dup HN deleted (RPP already existed)`);
            }
            if (skipped) {
                parts.push(`${skipped} skipped`);
            }
            let msg = `✅ Done ${at} — ${parts.join(' · ')}. UNSAVED until you save in WME.`;
            if (stoppedFull) {
                msg = `⚠️ Save queue full (${SAVE_QUEUE_LIMIT}) after ${parts.join(' · ')}. SAVE in WME, then convert again for the rest.`;
            }
            setStatus(msg, stoppedFull ? '#b26a00' : '#0a7');
            console.log(`%c${LOG} converted=${converted} dedupDeleted=${dedupDeleted} skipped=${skipped}${stoppedFull ? ' (queue full)' : ''}`, 'color:#85f;font-weight:bold');
            // Re-list what's left (converted HNs are gone) so a second pass after
            // a save works on the remaining ones.
            await listHouseNumbers();
        } catch (e) {
            setConverting(false);
            setStatus(`✗ Convert failed: ${e.message}`, '#c00');
            console.error(`${LOG} convert failed:`, e);
        }
    }

    // ---- UI -------------------------------------------------------------------

    function setStatus(html, color) {
        if (statusRef) {
            statusRef.innerHTML = html;
            statusRef.style.color = color || '#444';
        }
    }

    function setConverting(on) {
        if (convertBtnRef) {
            convertBtnRef.disabled = on;
            if (on) {
                convertBtnRef.textContent = '⏳ Converting…';
            }
            convertBtnRef.style.opacity = on ? '0.6' : '1';
        }
        if (listBtnRef) {
            listBtnRef.disabled = on;
        }
    }

    function setupTab() {
        let reg;
        try {
            reg = W.userscripts.registerSidebarTab('hn-to-rpp');
        } catch (e) {
            console.warn(`${LOG} sidebar tab unavailable:`, e.message);
            return;
        }
        const { tabLabel, tabPane } = reg;
        tabLabel.innerText = '🏠 HN→RPP';
        tabLabel.title = 'Convert existing house numbers on selected segments into Residential Point Places';
        tabPane.innerHTML = `
            <div style="font-family:sans-serif;font-size:12px;">
              <h2 style="font-size:14px;margin:6px 0;">🏠 HN → RPP <span style="font-weight:normal;color:#888;font-size:10px;">v${SCRIPT_VERSION}</span></h2>
              <p style="color:#555;margin:4px 0 8px;">Lists the house numbers on the selected segment(s) so you can <b>check the specific ones</b> to convert into RPPs — carrying each HN's stop point onto the RPP's entry point (for houses set far off the road). <b>Unsaved</b> until you save in WME.</p>
              <div id="hn2rpp-selline" style="margin:4px 0 8px;padding:5px 8px;background:#f6f2ff;border-left:3px solid #85f;border-radius:3px;font-size:11px;color:#423;">Select the road segment(s) whose house numbers you want to convert.</div>
              <button id="hn2rpp-list" disabled style="padding:7px 12px;background:#06c;color:#fff;border:none;border-radius:5px;font-size:13px;font-weight:bold;cursor:pointer;">📋 List house numbers</button>
              <div id="hn2rpp-status" style="margin:8px 0;padding:6px 8px;background:#f3f3f3;border-radius:4px;font-size:11px;color:#444;">Idle — select a segment and click List.</div>
              <label style="display:none;align-items:center;gap:8px;padding:4px 6px;font-size:12px;font-weight:bold;background:#f6f6f6;"><input type="checkbox" id="hn2rpp-all"> Select all / none</label>
              <div id="hn2rpp-list-rows" style="max-height:300px;overflow:auto;"></div>
              <button id="hn2rpp-convert" disabled style="margin-top:8px;padding:7px 12px;background:#85f;color:#fff;border:none;border-radius:5px;font-size:13px;font-weight:bold;cursor:pointer;">🏠 Convert checked (0)</button>
              <div style="margin-top:10px;padding-top:8px;border-top:1px solid #eee;">
                <label style="display:block;font-size:11px;margin:4px 0;"><input type="checkbox" id="hn2rpp-dup"> Skip addresses that already have an RPP (delete the duplicate HN)</label>
                <label style="display:block;font-size:11px;margin:4px 0;">Entry-point distance from the segment (m): <input type="number" id="hn2rpp-dist" min="0" max="100" step="1" style="width:56px;padding:2px 4px;"></label>
                <label style="display:block;font-size:11px;margin:4px 0;">Default lock level: <select id="hn2rpp-lock" style="padding:2px 4px;"><option value="0">1</option><option value="1">2</option><option value="2">3</option><option value="3">4</option><option value="4">5</option><option value="5">6</option></select></label>
              </div>
            </div>`;
        selLineRef = tabPane.querySelector('#hn2rpp-selline');
        statusRef = tabPane.querySelector('#hn2rpp-status');
        listBtnRef = tabPane.querySelector('#hn2rpp-list');
        listRef = tabPane.querySelector('#hn2rpp-list-rows');
        selectAllRef = tabPane.querySelector('#hn2rpp-all');
        convertBtnRef = tabPane.querySelector('#hn2rpp-convert');
        listBtnRef.addEventListener('click', () => {
            listHouseNumbers().catch((e) => {
                setStatus(`✗ List failed: ${e.message}`, '#c00');
                console.error(`${LOG} list failed:`, e);
            });
        });
        selectAllRef.addEventListener('change', () => {
            scannedRows.forEach((r) => {
                r.checkbox.checked = selectAllRef.checked;
            });
            updateConvertBtn();
        });
        convertBtnRef.addEventListener('click', () => {
            convertChecked().catch((e) => {
                setConverting(false);
                setStatus(`✗ Convert failed: ${e.message}`, '#c00');
            });
        });

        const dup = tabPane.querySelector('#hn2rpp-dup');
        const distIn = tabPane.querySelector('#hn2rpp-dist');
        const lockIn = tabPane.querySelector('#hn2rpp-lock');
        dup.checked = settings.noDuplicates;
        distIn.value = settings.entryPointDistance;
        lockIn.value = String(settings.defaultLockLevel);
        dup.addEventListener('change', () => {
            settings.noDuplicates = dup.checked;
            saveSettings();
        });
        distIn.addEventListener('change', () => {
            const v = parseInt(distIn.value, 10);
            settings.entryPointDistance = isFinite(v) ? Math.min(100, Math.max(0, v)) : 5;
            distIn.value = settings.entryPointDistance;
            saveSettings();
        });
        lockIn.addEventListener('change', () => {
            settings.defaultLockLevel = parseInt(lockIn.value, 10);
            saveSettings();
        });

        setInterval(refreshSelectionLine, 300);
        console.log(`%c${LOG} ready — "🏠 HN→RPP" tab added. Convert acts on the selected segment(s); edits are unsaved until you save.`, 'color:#85f;font-weight:bold');
    }

    // ---- bootstrap ------------------------------------------------------------

    function bindSdk() {
        if (typeof getWmeSdk !== 'function') {
            return;
        }
        const ready = window.SDK_INITIALIZED || Promise.resolve();
        ready.then(() => {
            try {
                wmeSdk = getWmeSdk({ scriptId: 'wme-hn-to-rpp', scriptName: SCRIPT_NAME });
            } catch (e) {
                console.warn(`${LOG} SDK bind failed:`, e.message);
            }
        }).catch((e) => console.warn(`${LOG} SDK init error:`, e.message));
    }

    function start() {
        loadSettings();
        bindSdk();
        setupTab();
    }

    window.hnToRppList = () => listHouseNumbers().catch((e) => console.error(`${LOG} list failed:`, e));
    window.hnToRppConvert = () => convertChecked().catch((e) => console.error(`${LOG} convert failed:`, e));

    if (W?.userscripts?.state?.isReady) {
        start();
    } else {
        document.addEventListener('wme-ready', start, { once: true });
    }
})();
