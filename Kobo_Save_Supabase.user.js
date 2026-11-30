// ==UserScript==
// @name        KoboSave Pro API (Supabase)
// @namespace   bilalkamaran-qa
// @version     2.0.0
// @description Saves KoboToolbox / Enketo form submissions to Supabase (text answers + existing photo links only - no upload)
// @updateURL   https://raw.githubusercontent.com/bilalkamaran/New_QAdashboard/main/Kobo_Save_Supabase.user.js
// @downloadURL https://raw.githubusercontent.com/bilalkamaran/New_QAdashboard/main/Kobo_Save_Supabase.user.js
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

    const REST = SUPABASE_URL + '/rest/v1';
    const authHeaders = {
        "apikey": SUPABASE_KEY,
        "Authorization": "Bearer " + SUPABASE_KEY,
        "Content-Type": "application/json"
    };

    let currentTabName = localStorage.getItem('kobo_target_user') || '';

    // Same rule as the AppSheet script: the user must already exist in the "users" table.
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
                    console.error("Verification parsing error:", e, txt);
                    onNetworkError("Unexpected answer:\n" + txt.slice(0, 200));
                }
            },
            onerror: function(error) {
                console.error("Network error during verification:", error);
                onNetworkError("Could not reach " + SUPABASE_URL);
            },
            ontimeout: function() { onNetworkError("Timeout: " + SUPABASE_URL + " did not answer."); }
        });
    }

    function checkUserAndInitialize() {
        while (!currentTabName || currentTabName.trim() === "" || currentTabName === "Default_User") {
            let initialUser = prompt("Please enter your username:");
            if (initialUser && initialUser.trim() !== "" && initialUser.trim() !== "Default_User") {
                currentTabName = initialUser.trim();
            } else {
                alert("Username cannot be empty or 'Default_User'. Please enter a valid name.");
            }
        }

        verifyUser(currentTabName,
            function() {
                localStorage.setItem('kobo_target_user', currentTabName);
                initApp();
            },
            function() {
                alert("Access Denied: The user '" + currentTabName + "' does not exist.");
                localStorage.removeItem('kobo_target_user');
                location.reload();
            },
            function(reason) {
                alert("Network error: Failed to connect to the database.\n\n" + (reason || ""));
            }
        );
    }

    if (!currentTabName || currentTabName === "Default_User") {
        checkUserAndInitialize();
    } else {
        verifyUser(currentTabName,
            function() { initApp(); },
            function() { localStorage.removeItem('kobo_target_user'); checkUserAndInitialize(); },
            // Offline but this user was verified before: keep working, rows wait in the pending queue
            function() { initApp(); }
        );
    }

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

        /* ---------- Sending to Supabase (same retry-queue pattern as the AppSheet script) ---------- */

        function getPending() { return JSON.parse(localStorage.getItem('kobo_pending_rows') || '[]'); }
        function setPending(a) { localStorage.setItem('kobo_pending_rows', JSON.stringify(a)); }

        let sendCols = true;
        let lastApiError = "";

        function setSendStatus(kind, text) {
            const el = document.getElementById('kobo-send-status');
            if (!el) return;
            const c = { ok: ['#dcfce7', '#166534', '#86efac'], wait: ['#fef3c7', '#92400e', '#fcd34d'], bad: ['#fee2e2', '#991b1b', '#fca5a5'] }[kind];
            el.style.display = 'block';
            el.style.background = c[0]; el.style.color = c[1]; el.style.border = '1px solid ' + c[2];
            el.innerText = text;
        }

        function postRow(dataObj, onSuccess, onFail) {
            const body = {
                user_name: dataObj["Username"] || currentTabName,
                page_title: dataObj["Page_Title"] || document.title || "Kobo Form",
                date_time: dataObj["Date_Time"] || new Date().toLocaleString('en-GB'),
                page_url: dataObj["Page_URL"] || location.href,
                source: 'kobo',
                data: dataObj
            };
            if (sendCols) body.cols = Object.keys(dataObj).map(k => dataObj[k] == null ? "" : String(dataObj[k]));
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
                    if (sendCols && /cols/.test(response.responseText || "") && response.status >= 400 && response.status < 500) {
                        sendCols = false;
                        return postRow(dataObj, onSuccess, onFail);
                    }
                    const s = response.status;
                    onFail(s === 0 || s === 408 || s === 429 || s >= 500);
                },
                onerror: function(error) { console.error("Error sending data to API:", error); onFail(true); },
                ontimeout: function() { console.error("Timeout sending data to API"); onFail(true); }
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
                    setSendStatus('bad', '❌ Database refused a waiting case:\n' + lastApiError);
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
                    setSendStatus('bad', '❌ Database refused this case:\n' + lastApiError);
                    return;
                }
                const p = getPending(); p.push(dataObj); setPending(p);
                setSendStatus('wait', '⏳ No connection - ' + p.length + ' case(s) waiting, will send automatically');
            });
        }

        flushPending();
        window.addEventListener('online', flushPending);
        setInterval(flushPending, 30000);

        function renderPanelContent() {
            const headerBg = isDarkMode ? 'linear-gradient(135deg, #1e293b, #0f172a)' : 'linear-gradient(135deg, #16a34a, #15803d)';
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
                        <span style="font-size: 16px;">⚡</span>
                        <span style="letter-spacing: 0.4px;">Save Data (Kobo)</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <button type="button" id="kobo-theme-btn" title="Toggle Dark/Light Mode" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 13px; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">${isDarkMode ? '🌞' : '🌙'}</button>
                        <button type="button" id="kobo-minimize-btn" title="Minimize / Expand" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 14px; font-weight: bold; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">${minimizeIcon}</button>
                        <button type="button" id="kobo-close-btn" title="Close" style="background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.2); border-radius: 6px; color: #fff; cursor: pointer; font-size: 16px; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">&times;</button>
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
                            <span>📌 Last Saved Data</span>
                            <span id="kobo-last-time" style="font-size: 11px; color: ${subTextColor};">${totalSavesCount > 0 && lastSavedData && lastSavedData.Date_Time ? lastSavedData.Date_Time : "No data yet"}</span>
                        </div>
                        <div id="kobo-last-content" style="max-height: 240px; overflow-y: auto; font-size: 12px; color: ${textColor}; display: flex; flex-direction: column; gap: 8px;">
                            ${getInitialLastContentHtml()}
                        </div>
                    </div>

                    <div style="display: flex; gap: 8px; margin-top: 2px;">
                        <button type="button" id="kobo-reset-btn" style="flex: 1; background: ${isDarkMode ? 'rgba(239, 68, 68, 0.2)' : '#fee2e2'}; color: ${isDarkMode ? '#f87171' : '#991b1b'}; border: 1px solid ${isDarkMode ? 'rgba(239, 68, 68, 0.4)' : '#fca5a5'}; padding: 10px 12px; border-radius: 10px; cursor: pointer; font-size: 13px; font-weight: 600;">Reset</button>
                        <button type="button" id="kobo-download-btn" style="flex: 2; background: ${isDarkMode ? 'rgba(22, 163, 74, 0.25)' : '#dcfce7'}; color: ${isDarkMode ? '#4ade80' : '#166534'}; border: 1px solid ${isDarkMode ? 'rgba(34, 197, 94, 0.4)' : '#86efac'}; padding: 10px 12px; border-radius: 10px; cursor: pointer; font-size: 13px; font-weight: 600;">Download CSV</button>
                    </div>
                </div>
            `;
            attachEventListeners();
        }

        if (!document.getElementById('kobo-pro-panel')) {
            document.body.appendChild(panel);
        }

        function generateCardHtml(dataObj) {
            if (!dataObj) return '<span style="color: #94a3b8; font-style: italic;">No records saved yet.</span>';
            let html = "";
            const itemBg = isDarkMode ? 'rgba(15, 23, 42, 0.6)' : '#ffffff';
            const itemBorder = isDarkMode ? 'rgba(255, 255, 255, 0.04)' : '#e2e8f0';

            let keys = Object.keys(dataObj);
            keys.sort((a, b) => {
                if (a === "Username") return -1;
                if (b === "Username") return 1;
                if (a === "Page_Title") return -1;
                if (b === "Page_Title") return 1;
                if (a === "Date_Time") return -1;
                if (b === "Date_Time") return 1;
                return 0;
            });

            const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

            keys.forEach(key => {
                let val = dataObj[key] == null ? "" : String(dataObj[key]);
                let displayVal = esc(val);

                if (key === "Page_URL") {
                    displayVal = `<div style="margin-top: 4px;"><a href="${esc(val)}" target="_blank" style="color: #38bdf8; text-decoration: underline; font-weight: 600; word-break: break-all;">🔗 Open Link ↗️</a></div>`;
                } else if (val.indexOf('/media/get/') !== -1) {
                    displayVal = `<div style="margin-top: 4px;"><a href="${esc(val)}" target="_blank" style="color: #38bdf8; text-decoration: underline; font-weight: 600; word-break: break-all;">🖼️ View Photo ↗️</a></div>`;
                }
                key = esc(key);

                html += `
                    <div style="display: flex; flex-direction: column; background: ${itemBg}; padding: 10px 12px; border-radius: 8px; border: 1px solid ${itemBorder}; gap: 4px;">
                        <span style="font-weight: 600; color: ${isDarkMode ? '#94a3b8' : '#64748b'}; font-size: 11px; line-height: 1.4;">${key}</span>
                        <span style="color: ${isDarkMode ? '#f1f5f9' : '#0f172a'}; font-size: 12px; word-break: break-word; line-height: 1.4;">${displayVal}</span>
                    </div>
                `;
            });
            return html;
        }

        function getInitialLastContentHtml() {
            return generateCardHtml(lastSavedData);
        }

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
                startX = e.clientX;
                startY = e.clientY;
                initialLeft = rect.left;
                initialTop = rect.top;
                panel.style.right = 'auto';
                panel.style.left = initialLeft + 'px';
                panel.style.top = initialTop + 'px';
                e.preventDefault();
            };

            document.onmousemove = (e) => {
                if (!isDragging) return;
                let dx = e.clientX - startX;
                let dy = e.clientY - startY;
                requestAnimationFrame(() => {
                    panel.style.left = (initialLeft + dx) + 'px';
                    panel.style.top = (initialTop + dy) + 'px';
                });
            };

            document.onmouseup = () => {
                if (isDragging) {
                    isDragging = false;
                    header.style.cursor = 'grab';
                }
            };

            document.getElementById('kobo-theme-btn').onclick = () => {
                isDarkMode = !isDarkMode;
                updateThemeStyles();
                renderPanelContent();
            };

            document.getElementById('kobo-close-btn').onclick = () => { panel.style.display = 'none'; };

            document.getElementById('kobo-minimize-btn').onclick = () => {
                isMinimized = !isMinimized;
                const bodyContent = document.getElementById('kobo-body-content');
                bodyContent.style.display = isMinimized ? 'none' : 'flex';
                document.getElementById('kobo-minimize-btn').innerText = isMinimized ? '+' : '−';
            };

            document.getElementById('kobo-reset-btn').onclick = () => {
                allSavedRows = [];
                totalSavesCount = 0;
                lastSavedData = null;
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

        const SUBMIT_WORDS = ['submit', 'send', 'finalize'];

        function questionContainers() {
            return Array.from(document.querySelectorAll('.question, label.question, div.question'))
                .filter(el => el.offsetParent !== null);
        }

        function labelOf(container, fallbackName) {
            const lab = container.querySelector('.question-label.active, .question-label');
            let text = lab ? lab.innerText.trim() : (fallbackName || '');
            text = text.replace(/^\*+\s*/, '').replace(/\s+$/, '');
            return text || fallbackName || 'field';
        }

        function collectAnswers() {
            const values = {};

            questionContainers().forEach(container => {
                const fileInput = container.querySelector('input[type="file"]');
                if (fileInput) {
                    const fallbackName = (fileInput.name || fileInput.getAttribute('data-ref') || '').split('/').pop();
                    const label = labelOf(container, fallbackName);
                    // Reserve the key right here, in the form's own order, same as every other field.
                    values[label] = '';
                    // Editing an already-submitted record: Kobo already hosts the photo at this
                    // same-origin link, so we can just record that link - no upload needed. A
                    // brand-new, freshly-picked photo has NO link yet (Kobo only creates one once
                    // the real Submit finishes), so it is left blank here.
                    const img = container.querySelector('.file-preview img');
                    const dl = container.querySelector('a.btn-download');
                    const src = (img && img.getAttribute('src')) || (dl && dl.getAttribute('href'));
                    if (src) values[label] = new URL(src, location.href).href;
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

            return values;
        }

        // Same simple mousedown listener as the AppSheet script. No photo upload here, so there is
        // nothing async to wait for - the real Kobo submit proceeds on its own right after this fires.
        document.addEventListener("mousedown", function(e) {
            if (panel.contains(e.target)) return; // never treat a click on our own panel (Reset, Download, etc.) as a form Submit
            let el = e.target;
            while (el) {
                let textVal = el.innerText ? el.innerText.trim().toLowerCase() : "";
                if (SUBMIT_WORDS.includes(textVal) || (el.type === 'submit')) {
                    const scraped = collectAnswers();
                    const hasRealAnswer = Object.keys(scraped).some(k => scraped[k] !== '');
                    if (!hasRealAnswer) break; // nothing answered yet, not a real submit

                    // Same column order as the AppSheet script: Username, Page_Title, Date_Time, Page_URL, then the answers.
                    const rowData = Object.assign({
                        Username: currentTabName,
                        Page_Title: document.title || "Kobo Form",
                        Date_Time: new Date().toLocaleString('en-GB'),
                        Page_URL: window.location.href
                    }, scraped);

                    allSavedRows.push(rowData);
                    totalSavesCount++;
                    lastSavedData = rowData;
                    localStorage.setItem('kobo_saved_rows', JSON.stringify(allSavedRows));

                    document.getElementById('kobo-counter-badge').innerText = `${totalSavesCount} Saves`;
                    document.getElementById('kobo-last-time').innerText = rowData["Date_Time"];
                    document.getElementById('kobo-last-content').innerHTML = generateCardHtml(lastSavedData);

                    sendToDatabase(rowData);
                    break;
                }
                el = el.parentElement;
            }
        }, true);
    }

})();
