// ==UserScript==
// @name        KoboSave Pro API (Supabase)
// @namespace   bilalkamaran-qa
// @version     1.9.0
// @description Saves KoboToolbox / Enketo form submissions to Supabase, including photos
// @updateURL   https://raw.githubusercontent.com/bilalkamaran/New_QAdashboard/main/KoboSave_Supabase.user.js
// @downloadURL https://raw.githubusercontent.com/bilalkamaran/New_QAdashboard/main/KoboSave_Supabase.user.js
// @match       *://ee.kobotoolbox.org/*
// @match       *://kf.kobotoolbox.org/*
// @match       *://*.kobotoolbox.org/*
// @grant       GM_xmlhttpRequest
// @connect     supabase.co
// @connect     *
// ==/UserScript==
(function() {
    'use strict';

    // ** Same Supabase project as the AppSheet script. Only the "source" column tells them apart. **
    const SUPABASE_URL = 'https://uzsevbbgoxtgxfdkiwcy.supabase.co';
    const SUPABASE_KEY = 'sb_publishable_vNkb5nnDwFTq0RwHYZuFMg_MOyGa9r2';
    const PHOTO_BUCKET = 'kobo-photos';
    // Turned off: re-fetching + uploading photos made Submit feel too slow. Flip to true to bring it back.
    const UPLOAD_PHOTOS = false;

    const REST = SUPABASE_URL + '/rest/v1';
    const authHeaders = {
        "apikey": SUPABASE_KEY,
        "Authorization": "Bearer " + SUPABASE_KEY,
        "Content-Type": "application/json"
    };

    let currentTabName = localStorage.getItem('kobo_target_user') || '';

    /* ---------- User verification (same "users" table as AppSheet) ---------- */

    function verifyUser(name, onOk, onDenied, onNetworkError) {
        GM_xmlhttpRequest({
            method: "GET",
            url: REST + '/users?select=name&name=eq.' + encodeURIComponent(name),
            headers: authHeaders,
            timeout: 20000,
            onload: function(response) {
                const st = response.status, txt = response.responseText || "";
                if (st === 401 || st === 403) return onNetworkError("Wrong key (" + st + ").\n\n" + txt.slice(0, 200));
                if (st === 404 || /PGRST205|does not exist/i.test(txt)) return onNetworkError("Table 'users' not found.\n\n" + txt.slice(0, 200));
                if (st < 200 || st >= 300) return onNetworkError("Supabase answered " + st + ":\n" + txt.slice(0, 300));
                try {
                    let res = JSON.parse(txt);
                    if (Array.isArray(res) && res.length > 0) onOk();
                    else onDenied();
                } catch (e) {
                    onNetworkError("Unexpected answer:\n" + txt.slice(0, 200));
                }
            },
            onerror: function(error) { onNetworkError("Could not reach " + SUPABASE_URL); },
            ontimeout: function() { onNetworkError("Timeout: " + SUPABASE_URL + " did not answer."); }
        });
    }

    function checkUserAndInitialize() {
        while (!currentTabName || currentTabName.trim() === "") {
            let initialUser = prompt("Please enter your username (same one used on AppSheet):");
            if (initialUser && initialUser.trim() !== "") currentTabName = initialUser.trim();
            else alert("Username cannot be empty.");
        }
        verifyUser(currentTabName,
            function() { localStorage.setItem('kobo_target_user', currentTabName); initApp(); },
            function() {
                alert("Access Denied: The user '" + currentTabName + "' does not exist.");
                localStorage.removeItem('kobo_target_user');
                location.reload();
            },
            function(reason) { alert("Network error: Failed to connect to the database.\n\n" + (reason || "")); }
        );
    }

    if (!currentTabName) checkUserAndInitialize();
    else verifyUser(currentTabName, initApp, function() { localStorage.removeItem('kobo_target_user'); checkUserAndInitialize(); }, initApp);

    function initApp() {
        let allSavedRows = JSON.parse(localStorage.getItem('kobo_saved_rows') || '[]');
        let totalSavesCount = allSavedRows.length;
        let lastSavedData = totalSavesCount > 0 ? allSavedRows[totalSavesCount - 1] : null;

        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        let isDarkMode = prefersDark;
        let isMinimized = false;

        const panel = document.createElement('div');
        panel.id = 'kobo-pro-panel';

        function updateThemeStyles() {
            if (isDarkMode) {
                panel.style.background = 'linear-gradient(135deg, rgba(18, 22, 33, 0.85), rgba(10, 13, 20, 0.9))';
                panel.style.border = '1px solid rgba(255, 255, 255, 0.12)';
                panel.style.boxShadow = '0 25px 50px -12px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.1)';
                panel.style.color = '#f3f4f6';
            } else {
                panel.style.background = 'linear-gradient(135deg, rgba(255, 255, 255, 0.85), rgba(240, 244, 248, 0.9))';
                panel.style.border = '1px solid rgba(255, 255, 255, 0.8)';
                panel.style.boxShadow = '0 25px 50px -12px rgba(0, 0, 0, 0.15), inset 0 1px 0 rgba(255, 255, 255, 1)';
                panel.style.color = '#1e293b';
            }
        }

        panel.style.cssText = `
            position: fixed;
            top: 30px;
            left: 30px;
            width: 380px;
            max-width: 380px;
            box-sizing: border-box;
            backdrop-filter: blur(24px);
            -webkit-backdrop-filter: blur(24px);
            border-radius: 18px;
            z-index: 999999;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            user-select: none;
            will-change: transform, left, top;
        `;
        updateThemeStyles();

        /* ---------- Photo upload to Supabase Storage ---------- */

        function extOf(file) {
            const n = (file.name || '').split('.').pop();
            if (n && n.length <= 5) return n.toLowerCase();
            const m = /\/(\w+)$/.exec(file.type || '');
            return m ? m[1] : 'bin';
        }

        function putToStorage(file, fieldName, onDone) {
            const path = currentTabName + '/' + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + '_' +
                fieldName.replace(/[^a-zA-Z0-9_-]+/g, '_') + '.' + extOf(file);
            // Uploaded through GM_xmlhttpRequest, not page-context fetch(): Kobo/Enketo's own
            // Content-Security-Policy only allows the page to talk to its own servers, so a plain
            // fetch() to supabase.co is silently blocked by the browser before it ever leaves the
            // page. GM_xmlhttpRequest runs with the userscript manager's own privileges and is not
            // bound by the page's CSP, exactly like the GM_xmlhttpRequest call that already saves
            // the row itself successfully.
            GM_xmlhttpRequest({
                method: "POST",
                url: SUPABASE_URL + '/storage/v1/object/' + PHOTO_BUCKET + '/' + encodeURIComponent(path),
                headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': 'Bearer ' + SUPABASE_KEY,
                    'Content-Type': file.type || 'application/octet-stream',
                    'x-upsert': 'true'
                },
                data: file,
                timeout: 30000,
                onload: function(resp) {
                    if (resp.status < 200 || resp.status >= 300) {
                        console.error('Photo upload failed', fieldName, resp.status, (resp.responseText || '').slice(0, 300));
                        onDone('');
                        return;
                    }
                    onDone(SUPABASE_URL + '/storage/v1/object/public/' + PHOTO_BUCKET + '/' + encodeURIComponent(path));
                },
                onerror: function(err) { console.error('Photo upload network error', fieldName, err); onDone(''); },
                ontimeout: function() { console.error('Photo upload timeout', fieldName); onDone(''); }
            });
        }

        // Phone photos from QA forms are often several MB each, which is most of the wait before
        // the real Kobo submit can go through (we have to hold it back until uploads finish - see
        // the click handler below). Shrinking each photo before it's sent cuts that wait a lot,
        // usually without any visible quality loss for a form review. Falls back to the original
        // blob untouched on any error (not an image, canvas failure, etc.) so nothing is ever lost.
        const PHOTO_MAX_DIM = 1600;
        const PHOTO_QUALITY = 0.75;
        function compressImage(blob) {
            return new Promise(function(resolve) {
                if (!blob.type || blob.type.indexOf('image/') !== 0) return resolve(blob);
                const objUrl = URL.createObjectURL(blob);
                const img = new Image();
                img.onload = function() {
                    URL.revokeObjectURL(objUrl);
                    const w = img.naturalWidth, h = img.naturalHeight;
                    if (!w || !h || (w <= PHOTO_MAX_DIM && h <= PHOTO_MAX_DIM)) return resolve(blob);
                    const scale = PHOTO_MAX_DIM / Math.max(w, h);
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.round(w * scale);
                    canvas.height = Math.round(h * scale);
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                    canvas.toBlob(function(outBlob) { resolve(outBlob || blob); }, 'image/jpeg', PHOTO_QUALITY);
                };
                img.onerror = function() { URL.revokeObjectURL(objUrl); resolve(blob); };
                img.src = objUrl;
            });
        }

        // job = { label, file } for a freshly-picked photo, or { label, url } for an already-stored
        // one (editing a past submission) that has to be re-fetched from Kobo's own media server first.
        function uploadPhoto(job, onDone) {
            function proceed(blob) {
                compressImage(blob).then(function(outBlob) { putToStorage(outBlob, job.label, onDone); });
            }
            if (job.file) { proceed(job.file); return; }
            fetch(job.url, { credentials: 'same-origin' })
                .then(function(resp) { if (!resp.ok) throw new Error(resp.status); return resp.blob(); })
                .then(proceed)
                .catch(function(err) {
                    console.error('Could not re-fetch existing photo', job.label, err);
                    onDone('');
                });
        }

        /* ---------- Sending the row to Supabase (same retry-queue pattern as AppSheet) ---------- */

        function getPending() { return JSON.parse(localStorage.getItem('kobo_pending_rows') || '[]'); }
        function setPending(a) { localStorage.setItem('kobo_pending_rows', JSON.stringify(a)); }

        let lastApiError = "";

        function setSendStatus(kind, text) {
            const el = document.getElementById('kobo-send-status');
            if (!el) return;
            const c = { ok: ['#dcfce7', '#166534', '#86efac'], wait: ['#fef3c7', '#92400e', '#fcd34d'], bad: ['#fee2e2', '#991b1b', '#fca5a5'] }[kind];
            el.style.display = 'block';
            el.style.background = c[0]; el.style.color = c[1]; el.style.border = '1px solid ' + c[2];
            el.innerText = text;
        }

        // Same column shape as the AppSheet script's "data"/"cols", so the Supabase table and the
        // dashboard website show both sources the same way. Internal "_xxx" bookkeeping keys
        // (page title, date, photos map) are kept out of "data"/"cols" and sent as their own columns.
        let sendCols = true;
        function postRow(dataObj, onSuccess, onFail) {
            const clean = {};
            Object.keys(dataObj).forEach(k => { if (k[0] !== '_') clean[k] = dataObj[k]; });
            const body = {
                user_name: clean["Username"] || currentTabName,
                page_title: clean["Page_Title"] || document.title || "Kobo Form",
                date_time: clean["Date_Time"] || new Date().toLocaleString('en-GB'),
                page_url: clean["Page_URL"] || location.href,
                source: 'kobo',
                photos: dataObj._photos || {},
                data: clean
            };
            if (sendCols) body.cols = Object.keys(clean).map(k => clean[k] == null ? "" : String(clean[k]));
            GM_xmlhttpRequest({
                method: "POST",
                url: REST + '/cases',
                headers: Object.assign({ "Prefer": "return=minimal" }, authHeaders),
                timeout: 20000,
                data: JSON.stringify(body),
                onload: function(response) {
                    if (response.status >= 200 && response.status < 300) return onSuccess();
                    console.error("API Error:", response.status, response.responseText);
                    lastApiError = response.status + " " + (response.responseText || "").slice(0, 250);
                    // the "cols" column may not exist yet in the table: drop it and retry once, nothing is lost
                    if (sendCols && /cols/.test(response.responseText || "") && response.status >= 400 && response.status < 500) {
                        sendCols = false;
                        return postRow(dataObj, onSuccess, onFail);
                    }
                    const s = response.status;
                    onFail(s === 0 || s === 408 || s === 429 || s >= 500);
                },
                onerror: function(error) { onFail(true); },
                ontimeout: function() { onFail(true); }
            });
        }

        function keepRejected(dataObj) {
            const r = JSON.parse(localStorage.getItem('kobo_rejected_rows') || '[]');
            r.push(dataObj);
            localStorage.setItem('kobo_rejected_rows', JSON.stringify(r));
        }

        let isFlushing = false;
        function flushPending() {
            if (isFlushing) return;
            const list = getPending();
            if (!list.length) return;
            isFlushing = true;
            postRow(list[0], function() {
                setPending(getPending().slice(1));
                isFlushing = false;
                flushPending();
            }, function(retryable) {
                if (!retryable) {
                    setSendStatus('bad', '❌ Database refused a waiting submission:\n' + lastApiError);
                    keepRejected(list[0]);
                    setPending(getPending().slice(1));
                    isFlushing = false;
                    flushPending();
                } else {
                    isFlushing = false;
                }
            });
        }

        function sendToDatabase(dataObj) {
            setSendStatus('wait', '⏳ Sending...');
            postRow(dataObj, function() {
                setSendStatus('ok', '✅ Saved to database (' + new Date().toLocaleTimeString('en-GB') + ')');
                flushPending();
            }, function(retryable) {
                if (!retryable) {
                    keepRejected(dataObj);
                    setSendStatus('bad', '❌ Database refused this submission:\n' + lastApiError);
                    return;
                }
                const p = getPending(); p.push(dataObj); setPending(p);
                setSendStatus('wait', '⏳ No connection - ' + p.length + ' submission(s) waiting, will send automatically');
            });
        }

        flushPending();
        window.addEventListener('online', flushPending);
        setInterval(flushPending, 30000);

        /* ---------- Panel UI (same look & feel as the AppSheet panel) ---------- */

        function renderPanelContent() {
            const headerBg = isDarkMode ? 'linear-gradient(135deg, #1e293b, #0f172a)' : 'linear-gradient(135deg, #16a34a, #0d9488)';
            const headerColor = '#fff';
            const contentBg = isDarkMode ? 'rgba(15, 23, 42, 0.4)' : 'rgba(255, 255, 255, 0.4)';
            const cardBg = isDarkMode ? 'linear-gradient(145deg, rgba(30, 41, 59, 0.6), rgba(15, 23, 42, 0.7))' : 'linear-gradient(145deg, #ffffff, #f8fafc)';
            const cardBorder = isDarkMode ? 'rgba(255, 255, 255, 0.07)' : '#e2e8f0';
            const textColor = isDarkMode ? '#cbd5e1' : '#334155';
            const subTextColor = isDarkMode ? '#94a3b8' : '#64748b';
            const badgeBg = isDarkMode ? 'rgba(34, 197, 94, 0.25)' : '#dcfce7';
            const badgeColor = isDarkMode ? '#4ade80' : '#166534';
            const badgeBorder = isDarkMode ? 'rgba(34, 197, 94, 0.4)' : '#86efac';

            const bodyDisplay = isMinimized ? 'none' : 'flex';
            const minimizeIcon = isMinimized ? '+' : '−';

            panel.innerHTML = `
                <div id="kobo-pro-header" style="background: ${headerBg}; color: ${headerColor}; padding: 14px 16px; font-weight: 600; font-size: 14px; display: flex; justify-content: space-between; align-items: center; cursor: grab; border-bottom: 1px solid rgba(255, 255, 255, 0.1);">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 16px;">📋</span>
                        <span style="letter-spacing: 0.4px;">Kobo Save</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <button id="kobo-theme-btn" title="Toggle Dark/Light Mode" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 13px; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">${isDarkMode ? '🌞' : '🌙'}</button>
                        <button id="kobo-minimize-btn" title="Minimize / Expand" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 14px; font-weight: bold; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">${minimizeIcon}</button>
                        <button id="kobo-close-btn" title="Close" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 16px; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">&times;</button>
                    </div>
                </div>

                <div id="kobo-body-content" style="padding: 16px; background: ${contentBg}; display: ${bodyDisplay}; flex-direction: column; gap: 12px;">

                    <div style="display: flex; justify-content: space-between; align-items: center; background: ${cardBg}; padding: 10px 14px; border: 1px solid ${cardBorder}; border-radius: 10px;">
                        <div style="display: flex; flex-direction: column; gap: 2px;">
                            <span style="font-size: 11px; font-weight: 500; color: ${subTextColor};">Active User:</span>
                            <span style="font-size: 13px; font-weight: 700; color: ${isDarkMode ? '#4ade80' : '#16a34a'};">👤 ${currentTabName}</span>
                        </div>
                    </div>

                    <div style="display: flex; justify-content: space-between; align-items: center; background: ${cardBg}; padding: 10px 14px; border: 1px solid ${cardBorder}; border-radius: 10px;">
                        <span style="font-size: 13px; font-weight: 500; color: ${subTextColor};">Total Saves:</span>
                        <span id="kobo-counter-badge" style="background: ${badgeBg}; color: ${badgeColor}; font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 20px; border: 1px solid ${badgeBorder};">${totalSavesCount} Saves</span>
                    </div>

                    <div id="kobo-send-status" style="display: none; padding: 8px 12px; border-radius: 10px; font-size: 12px; font-weight: 600; white-space: pre-wrap; word-break: break-word; user-select: text;"></div>

                    <div style="background: ${cardBg}; border: 1px solid ${cardBorder}; border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px;">
                        <div style="font-size: 12px; font-weight: 600; color: ${isDarkMode ? '#4ade80' : '#16a34a'}; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid ${cardBorder}; padding-bottom: 6px;">
                            <span>📌 Last Submission</span>
                            <span id="kobo-last-time" style="font-size: 11px; color: ${subTextColor};">${totalSavesCount > 0 ? "sent" : "No data yet"}</span>
                        </div>
                        <div id="kobo-last-content" style="max-height: 240px; overflow-y: auto; font-size: 12px; color: ${textColor}; display: flex; flex-direction: column; gap: 8px;">
                            ${generateCardHtml(lastSavedData)}
                        </div>
                    </div>

                    <div style="display: flex; gap: 8px; margin-top: 2px;">
                        <button id="kobo-reset-btn" style="flex: 1; background: ${isDarkMode ? 'rgba(239, 68, 68, 0.2)' : '#fee2e2'}; color: ${isDarkMode ? '#f87171' : '#991b1b'}; border: 1px solid ${isDarkMode ? 'rgba(239, 68, 68, 0.4)' : '#fca5a5'}; padding: 10px 12px; border-radius: 10px; cursor: pointer; font-size: 13px; font-weight: 600;">Reset</button>
                        <button id="kobo-download-btn" style="flex: 2; background: ${isDarkMode ? 'rgba(22, 163, 74, 0.25)' : '#dcfce7'}; color: ${isDarkMode ? '#4ade80' : '#166534'}; border: 1px solid ${isDarkMode ? 'rgba(34, 197, 94, 0.4)' : '#86efac'}; padding: 10px 12px; border-radius: 10px; cursor: pointer; font-size: 13px; font-weight: 600;">Download CSV</button>
                    </div>
                </div>
            `;
            attachEventListeners();
        }

        function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

        function generateCardHtml(dataObj) {
            if (!dataObj) return '<span style="color: #94a3b8; font-style: italic;">No records saved yet.</span>';
            let html = "";
            const itemBg = isDarkMode ? 'rgba(15, 23, 42, 0.6)' : '#ffffff';
            const itemBorder = isDarkMode ? 'rgba(255, 255, 255, 0.04)' : '#e2e8f0';
            let keys = Object.keys(dataObj).filter(k => k[0] !== '_');
            keys.forEach(key => {
                let val = dataObj[key] == null ? "" : String(dataObj[key]);
                let displayVal = escHtml(val);
                if (val.startsWith('http')) {
                    displayVal = `<div style="margin-top: 4px;"><a href="${escHtml(val)}" target="_blank" style="color: #16a34a; text-decoration: underline; font-weight: 600; word-break: break-all;">🖼️ View ↗️</a></div>`;
                }
                html += `
                    <div style="display: flex; flex-direction: column; background: ${itemBg}; padding: 10px 12px; border-radius: 8px; border: 1px solid ${itemBorder}; gap: 4px;">
                        <span style="font-weight: 600; color: ${isDarkMode ? '#94a3b8' : '#64748b'}; font-size: 11px; line-height: 1.4;">${escHtml(key)}</span>
                        <span style="color: ${isDarkMode ? '#f1f5f9' : '#0f172a'}; font-size: 12px; word-break: break-word; line-height: 1.4;">${displayVal}</span>
                    </div>
                `;
            });
            return html;
        }

        if (!document.getElementById('kobo-pro-panel')) document.body.appendChild(panel);

        let isDragging = false;
        let startX, startY, initialLeft, initialTop;

        function attachEventListeners() {
            const header = document.getElementById('kobo-pro-header');
            if (!header) return;

            header.onmousedown = (e) => {
                if (e.target.tagName === 'BUTTON') return;
                isDragging = true;
                header.style.cursor = 'grabbing';
                const rect = panel.getBoundingClientRect();
                startX = e.clientX; startY = e.clientY;
                initialLeft = rect.left; initialTop = rect.top;
                panel.style.right = 'auto';
                panel.style.left = initialLeft + 'px';
                panel.style.top = initialTop + 'px';
                e.preventDefault();
            };
            document.onmousemove = (e) => {
                if (!isDragging) return;
                let dx = e.clientX - startX, dy = e.clientY - startY;
                requestAnimationFrame(() => {
                    panel.style.left = (initialLeft + dx) + 'px';
                    panel.style.top = (initialTop + dy) + 'px';
                });
            };
            document.onmouseup = () => { if (isDragging) { isDragging = false; header.style.cursor = 'grab'; } };

            document.getElementById('kobo-theme-btn').onclick = () => { isDarkMode = !isDarkMode; updateThemeStyles(); renderPanelContent(); };
            document.getElementById('kobo-close-btn').onclick = () => { panel.style.display = 'none'; };
            document.getElementById('kobo-minimize-btn').onclick = () => {
                isMinimized = !isMinimized;
                const bodyContent = document.getElementById('kobo-body-content');
                bodyContent.style.display = isMinimized ? 'none' : 'flex';
                document.getElementById('kobo-minimize-btn').innerText = isMinimized ? '+' : '−';
            };
            document.getElementById('kobo-reset-btn').onclick = () => {
                allSavedRows = []; totalSavesCount = 0; lastSavedData = null;
                localStorage.removeItem('kobo_saved_rows');
                document.getElementById('kobo-counter-badge').innerText = "0 Saves";
                document.getElementById('kobo-last-time').innerText = "No data yet";
                document.getElementById('kobo-last-content').innerHTML = generateCardHtml(null);
            };
            document.getElementById('kobo-download-btn').onclick = () => {
                if (allSavedRows.length === 0) { alert("No data available!"); return; }
                let allKeysSet = new Set(["Username", "Page_Title", "Date_Time", "Page_URL"]);
                allSavedRows.forEach(rowObj => Object.keys(rowObj).forEach(k => { if (k[0] !== '_') allKeysSet.add(k); }));
                let headers = Array.from(allKeysSet);

                let csvContent = "﻿" + headers.map(h => '"' + h.replace(/"/g, '""') + '"').join(",") + "\n";
                allSavedRows.forEach(rowObj => {
                    let rowValues = headers.map(header => '"' + String(rowObj[header] !== undefined ? rowObj[header] : "").replace(/"/g, '""') + '"');
                    csvContent += rowValues.join(",") + "\n";
                });

                let blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                let url = URL.createObjectURL(blob);
                let a = document.createElement('a');
                a.href = url;
                a.download = 'Kobo_Data_Export_' + new Date().toISOString().slice(0, 10) + '.csv';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            };
        }

        renderPanelContent();

        /* ---------- Reading an Enketo/Kobo form (generic, works across forms) ---------- */

        // The text Enketo puts on the real submit control. Matches the KoboCollect/Enketo webform button.
        const SUBMIT_WORDS = ['submit', 'send', 'finalize'];

        function questionContainers() {
            // Enketo wraps every question in an element carrying the "question" class,
            // either <label class="question ..."> (text/select/date/file) or <div class="question ...">.
            return Array.from(document.querySelectorAll('.question, label.question, div.question'))
                .filter(el => el.offsetParent !== null); // skip hidden/irrelevant (not currently shown) questions
        }

        function labelOf(container, fallbackName) {
            const lab = container.querySelector('.question-label.active, .question-label');
            let text = lab ? lab.innerText.trim() : (fallbackName || '');
            text = text.replace(/^\*+\s*/, '').replace(/\s+$/, '');
            return text || fallbackName || 'field';
        }

        // Collects every answered question on the page right now.
        // Returns { values: {label:value}, fileJobs: [{label, file}] }
        function collectAnswers() {
            const values = {};
            const fileJobs = [];
            const seen = new Set();

            questionContainers().forEach(container => {
                const fileInput = container.querySelector('input[type="file"]');
                if (fileInput) {
                    // Photo upload is turned OFF (too slow for how this is used) - skip photo questions
                    // entirely. Nothing pushed to fileJobs, so the submit handler never waits on them.
                    if (!UPLOAD_PHOTOS) return;
                    const fallbackName = (fileInput.name || fileInput.getAttribute('data-ref') || '').split('/').pop();
                    const label = labelOf(container, fallbackName);
                    // Reserve this key RIGHT HERE, in the form's own order. The real URL is filled in later
                    // (after upload finishes) by just overwriting this same key - that updates its value
                    // without moving it, so the photo lands in its natural place instead of at the end.
                    values[label] = '';
                    if (fileInput.files && fileInput.files[0]) {
                        // A photo freshly picked on this device: we have the real File object.
                        fileJobs.push({ label, file: fileInput.files[0] });
                    } else {
                        // Editing an already-submitted record: Enketo shows the stored photo via
                        // /media/get/... (same origin, session cookie sent automatically) instead
                        // of a live File. Fetch that and re-upload it as a Blob.
                        const img = container.querySelector('.file-preview img');
                        const dl = container.querySelector('a.btn-download');
                        const src = (img && img.getAttribute('src')) || (dl && dl.getAttribute('href'));
                        if (src) fileJobs.push({ label, url: new URL(src, location.href).href });
                        else console.log('[KoboSave] file question found but no picked file and no preview for', label);
                    }
                    return;
                }

                const select = container.querySelector('select');
                if (select && select.selectedIndex > -1 && select.value !== '') {
                    const label = labelOf(container, select.name);
                    const opt = select.options[select.selectedIndex];
                    values[label] = (opt ? opt.text : select.value).trim();
                    return;
                }

                const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
                if (checkboxes.length) {
                    const label = labelOf(container, checkboxes[0].name);
                    const picked = checkboxes.filter(c => c.checked).map(c => {
                        const optLab = c.closest('label');
                        const span = optLab ? optLab.querySelector('.option-label.active, .option-label') : null;
                        return span ? span.innerText.trim() : c.value;
                    });
                    if (picked.length) values[label] = picked.join('; ');
                    return;
                }

                const radios = Array.from(container.querySelectorAll('input[type="radio"]'));
                if (radios.length) {
                    const checked = radios.find(r => r.checked);
                    if (checked) {
                        const label = labelOf(container, checked.name);
                        const optLab = checked.closest('label');
                        const span = optLab ? optLab.querySelector('.option-label.active, .option-label') : null;
                        values[label] = span ? span.innerText.trim() : checked.value;
                    }
                    return;
                }

                const input = container.querySelector('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea');
                if (input && input.value !== '') {
                    const label = labelOf(container, input.name);
                    if (!(label in values)) values[label] = input.value.trim();
                }
            });

            return { values, fileJobs };
        }

        let submitting = false;
        let bypassNext = false; // true only for the one re-dispatched click that lets the real Enketo submit through

        // IMPORTANT: this listens on "click" (capture phase) and calls preventDefault/stopImmediatePropagation.
        // Why: Enketo submits and then navigates/clears the page almost immediately. Our photo re-fetch + upload
        // to Supabase Storage is async and can take a second or two for several photos. If we let the real submit
        // run right away, the page can be torn down before our uploads finish, which silently kills them and
        // means finishSubmit() (the part that saves to the panel AND sends the row to Supabase) never runs.
        // So: intercept the click, do our own work first, THEN re-click the same button to let the real submit happen.
        document.addEventListener("click", function(e) {
            if (bypassNext) { bypassNext = false; return; } // this is our own re-dispatched click: let it through
            if (submitting) { e.preventDefault(); e.stopImmediatePropagation(); return; } // already working on a previous click

            let el = e.target;
            while (el) {
                let textVal = el.innerText ? el.innerText.trim().toLowerCase() : "";
                if (SUBMIT_WORDS.includes(textVal) || (el.type === 'submit')) {
                    const scraped = collectAnswers();
                    const fileJobs = scraped.fileJobs;
                    console.log('[KoboSave] submit clicked. fields found:', Object.keys(scraped.values).length, 'photo fields found:', fileJobs.length, fileJobs.map(j => j.label));
                    // Photo questions now reserve an empty placeholder key (so their column lands in the right
                    // spot), so an empty-string check (not just "key exists") is needed to tell a truly blank
                    // form from one that's actually been filled in.
                    const hasRealAnswer = fileJobs.length > 0 || Object.keys(scraped.values).some(k => scraped.values[k] !== '');
                    if (!hasRealAnswer) return; // nothing answered yet, not a real submit: let it through normally

                    e.preventDefault();
                    e.stopImmediatePropagation();
                    submitting = true;
                    const submitEl = el;

                    // Same column order as the AppSheet script: Username, Page_Title, Date_Time, Page_URL, then the form's own answers.
                    const values = Object.assign({
                        Username: currentTabName,
                        Page_Title: document.title || "Kobo Form",
                        Date_Time: new Date().toLocaleString('en-GB'),
                        Page_URL: location.href
                    }, scraped.values);

                    function letRealSubmitProceed() {
                        submitting = false;
                        bypassNext = true;
                        submitEl.click(); // re-dispatch: this time our own listener steps aside (bypassNext) and Enketo's real submit runs
                    }

                    if (!fileJobs.length) {
                        finishSubmit(values, {});
                        letRealSubmitProceed();
                        return;
                    }

                    let remaining = fileJobs.length;
                    const photos = {};
                    fileJobs.forEach(job => {
                        console.log('[KoboSave] uploading photo for', job.label, job.file ? ('file ' + job.file.name + ' ' + job.file.size + 'b') : ('from url ' + job.url));
                        uploadPhoto(job, (url) => {
                            console.log('[KoboSave] upload result for', job.label, '->', url || '(empty: failed)');
                            photos[job.label] = url;
                            if (url) values[job.label] = url;
                            remaining--;
                            if (remaining === 0) {
                                finishSubmit(values, photos);
                                letRealSubmitProceed();
                            }
                        });
                    });
                    break;
                }
                el = el.parentElement;
            }
        }, true);

        function finishSubmit(values, photos) {
            values._photos = photos;
            allSavedRows.push(values);
            totalSavesCount++;
            lastSavedData = values;
            localStorage.setItem('kobo_saved_rows', JSON.stringify(allSavedRows));

            const badge = document.getElementById('kobo-counter-badge');
            if (badge) badge.innerText = `${totalSavesCount} Saves`;
            const lt = document.getElementById('kobo-last-time');
            if (lt) lt.innerText = 'sent';
            const lc = document.getElementById('kobo-last-content');
            if (lc) lc.innerHTML = generateCardHtml(lastSavedData);

            sendToDatabase(values);
            submitting = false;
        }
    }

})();
