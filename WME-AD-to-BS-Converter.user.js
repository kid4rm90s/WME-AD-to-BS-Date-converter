// ==UserScript==
// @name         WME AD to BS Converter
// @namespace    https://greasyfork.org/users/1087400
// @version      0.3.1
// @description  Converts AD dates to BS dates in WME closure panel
// @author       https://greasyfork.org/en/users/1087400-kid4rm90s
// @include      /^https:\/\/(www|beta)\.waze\.com\/(?!user\/)(.{2,6}\/)?editor.*$/
// @exclude      https://www.waze.com/user/*editor/*
// @exclude      https://www.waze.com/*/user/*editor/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @grant        unsafeWindow
// @icon         https://www.google.com/s2/favicons?sz=64&domain=waze.com
// @license      GNU GPL(v3)
// @connect      greasyfork.org
// @connect      githubusercontent.com
// @connect      kid4rm90s.github.io
// @require      https://greasyfork.org/scripts/560385/code/WazeToastr.js
// @downloadURL  https://update.greasyfork.org/scripts/563916/WME%20AD%20to%20BS%20Converter.user.js
// @updateURL    https://update.greasyfork.org/scripts/563916/WME%20AD%20to%20BS%20Converter.meta.js
// ==/UserScript==

/* global getWmeSdk, WazeToastr */

(function main() {
    'use strict';

    // =================================================================
    // CONSTANTS
    // =================================================================
    
    const SCRIPT_PREFIX = 'WME_ADtoBS';
    const STYLE_ID = 'wme-adbs-styles';
    const COLLAPSED_STORAGE_KEY = '_wme_adbs_collapsed_cards';
    const scriptName = GM_info.script.name;
    const scriptVersion = GM_info.script.version;
    const scriptPageUrl = 'https://greasyfork.org/en/scripts/563916-wme-ad-to-bs-converter';
    const downloadUrl = 'https://greasyfork.org/en/scripts/563916-wme-ad-to-bs-converter/code/WME-AD-to-BS-Converter.user.js';
    const forumURL = 'https://greasyfork.org/en/scripts/563916-wme-ad-to-bs-converter/feedback';
    const updateMessage = `<strong>Version ${scriptVersion} - 2026-12-01:</strong><br>
    - Migrated WME SDK integration to <code>mode: 'async'</code><br>
    - Redesigned sidebar tab, BS calendar popup, and toolbar clock using verified WME theme tokens<br>
    - Added persistent language preference and collapsible settings/holiday cards`;

    // Timing constants (in milliseconds)
    const TIMING = {
        BOOTSTRAP_RETRY: 250,
        LIBRARY_RETRY: 500,
        FALLBACK_CHECK: 1500,
        LIBRARY_INJECT_WAIT: 300,
        LIBRARY_RETRY_WAIT: 1000,
        REQUEST_TIMEOUT: 10000,
        POLLING_INTERVAL: 500
    };

    // Nepal timezone offset (UTC+05:45)
    const NEPAL_TIMEZONE_OFFSET_MINUTES = 5 * 60 + 45;

    // Calendar configuration
    const CALENDAR_CONFIG = {
        NEPALI_MONTHS: ['बैशाख', 'जेठ', 'असार', 'श्रावण', 'भदौ', 'आश्विन', 'कार्तिक', 'मंसिर', 'पुष', 'माघ', 'फाल्गुण', 'चैत्र'],
        ENGLISH_MONTHS: ['Baisakh', 'Jestha', 'Ashar', 'Shrawan', 'Bhadau', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'],
        NEPALI_WEEKDAYS: ['आ', 'सो', 'मं', 'बु', 'बि', 'शु', 'श'],
        ENGLISH_WEEKDAYS: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
    };

    // Element IDs
    const ELEMENT_IDS = {
        ADVANCED_START: 'wmeac-advanced-closure-dialog-rangestartdate',
        ADVANCED_END: 'wmeac-advanced-closure-dialog-rangeenddate',
        SCRIPT_TAB: 'wme-ad-bs-tab',
        TODAY_DATE: 'wme-ad-bs-today-date',
        TODAY_TIME: 'wme-ad-bs-today-time',
        EDIT_PANEL: 'edit-panel',
        TOOLBAR_CLOCK: 'wme-ad-bs-toolbar-clock'
    };

    // Date picker selectors (data-testid survives WME's CSS class renames)
    const SELECTORS = {
        DATE_INPUT: '[data-testid="date-picker-input"], .date-picker-input, [class*="datePickerInput--"]',
        DATE_PICKER: '[data-testid="date-time-picker"], .date-time-picker, [class*="dateTimePicker--"]'
    };

    // User settings keys (persisted in GM storage)
    const SETTINGS = {
        TOOLBAR_CLOCK: 'toolbarClockEnabled',
        CALENDAR_LANG: 'calendarLang'
    };

    // =================================================================
    // STATE
    // =================================================================
    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    let wmeSDK;
    let calendarLang = GM_getValue(SETTINGS.CALENDAR_LANG, 'ne') === 'en' ? 'en' : 'ne';
    let toolbarClockEnabled = !!GM_getValue(SETTINGS.TOOLBAR_CLOCK, true);
    let _wmeLocale = null;
    let _wmeRegion = null;
    let _inputUidCounter = 0;
    let _todayIntervalId = null;
    let _toolbarIntervalId = null;

    // Track bound input -> bsDisplay pairs so language/locale updates refresh every active picker
    const trackedDateInputs = new Map();

    // =================================================================
    // THEME-AWARE STYLES (WME UI CONTRACT)
    // =================================================================

    /**
     * Injects the script stylesheet once using verified WME CSS custom properties.
     * Literal hex is used only for the house crimson header gradient, the companion
     * cyan accent bar, and semantic holiday/Saturday status indicators.
     */
    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;

        const styleSheet = document.createElement('style');
        styleSheet.id = STYLE_ID;
        styleSheet.textContent = `
            /* ========== PANEL ROOT (RESET WME LEAKS) ========== */
            .wme-script-panel.wme-adbs-panel {
                box-sizing: border-box;
                padding: 4px;
                font-family: inherit;
                font-size: 11px;
                line-height: 1.45;
                color: var(--content_default, #333333);
            }
            .wme-script-panel.wme-adbs-panel *,
            .wme-script-panel.wme-adbs-panel *::before,
            .wme-script-panel.wme-adbs-panel *::after {
                box-sizing: border-box;
            }

            /* ========== HOUSE CRIMSON HEADER ========== */
            .wme-adbs-panel .wme-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                padding: 7px 9px;
                margin-bottom: 8px;
                border-radius: 6px;
                background: linear-gradient(135deg, #DC143C 0%, #7d0b22 100%);
                color: #ffffff;
            }
            .wme-adbs-panel .wme-header-title {
                flex: 1 1 auto;
                min-width: 0;
                font-size: 12px;
                font-weight: 700;
                letter-spacing: 0.3px;
                color: #ffffff;
                text-decoration: none;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .wme-adbs-panel .wme-header-title:hover {
                text-decoration: underline;
            }
            .wme-adbs-panel .wme-header-version {
                flex: none;
                font-size: 9px;
                font-weight: 500;
                color: rgba(255, 255, 255, 0.9);
            }
            .wme-adbs-panel .wme-header-actions {
                display: flex;
                gap: 4px;
                flex: none;
            }
            .wme-adbs-panel .wme-header-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 22px;
                height: 22px;
                padding: 0;
                border: none;
                border-radius: 4px;
                background: rgba(255, 255, 255, 0.15);
                color: #ffffff;
                font-size: 12px;
                line-height: 1;
                text-decoration: none;
                cursor: pointer;
            }
            .wme-adbs-panel .wme-header-btn:hover {
                background: rgba(255, 255, 255, 0.28);
            }

            /* ========== LIVE NEPAL CLOCK GROUPED BOX (CYAN ACCENT) ========== */
            .wme-adbs-panel .wme-adbs-clock-box {
                margin-bottom: 6px;
                padding: 7px 9px;
                border: 1px solid var(--hairline, #dadce0);
                border-left: 3px solid #29B6F6;
                border-radius: 6px;
                background: var(--surface_default, #f8f9fa);
            }
            .wme-adbs-panel .wme-adbs-clock-caption {
                font-size: 9px;
                font-weight: 700;
                letter-spacing: 0.5px;
                text-transform: uppercase;
                color: var(--content_p2, #5f6368);
                margin-bottom: 3px;
            }
            .wme-adbs-panel .wme-adbs-clock-live {
                display: flex;
                align-items: baseline;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 6px;
                font-size: 12px;
                font-weight: 700;
            }
            .wme-adbs-panel .wme-adbs-clock-date {
                color: var(--content_p1, #202124);
            }
            .wme-adbs-panel .wme-adbs-clock-time {
                color: var(--primary, #0073e6);
                font-variant-numeric: tabular-nums;
            }

            /* ========== COLLAPSIBLE CARDS (CYAN ACCENT SYSTEM) ========== */
            .wme-adbs-panel .wme-card {
                padding: 6px 8px;
                margin-bottom: 6px;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 6px;
                background: var(--background_default, #ffffff);
            }
            .wme-adbs-panel .wme-card-header {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 5px 7px;
                margin-bottom: 6px;
                border-left: 3px solid #29B6F6;
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                cursor: pointer;
                user-select: none;
            }
            .wme-adbs-panel .wme-card-header:hover .wme-card-title {
                text-decoration: underline;
            }
            .wme-adbs-panel .wme-card-header:focus-visible {
                outline: 2px solid var(--primary, #0073e6);
                outline-offset: 2px;
            }
            .wme-adbs-panel .wme-caret {
                flex: none;
                width: 10px;
                text-align: center;
                font-size: 10px;
                line-height: 1;
                color: #29B6F6;
            }
            .wme-adbs-panel .wme-card-title {
                flex: 1 1 auto;
                min-width: 0;
                font-size: 11px;
                font-weight: 700;
                letter-spacing: 0.6px;
                text-transform: uppercase;
                color: var(--primary, #0073e6);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .wme-adbs-panel .wme-card-count {
                flex: none;
                font-size: 9px;
                font-weight: 600;
                color: var(--content_p2, #5f6368);
            }
            .wme-adbs-panel .wme-card-collapsed > .wme-card-header {
                margin-bottom: 0;
            }
            .wme-adbs-panel .wme-card-collapsed > .wme-card-body {
                display: none;
            }

            /* ========== ROWS & NATIVE CONTROLS ========== */
            .wme-adbs-panel .wme-section-label {
                font-size: 10px;
                font-weight: 700;
                color: var(--content_p2, #5f6368);
                margin: 2px 0 4px;
            }
            .wme-adbs-panel .wme-divider {
                height: 1px;
                margin: 6px 0;
                background: var(--hairline, #dadce0);
            }
            .wme-adbs-panel .wme-layer-row {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 20px;
                margin: 0 0 4px;
                padding: 2px 4px;
                border-radius: 4px;
            }
            .wme-adbs-panel .wme-layer-row:hover {
                background: var(--surface_default, #f8f9fa);
            }
            .wme-adbs-panel .wme-layer-row:last-child {
                margin-bottom: 0;
            }
            .wme-adbs-panel .wme-layer-row > input.wme-checkbox,
            .wme-adbs-panel .wme-layer-row > input.wme-radio {
                flex: 0 0 auto;
                box-sizing: border-box;
                width: 14px !important;
                height: 14px !important;
                min-width: 14px;
                margin: 0 !important;
                padding: 0 !important;
                cursor: pointer;
                accent-color: var(--primary, #0073e6);
            }
            .wme-adbs-panel .wme-layer-label {
                flex: 1 1 auto;
                min-width: 0;
                margin: 0;
                font-size: 11px;
                line-height: 1.35;
                color: var(--content_p1, #202124);
                cursor: pointer;
                user-select: none;
            }
            .wme-adbs-panel .wme-field-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                margin-bottom: 6px;
            }
            .wme-adbs-panel .wme-field-label {
                font-size: 11px;
                font-weight: 600;
                color: var(--content_p1, #202124);
            }
            .wme-adbs-panel .wme-field-row > select.wme-select {
                flex: 1 1 auto;
                max-width: 140px;
                padding: 4px 6px;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                color: var(--content_p1, #202124);
                font-size: 11px;
                cursor: pointer;
            }
            .wme-adbs-panel .wme-field-row > select.wme-select:focus-visible {
                outline: 2px solid var(--primary, #0073e6);
                outline-offset: 1px;
            }

            /* ========== HOLIDAY LIST ========== */
            .wme-adbs-panel .wme-holiday-list {
                height: 450px;
                overflow-y: auto;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 6px;
                background: var(--surface_default, #f8f9fa);
            }
            .wme-adbs-panel .wme-holiday-item {
                padding: 6px 8px;
                border-bottom: 1px solid var(--hairline, #dadce0);
            }
            .wme-adbs-panel .wme-holiday-item:last-child {
                border-bottom: none;
            }
            .wme-adbs-panel .wme-holiday-item:hover {
                background: var(--surface_variant, #f0f1f3);
            }
            .wme-adbs-panel .wme-holiday-name {
                font-size: 11px;
                font-weight: 700;
                color: var(--content_p1, #202124);
                margin-bottom: 2px;
            }
            .wme-adbs-panel .wme-holiday-dates {
                font-size: 10px;
                color: var(--content_p2, #5f6368);
                font-variant-numeric: tabular-nums;
            }
            .wme-adbs-panel .wme-holiday-empty {
                padding: 12px 8px;
                text-align: center;
                font-size: 11px;
                color: var(--content_p3, #a0a0a0);
            }

            /* ========== PANEL FOOTER ========== */
            .wme-adbs-panel .wme-status {
                margin-top: 6px;
                padding: 0 2px;
                font-size: 10px;
                color: var(--content_p2, #5f6368);
            }
            .wme-adbs-panel .wme-status a {
                color: var(--primary, #0073e6);
                text-decoration: none;
                font-weight: 600;
            }
            .wme-adbs-panel .wme-status a:hover {
                text-decoration: underline;
            }

            /* ========== INLINE BS DATE READOUT UNDER PICKERS ========== */
            .wme-ad-bs-today-display {
                display: inline-block;
                margin-top: 4px;
                padding: 2px 6px;
                border-radius: 4px;
                font-size: 12px;
                font-weight: 700;
                color: var(--primary, #0073e6);
                background: var(--surface_default, #f8f9fa);
                border: 1px solid var(--hairline, #dadce0);
                cursor: pointer;
                user-select: text;
                z-index: 1000;
            }
            .wme-ad-bs-today-display:hover {
                background: var(--surface_variant, #f0f1f3);
                text-decoration: underline;
            }

            /* ========== TOOLBAR DATE & TIME CLOCK ========== */
            .wme-ad-bs-toolbar-clock {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                height: 100%;
                padding: 0 10px;
                margin-right: 2px;
                font-size: 12px;
                font-weight: 600;
                color: var(--content_p1, #202124);
                white-space: nowrap;
                user-select: none;
                border-right: 1px solid var(--hairline, #dadce0);
            }
            .wme-ad-bs-toolbar-clock .wme-ad-bs-clock-time {
                color: var(--primary, #0073e6);
                font-variant-numeric: tabular-nums;
            }
            .wme-ad-bs-toolbar-clock .wme-ad-bs-clock-holiday {
                margin-left: 2px;
            }

            /* ========== BS CALENDAR POPUP (THEME-AWARE) ========== */
            .bs-calendar-popup {
                position: absolute;
                z-index: 9999;
                box-sizing: border-box;
                min-width: 230px;
                padding: 10px;
                border: 1px solid var(--separator_default, #cccccc);
                border-radius: 8px;
                background: var(--background_default, #ffffff);
                color: var(--content_default, #333333);
                box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24);
                font-size: 12px;
            }
            .bs-calendar-popup .bs-cal-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 6px;
                margin-bottom: 8px;
            }
            .bs-calendar-popup .bs-cal-header > button.bs-cal-nav {
                width: 26px;
                height: 24px;
                padding: 0;
                border: 1px solid var(--hairline, #dadce0);
                border-radius: 4px;
                background: var(--surface_default, #f8f9fa);
                color: var(--content_p1, #202124);
                font-size: 12px;
                font-weight: 700;
                line-height: 1;
                cursor: pointer;
            }
            .bs-calendar-popup .bs-cal-header > button.bs-cal-nav:hover {
                background: var(--surface_variant, #f0f1f3);
            }
            .bs-calendar-popup .bs-cal-title {
                font-size: 12px;
                font-weight: 700;
                color: var(--content_p1, #202124);
            }
            .bs-calendar-popup table.bs-cal-grid {
                width: 100%;
                border-collapse: separate;
                border-spacing: 2px;
            }
            .bs-calendar-popup table.bs-cal-grid thead th {
                padding: 3px 4px;
                text-align: center;
                font-size: 10px;
                font-weight: 700;
                color: var(--content_p2, #5f6368);
                background: var(--surface_default, #f8f9fa);
                border-bottom: 1px solid var(--hairline, #dadce0);
                border-radius: 3px;
            }
            .bs-calendar-popup table.bs-cal-grid tbody td {
                padding: 4px 5px;
                text-align: center;
                font-size: 11px;
                border-radius: 4px;
                border: 1px solid transparent;
                color: var(--content_p1, #202124);
            }
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-day {
                background: var(--surface_default, #f8f9fa);
                border-color: var(--hairline, #dadce0);
                cursor: pointer;
            }
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-day:hover {
                background: var(--surface_variant, #f0f1f3);
                border-color: var(--primary, #0073e6);
            }
            /* Semantic status colours for Saturdays and public holidays */
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-saturday,
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-holiday-national {
                background: rgba(229, 115, 115, 0.2);
                border-color: rgba(211, 47, 47, 0.45);
                color: #D32F2F;
                font-weight: 700;
            }
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-holiday-religious {
                background: rgba(255, 193, 7, 0.22);
                border-color: rgba(178, 106, 0, 0.45);
                color: #b26a00;
                font-weight: 700;
            }
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-holiday-observance {
                background: rgba(41, 182, 246, 0.2);
                border-color: rgba(41, 182, 246, 0.5);
                color: var(--primary, #0073e6);
                font-weight: 700;
            }
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-selected,
            .bs-calendar-popup table.bs-cal-grid tbody td.bs-cal-selected:hover {
                background: var(--primary, #0073e6);
                border-color: var(--primary_variant, #0052a3);
                color: var(--on_primary, #ffffff);
                font-weight: 700;
            }
        `;
        document.head.appendChild(styleSheet);
    }

    // =================================================================
    // UTILITY FUNCTIONS
    // =================================================================

    /**
     * Logs a message with the script prefix
     * @param {string} message - The message to log
     */
    const log = (message) => console.log(`${SCRIPT_PREFIX}: ${message}`);

    /**
     * Converts standard digits to Devanagari numerals
     * @param {string|number} value - The value to convert
     * @returns {string} - The converted value in Devanagari
     */
    const toDevanagari = (value) => String(value).replace(/\d/g, d => '०१२३४५६७८९'[d]);

    /**
     * Converts Devanagari numerals to standard digits
     * @param {string} str - The string with Devanagari numerals
     * @returns {string} - The string with standard digits
     */
    const normalizeDevanagariNumerals = (str) =>
        str.replace(/[\u0966-\u096F]/g, c => String(c.charCodeAt(0) - 0x0966));

    /**
     * Validates if NepaliDate library is available
     * @returns {boolean} - True if library is available
     */
    const isNepaliDateAvailable = () =>
        Boolean(pageWindow.NepaliDate && typeof pageWindow.NepaliDate.AD_TO_BS === 'function');

    /**
     * Checks if the element is an advanced closure input
     * @param {HTMLElement} element - The element to check
     * @returns {boolean} - True if it's an advanced closure input
     */
    const isAdvancedClosureInput = (element) =>
        element?.id === ELEMENT_IDS.ADVANCED_START || element?.id === ELEMENT_IDS.ADVANCED_END;

    /**
     * Pads a number with leading zeros
     * @param {number} num - The number to pad
     * @param {number} length - The desired length
     * @returns {string} - The padded string
     */
    const padZero = (num, length = 2) => String(num).padStart(length, '0');

    /**
     * Returns a stable unique key for a date input element (even when it has no id)
     * @param {HTMLElement} inputElem - The input element
     * @returns {string} - Stable identifier
     */
    function getOrAssignInputKey(inputElem) {
        if (inputElem.id) return inputElem.id;
        if (!inputElem.dataset.wmeAdbsKey) {
            inputElem.dataset.wmeAdbsKey = `wme-adbs-input-${++_inputUidCounter}`;
        }
        return inputElem.dataset.wmeAdbsKey;
    }

    /**
     * Reads persisted collapsed card state map from localStorage
     * @returns {Object} - Map of cardKey -> boolean
     */
    function loadCollapsedMap() {
        try {
            const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (e) {
            return {};
        }
    }

    /**
     * Persists collapsed state for a specific card in localStorage
     * @param {string} cardKey - Card identifier
     * @param {boolean} collapsed - Whether card is collapsed
     */
    function saveCardCollapsed(cardKey, collapsed) {
        try {
            const map = loadCollapsedMap();
            map[cardKey] = collapsed;
            localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(map));
        } catch (e) {
            // Ignore storage quota errors
        }
    }

    /**
     * Wires keyboard-accessible collapse toggle + persisted state on a .wme-card
     * @param {HTMLElement} card - Card element with [data-card-key]
     */
    function wireCollapsibleCard(card) {
        const cardKey = card.dataset.cardKey;
        const header = card.querySelector('.wme-card-header');
        const caret = card.querySelector('.wme-caret');
        if (!header || !caret) return;

        const applyState = (collapsed) => {
            card.classList.toggle('wme-card-collapsed', collapsed);
            caret.textContent = collapsed ? '▸' : '▾';
            header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        };

        const toggle = () => {
            const next = !card.classList.contains('wme-card-collapsed');
            applyState(next);
            if (cardKey) saveCardCollapsed(cardKey, next);
        };

        header.addEventListener('click', toggle);
        header.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggle();
            }
        });

        const savedMap = loadCollapsedMap();
        if (cardKey && typeof savedMap[cardKey] === 'boolean') {
            applyState(savedMap[cardKey]);
        } else {
            applyState(false);
        }
    }

    // =================================================================
    // LIBRARY MANAGEMENT
    // =================================================================

    /**
     * Load and inject NepaliDate library
     * @returns {Promise<void>} - Resolves when library is loaded or fails
     */
    function loadNepaliDate() {
        return new Promise((resolve) => {
            if (isNepaliDateAvailable()) {
                log('✓ NepaliDate library already available');
                resolve();
                return;
            }

            log('Fetching NepaliDate library from GitHub...');
            GM_xmlhttpRequest({
                method: 'GET',
                url: 'https://kid4rm90s.github.io/NepaliBStoAD/NepaliBStoAD.js',
                timeout: TIMING.REQUEST_TIMEOUT,
                onload: function (response) {
                    try {
                        log('Library fetched, injecting into page...');
                        const script = document.createElement('script');
                        script.textContent = response.responseText;
                        script.type = 'text/javascript';
                        document.head.appendChild(script);

                        setTimeout(() => {
                            if (isNepaliDateAvailable()) {
                                log('✓ NepaliDate library loaded and ready');
                                resolve();
                            } else {
                                log('⚠ NepaliDate not found after injection, retrying...');
                                setTimeout(() => {
                                    if (isNepaliDateAvailable()) {
                                        log('✓ NepaliDate library available on retry');
                                    } else {
                                        log('✗ Failed to load NepaliDate library');
                                    }
                                    resolve();
                                }, TIMING.LIBRARY_RETRY_WAIT);
                            }
                        }, TIMING.LIBRARY_INJECT_WAIT);
                    } catch (e) {
                        log('✗ Error loading NepaliDate: ' + e.message);
                        resolve();
                    }
                },
                onerror: function (error) {
                    log('✗ Failed to fetch NepaliDate: ' + error);
                    resolve();
                },
                ontimeout: function () {
                    log('✗ Timeout fetching NepaliDate');
                    resolve();
                }
            });
        });
    }

    // =================================================================
    // INITIALIZATION (ASYNC WME SDK MODE)
    // =================================================================

    /**
     * Initialize the script in WME SDK async mode once SDK_INITIALIZED resolves.
     * Note: getWmeSdk() itself is synchronous; passing mode: 'async' returns an
     * AsyncWmeSDK whose module methods return Promises.
     */
    async function initScript() {
        injectStyles();

        wmeSDK = getWmeSdk({
            scriptId: SCRIPT_PREFIX,
            scriptName: 'WME AD to BS Converter',
            mode: 'async'
        });

        await loadNepaliDate();
        await WME_ADtoBS_bootstrap();
    }

    if (pageWindow.SDK_INITIALIZED) {
        pageWindow.SDK_INITIALIZED.then(initScript).catch((err) => {
            log('✗ SDK_INITIALIZED rejected: ' + err);
        });
    } else {
        log('⚠ SDK_INITIALIZED is not available on window');
    }

    /**
     * Bootstrap the script - wait asynchronously for edit panel, country context, and WME ready state
     */
    const WME_ADtoBS_bootstrap = async () => {
        const editPanel = document.getElementById(ELEMENT_IDS.EDIT_PANEL);
        let topCountry = null;

        if (editPanel && wmeSDK?.DataModel?.Countries?.getTopCountry) {
            try {
                topCountry = await wmeSDK.DataModel.Countries.getTopCountry();
            } catch (e) {
                topCountry = null;
            }
        }

        if (!editPanel || !topCountry) {
            setTimeout(WME_ADtoBS_bootstrap, TIMING.BOOTSTRAP_RETRY);
            return;
        }

        const isReady = await wmeSDK.State.isReady();
        if (isReady) {
            await startScriptFeatures();
        } else {
            wmeSDK.Events.once({ eventName: 'wme-ready' }).then(async () => {
                await startScriptFeatures();
            });
        }
    };

    /**
     * Runs full script feature setup once WME is ready
     */
    const startScriptFeatures = async () => {
        await refreshWmeLocaleAndRegion();
        await addScriptTab();
        await WME_ADtoBS_init();
    };

    // =================================================================
    // HOLIDAY UTILITIES
    // =================================================================

    /**
     * Gets holiday information for a given BS date
     * @param {string} bsDate - Date in YYYY-MM-DD format
     * @returns {Object|null} - Holiday object or null
     */
    const getHolidayInfo = (bsDate) => {
        if (!isNepaliDateAvailable()) return null;
        try {
            return pageWindow.NepaliDate.isHolidayBS(bsDate);
        } catch (e) {
            return null;
        }
    };

    /**
     * Gets emoji icon based on holiday type
     * @param {string} type - Holiday type
     * @returns {string} - Emoji marker
     */
    const getHolidayIcon = (type) => {
        const icons = {
            national: '🟢',
            religious: '🟡',
            observance: '🔵'
        };
        return icons[type] || '⭐';
    };

    /**
     * Formats holiday display text
     * @param {Object|null} holiday - Holiday metadata
     * @param {string} lang - 'ne' or 'en'
     * @returns {string} - Formatted holiday label
     */
    const formatHolidayDisplay = (holiday, lang = 'en') => {
        if (!holiday) return '';
        const name = lang === 'ne' ? holiday.nameNep : holiday.nameEng;
        const icon = getHolidayIcon(holiday.type);
        return ` ${icon} ${name}`;
    };

    // =================================================================
    // SIDEBAR UI PANEL (WME-UI MODE A)
    // =================================================================

    /**
     * Refreshes all tracked inline BS date displays (e.g. after language or locale change)
     */
    function refreshAllDateDisplays() {
        for (const [inputElem, displayElem] of trackedDateInputs.entries()) {
            if (!inputElem.isConnected || !displayElem.isConnected) {
                trackedDateInputs.delete(inputElem);
                continue;
            }
            updateBSValue(inputElem, displayElem);
        }
    }

    /**
     * Registers and builds the theme-aware sidebar panel
     */
    async function addScriptTab() {
        if (!wmeSDK?.Sidebar?.registerScriptTab) return;
        if (document.getElementById(ELEMENT_IDS.SCRIPT_TAB)) return;

        let tabResult;
        try {
            tabResult = await wmeSDK.Sidebar.registerScriptTab();
        } catch (e) {
            if (wmeSDK?.Errors?.InvalidStateError && e instanceof wmeSDK.Errors.InvalidStateError) {
                log('Sidebar tab already registered');
                return;
            }
            throw e;
        }

        const { tabLabel, tabPane } = tabResult;
        tabLabel.textContent = 'AD↔BS';
        tabLabel.title = 'WME AD to BS Date Converter';

        const panel = document.createElement('div');
        panel.id = ELEMENT_IDS.SCRIPT_TAB;
        panel.className = 'wme-script-panel wme-adbs-panel';

        const neChecked = calendarLang === 'ne' ? 'checked' : '';
        const enChecked = calendarLang === 'en' ? 'checked' : '';
        const toolbarChecked = toolbarClockEnabled ? 'checked' : '';

        panel.innerHTML = `
            <div class="wme-header">
                <a class="wme-header-title" href="${scriptPageUrl}" target="_blank" rel="noopener noreferrer" title="Open script page on GreasyFork">WME AD↔BS Converter</a>
                <span class="wme-header-version">v${scriptVersion}</span>
                <span class="wme-header-actions">
                    <a class="wme-header-btn" href="${forumURL}" target="_blank" rel="noopener noreferrer" title="Feedback &amp; Support">ⓘ</a>
                </span>
            </div>

            <div class="wme-adbs-clock-box">
                <div class="wme-adbs-clock-caption">Current Date &amp; Time (NPL · UTC+05:45)</div>
                <div class="wme-adbs-clock-live">
                    <span class="wme-adbs-clock-date" id="${ELEMENT_IDS.TODAY_DATE}">--</span>
                    <span class="wme-adbs-clock-time" id="${ELEMENT_IDS.TODAY_TIME}">--:--:--</span>
                </div>
            </div>

            <div class="wme-card" data-card-key="settings">
                <div class="wme-card-header" role="button" tabindex="0" aria-expanded="true">
                    <span class="wme-caret">▾</span>
                    <span class="wme-card-title">Display Settings</span>
                </div>
                <div class="wme-card-body">
                    <div class="wme-section-label">Nepali Calendar Display</div>
                    <div class="wme-layer-row">
                        <input class="wme-radio" type="radio" name="wme-ad-bs-lang" id="wme-adbs-lang-ne" value="ne" ${neChecked}>
                        <label class="wme-layer-label" for="wme-adbs-lang-ne">नेपाली (Devanagari)</label>
                    </div>
                    <div class="wme-layer-row">
                        <input class="wme-radio" type="radio" name="wme-ad-bs-lang" id="wme-adbs-lang-en" value="en" ${enChecked}>
                        <label class="wme-layer-label" for="wme-adbs-lang-en">English</label>
                    </div>
                    <div class="wme-divider"></div>
                    <div class="wme-layer-row">
                        <input class="wme-checkbox" type="checkbox" id="wme-ad-bs-toolbar-toggle" ${toolbarChecked}>
                        <label class="wme-layer-label" for="wme-ad-bs-toolbar-toggle">Show date &amp; time in toolbar</label>
                    </div>
                </div>
            </div>

            <div class="wme-card" data-card-key="holidays">
                <div class="wme-card-header" role="button" tabindex="0" aria-expanded="true">
                    <span class="wme-caret">▾</span>
                    <span class="wme-card-title">Nepali Holidays</span>
                    <span class="wme-card-count" id="wme-bs-holiday-count">0</span>
                </div>
                <div class="wme-card-body">
                    <div class="wme-field-row">
                        <label class="wme-field-label" for="wme-bs-holiday-year">BS Year</label>
                        <select class="wme-select" id="wme-bs-holiday-year"></select>
                    </div>
                    <div class="wme-holiday-list" id="wme-bs-holiday-list"></div>
                </div>
            </div>

            <div class="wme-status">
                Questions or suggestions? <a href="${forumURL}" target="_blank" rel="noopener noreferrer">Send feedback on GreasyFork</a>
            </div>
        `;

        // Wire collapsible cards with keyboard support and localStorage persistence
        panel.querySelectorAll('.wme-card[data-card-key]').forEach(wireCollapsibleCard);

        // Populate year dropdown
        const availableYears = pageWindow.NepaliDate?.getAvailableYears?.() || [2082];
        const yearSelect = panel.querySelector('#wme-bs-holiday-year');
        const holidayCountBadge = panel.querySelector('#wme-bs-holiday-count');
        const holidayListDiv = panel.querySelector('#wme-bs-holiday-list');

        const renderYearOptions = () => {
            const previousVal = yearSelect.value;
            yearSelect.innerHTML = '';
            availableYears.forEach((year) => {
                const option = document.createElement('option');
                option.value = String(year);
                option.textContent = calendarLang === 'ne' ? `${toDevanagari(year)} बि.सं.` : `${year} BS`;
                yearSelect.appendChild(option);
            });
            if (previousVal && availableYears.includes(Number(previousVal))) {
                yearSelect.value = previousVal;
            }
        };

        renderYearOptions();

        // Default to current BS year if available
        const currentYear = pageWindow.NepaliDate?.todayBS?.()?.split('-')[0];
        if (currentYear && availableYears.includes(parseInt(currentYear, 10))) {
            yearSelect.value = currentYear;
        }

        /**
         * Renders holiday cards for the selected BS year
         */
        function displayHolidaysForYear() {
            const year = parseInt(yearSelect.value, 10);
            const holidays = pageWindow.NepaliDate?.getHolidaysForYear?.(year) || [];

            if (holidayCountBadge) {
                holidayCountBadge.textContent = calendarLang === 'ne'
                    ? toDevanagari(holidays.length)
                    : String(holidays.length);
            }

            if (holidays.length === 0) {
                holidayListDiv.innerHTML = '<div class="wme-holiday-empty">No holidays available for this year</div>';
                return;
            }

            holidayListDiv.innerHTML = '';
            const fragment = document.createDocumentFragment();

            holidays.forEach((holiday) => {
                const name = calendarLang === 'ne' ? holiday.nameNep : holiday.nameEng;
                const bsDate = calendarLang === 'ne' ? toDevanagari(holiday.bsDate) : holiday.bsDate;
                const typeIcon = getHolidayIcon(holiday.type);

                const item = document.createElement('div');
                item.className = 'wme-holiday-item';

                const titleDiv = document.createElement('div');
                titleDiv.className = 'wme-holiday-name';
                titleDiv.textContent = `${typeIcon} ${name}`;

                const datesDiv = document.createElement('div');
                datesDiv.className = 'wme-holiday-dates';
                datesDiv.textContent = `${bsDate} BS  •  ${holiday.adDate} AD`;

                item.appendChild(titleDiv);
                item.appendChild(datesDiv);
                fragment.appendChild(item);
            });

            holidayListDiv.appendChild(fragment);
        }

        /**
         * Updates the live Nepal date & time box inside the sidebar panel
         */
        function updateTodayNPL() {
            const dateEl = document.getElementById(ELEMENT_IDS.TODAY_DATE);
            const timeEl = document.getElementById(ELEMENT_IDS.TODAY_TIME);
            if (!dateEl || !timeEl) return;

            const nplNow = getNplNow();
            const adStr = getClockAdStr(nplNow);
            dateEl.innerHTML = computeToolbarDateHtml(adStr);
            timeEl.textContent = formatClockTime(nplNow);
        }

        // Language radio handler (listen on input change only, never double-bind label)
        panel.querySelectorAll('input[name="wme-ad-bs-lang"]').forEach((radio) => {
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                calendarLang = radio.value === 'en' ? 'en' : 'ne';
                GM_setValue(SETTINGS.CALENDAR_LANG, calendarLang);

                renderYearOptions();
                displayHolidaysForYear();
                updateTodayNPL();
                refreshToolbarClock();
                refreshAllDateDisplays();
            });
        });

        // Year dropdown handler
        yearSelect.addEventListener('change', displayHolidaysForYear);

        // Toolbar clock checkbox handler
        const toolbarToggle = panel.querySelector('#wme-ad-bs-toolbar-toggle');
        if (toolbarToggle) {
            toolbarToggle.addEventListener('change', () => {
                setToolbarClockEnabled(toolbarToggle.checked);
            });
        }

        tabPane.appendChild(panel);

        if (availableYears.length > 0) {
            displayHolidaysForYear();
        }

        updateTodayNPL();
        if (_todayIntervalId) clearInterval(_todayIntervalId);
        _todayIntervalId = setInterval(updateTodayNPL, 1000);
    }

    // =================================================================
    // OBSERVERS & LIFECYCLE
    // =================================================================

    /**
     * Initialize DOM observers, SDK event listeners, and toolbar clock
     */
    const WME_ADtoBS_init = async () => {
        log('Initializing observer (SDK async mode)');

        if (pageWindow.NepaliDate?.version) {
            log('NepaliDate library version: ' + pageWindow.NepaliDate.version);
        }

        // Keep cached WME locale & region updated via SDK event instead of polling
        if (wmeSDK?.Events?.on) {
            wmeSDK.Events.on({
                eventName: 'wme-user-settings-changed',
                eventHandler: async () => {
                    await refreshWmeLocaleAndRegion();
                    refreshAllDateDisplays();
                }
            });
        }

        /**
         * Process date picker inputs found in a newly added DOM subtree
         * @param {Node} node - Added node
         */
        const processDateInputs = (node) => {
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            if (node.matches?.(SELECTORS.DATE_INPUT) && node instanceof HTMLElement) {
                setupDateDisplay(node);
            }

            node.querySelectorAll?.(SELECTORS.DATE_INPUT).forEach((inputElem) => {
                if (inputElem instanceof HTMLElement) {
                    setupDateDisplay(inputElem);
                }
            });

            const advStartInput = node.querySelector?.(`#${ELEMENT_IDS.ADVANCED_START}`);
            const advEndInput = node.querySelector?.(`#${ELEMENT_IDS.ADVANCED_END}`);
            if (advStartInput) setupDateDisplay(advStartInput);
            if (advEndInput) setupDateDisplay(advEndInput);
        };

        const editPanel = document.getElementById(ELEMENT_IDS.EDIT_PANEL);
        if (editPanel) {
            processDateInputs(editPanel);

            const observer = new MutationObserver((mutations) => {
                mutations.forEach((mutation) => {
                    mutation.addedNodes.forEach(processDateInputs);
                });
            });

            observer.observe(editPanel, {
                childList: true,
                subtree: true
            });
        }

        // Fallback check for dynamically mounted portals/dialogs outside edit-panel (e.g. Advanced Closures)
        setInterval(() => {
            const advStartInput = document.getElementById(ELEMENT_IDS.ADVANCED_START);
            if (advStartInput && !document.getElementById(`${ELEMENT_IDS.ADVANCED_START}-bs-val`)) {
                setupDateDisplay(advStartInput);
            }
            const advEndInput = document.getElementById(ELEMENT_IDS.ADVANCED_END);
            if (advEndInput && !document.getElementById(`${ELEMENT_IDS.ADVANCED_END}-bs-val`)) {
                setupDateDisplay(advEndInput);
            }

            document.querySelectorAll(SELECTORS.DATE_INPUT).forEach((inputElem) => {
                if (inputElem instanceof HTMLElement) {
                    const key = getOrAssignInputKey(inputElem);
                    if (!document.getElementById(`${key}-bs-val`)) {
                        setupDateDisplay(inputElem);
                    }
                }
            });
        }, TIMING.FALLBACK_CHECK);

        log('Observer started on edit-panel');
        initToolbarClock();
    };

    // =================================================================
    // TOOLBAR DATE & TIME CLOCK
    // =================================================================

    let toolbarClockElem = null;
    let _clockLastAd = '';
    let _clockDateHtml = '';

    /**
     * Returns a Date shifted to the Nepal time zone (UTC+05:45)
     * @returns {Date} - Current Nepal date/time
     */
    const getNplNow = () => new Date(Date.now() + NEPAL_TIMEZONE_OFFSET_MINUTES * 60000);

    /**
     * Returns today's AD date string (YYYY-MM-DD) for a given Nepal Date.
     * @param {Date} nplNow - Current Nepal date/time
     * @returns {string} - AD date in YYYY-MM-DD format
     */
    const getClockAdStr = (nplNow) =>
        `${nplNow.getUTCFullYear()}-${padZero(nplNow.getUTCMonth() + 1)}-${padZero(nplNow.getUTCDate())}`;

    /**
     * Formats the clock time (HH:MM:SS) in the selected numeral language.
     * @param {Date} nplNow - Current Nepal date/time
     * @returns {string} - Formatted time string
     */
    const formatClockTime = (nplNow) => {
        const timeStr = `${padZero(nplNow.getUTCHours())}:${padZero(nplNow.getUTCMinutes())}:${padZero(nplNow.getUTCSeconds())}`;
        return calendarLang === 'ne' ? toDevanagari(timeStr) : timeStr;
    };

    /**
     * Builds the formatted BS date (HTML) for the toolbar & panel clocks.
     * @param {string} adStr - AD date in YYYY-MM-DD format
     * @returns {string} - HTML for the date portion of the clock
     */
    const computeToolbarDateHtml = (adStr) => {
        const fallback = calendarLang === 'ne' ? 'बि.सं. --' : 'BS --';
        if (!isNepaliDateAvailable()) return fallback;

        const bsStr = pageWindow.NepaliDate.AD_TO_BS(adStr);
        if (!bsStr || bsStr.includes('Error') || bsStr.includes('Invalid')) return fallback;

        const [bsYear, bsMonth, bsDay] = bsStr.split('-').map(Number);
        let label;
        if (calendarLang === 'ne') {
            const monthName = CALENDAR_CONFIG.NEPALI_MONTHS[bsMonth - 1] || '';
            label = `बि.सं. ${toDevanagari(bsYear)} ${monthName} ${toDevanagari(bsDay)}`;
        } else {
            const monthName = CALENDAR_CONFIG.ENGLISH_MONTHS[bsMonth - 1] || '';
            label = `BS ${bsYear} ${monthName} ${bsDay}`;
        }

        try {
            const holiday = getHolidayInfo(bsStr);
            if (holiday) {
                const tooltip = formatHolidayDisplay(holiday, 'en').trim().replace(/"/g, '&quot;');
                label += `<span class="wme-ad-bs-clock-holiday" title="${tooltip}">${formatHolidayDisplay(holiday, calendarLang)}</span>`;
            }
        } catch (e) { /* ignore */ }

        return label;
    };

    /**
     * Refreshes the toolbar clock, forcing the BS date to be recomputed
     */
    const refreshToolbarClock = () => {
        _clockLastAd = '';
        _clockDateHtml = '';
        updateToolbarClock();
    };

    /**
     * Updates the visible content of the toolbar clock.
     */
    const updateToolbarClock = () => {
        if (!toolbarClockEnabled || !toolbarClockElem || !toolbarClockElem.isConnected) return;

        const nplNow = getNplNow();
        const adStr = getClockAdStr(nplNow);

        if (adStr !== _clockLastAd) {
            _clockLastAd = adStr;
            _clockDateHtml = computeToolbarDateHtml(adStr);
            const dateSpan = toolbarClockElem.querySelector('.wme-ad-bs-clock-date');
            if (dateSpan) dateSpan.innerHTML = _clockDateHtml;
        }

        const timeSpan = toolbarClockElem.querySelector('.wme-ad-bs-clock-time');
        if (timeSpan) {
            timeSpan.textContent = formatClockTime(nplNow);
        }
    };

    /**
     * Creates the clock DOM element.
     * @returns {HTMLElement} - The clock element
     */
    const buildToolbarClock = () => {
        const elem = document.createElement('div');
        elem.className = 'wme-ad-bs-toolbar-clock';
        elem.id = ELEMENT_IDS.TOOLBAR_CLOCK;
        elem.title = 'Nepali date (Bikram Sambat) and Nepal Standard Time (UTC+05:45)';

        const dateSpan = document.createElement('span');
        dateSpan.className = 'wme-ad-bs-clock-date';
        dateSpan.textContent = calendarLang === 'ne' ? 'बि.सं. --' : 'BS --';

        const timeSpan = document.createElement('span');
        timeSpan.className = 'wme-ad-bs-clock-time';
        timeSpan.textContent = '--:--:--';

        elem.appendChild(dateSpan);
        elem.appendChild(timeSpan);
        return elem;
    };

    /**
     * Ensures the clock element exists in the secondary toolbar
     * @returns {HTMLElement|null} - The clock element, or null if toolbar is not ready
     */
    const ensureToolbarClock = () => {
        const existing = document.getElementById(ELEMENT_IDS.TOOLBAR_CLOCK);
        if (existing) {
            toolbarClockElem = existing;
            return existing;
        }

        const secondaryToolbar = document.querySelector('#toolbar .secondary-toolbar');
        if (!secondaryToolbar) return null;

        const actions = secondaryToolbar.querySelector(':scope > .secondary-toolbar-actions');
        const elem = buildToolbarClock();
        toolbarClockElem = elem;

        _clockLastAd = '';
        _clockDateHtml = '';

        if (actions) {
            secondaryToolbar.insertBefore(elem, actions);
        } else {
            secondaryToolbar.appendChild(elem);
        }
        return elem;
    };

    /**
     * Enables or disables the toolbar clock and persists the preference.
     * @param {boolean} enabled - Whether the clock should be shown
     */
    const setToolbarClockEnabled = (enabled) => {
        toolbarClockEnabled = enabled;
        GM_setValue(SETTINGS.TOOLBAR_CLOCK, enabled);

        if (enabled) {
            _clockLastAd = '';
            ensureToolbarClock();
            updateToolbarClock();
        } else if (toolbarClockElem) {
            toolbarClockElem.remove();
            toolbarClockElem = null;
        }
        log(`Toolbar date/time clock ${enabled ? 'enabled' : 'disabled'}`);
    };

    /**
     * Initializes the toolbar clock.
     */
    const initToolbarClock = () => {
        if (toolbarClockEnabled) {
            ensureToolbarClock();
            updateToolbarClock();
        }

        if (_toolbarIntervalId) clearInterval(_toolbarIntervalId);
        _toolbarIntervalId = setInterval(() => {
            if (toolbarClockEnabled && (!toolbarClockElem || !toolbarClockElem.isConnected)) {
                ensureToolbarClock();
            }
            updateToolbarClock();
        }, 1000);

        log(`Toolbar date/time clock initialized (enabled=${toolbarClockEnabled})`);
    };

    // =================================================================
    // DATE DISPLAY & BS CALENDAR POPUP
    // =================================================================

    /**
     * Gets the number of days in a BS month
     * @param {number} year - BS year
     * @param {number} month - BS month (1-12)
     * @returns {number} - Number of days in the month
     */
    function getDaysInBSMonth(year, month) {
        let d = 1;
        while (d <= 35) {
            const bsStr = `${year}-${padZero(month)}-${padZero(d)}`;
            const ad = pageWindow.NepaliDate.BS_TO_AD(bsStr);
            if (!ad || ad.includes('Error') || ad.includes('Invalid')) break;

            const bsBack = pageWindow.NepaliDate.AD_TO_BS(ad);
            if (!bsBack || bsBack.includes('Error') || bsBack.includes('Invalid')) break;

            const [bsy, bsm] = bsBack.split('-').map(Number);
            if (bsy !== year || bsm !== month) break;
            d++;
        }
        return d - 1;
    }

    /**
     * Gets the current or initial BS date
     * @param {string} currentBS - Current BS date string
     * @returns {Array<number>} - [year, month, day]
     */
    function getInitialBSDate(currentBS) {
        const normalized = normalizeDevanagariNumerals(currentBS);
        if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
            const [bsYear, bsMonth, bsDay] = normalized.split('-').map(Number);
            if (bsYear && bsMonth && bsDay) {
                return [bsYear, bsMonth, bsDay];
            }
        }

        const today = new Date();
        const adStr = `${today.getFullYear()}-${padZero(today.getMonth() + 1)}-${padZero(today.getDate())}`;
        const bsStr = pageWindow.NepaliDate.AD_TO_BS(adStr);

        if (bsStr && /^\d{4}-\d{2}-\d{2}$/.test(bsStr)) {
            return bsStr.split('-').map(Number);
        }

        return [2082, 1, 1];
    }

    /**
     * Creates the BS calendar popup element
     * @param {HTMLElement} bsDisplay - The BS display element
     * @returns {Object} - Calendar popup components
     */
    function createCalendarPopup(bsDisplay) {
        document.querySelectorAll('.bs-calendar-popup').forEach((el) => el.remove());

        const currentBS = bsDisplay.innerText.replace(/^BS:\s*|^बि\.सं\.:\s*|^बि॰सं॰:\s*/, '').trim();
        const [bsYear, bsMonth, bsDay] = getInitialBSDate(currentBS);

        const popup = document.createElement('div');
        popup.className = 'bs-calendar-popup';

        const rect = bsDisplay.getBoundingClientRect();
        popup.style.left = `${rect.left + window.scrollX}px`;
        popup.style.top = `${rect.bottom + window.scrollY + 4}px`;

        const { header, prevMonth, nextMonth, ymLabel } = createCalendarHeader();
        popup.appendChild(header);

        const grid = document.createElement('table');
        grid.className = 'bs-cal-grid';
        popup.appendChild(grid);

        return { popup, grid, prevMonth, nextMonth, ymLabel, bsYear, bsMonth, bsDay };
    }

    /**
     * Creates the calendar header with navigation buttons
     * @returns {Object} - Header components
     */
    function createCalendarHeader() {
        const header = document.createElement('div');
        header.className = 'bs-cal-header';

        const prevMonth = document.createElement('button');
        prevMonth.type = 'button';
        prevMonth.className = 'bs-cal-nav';
        prevMonth.textContent = '‹';
        prevMonth.title = 'Previous month';

        const nextMonth = document.createElement('button');
        nextMonth.type = 'button';
        nextMonth.className = 'bs-cal-nav';
        nextMonth.textContent = '›';
        nextMonth.title = 'Next month';

        const ymLabel = document.createElement('span');
        ymLabel.className = 'bs-cal-title';

        header.appendChild(prevMonth);
        header.appendChild(ymLabel);
        header.appendChild(nextMonth);

        return { header, prevMonth, nextMonth, ymLabel };
    }

    /**
     * Renders the calendar grid for a specific BS month
     */
    function renderCalendar(grid, ymLabel, year, month, selectedDay, inputElem, popup) {
        const isNepali = calendarLang === 'ne';
        const monthName = isNepali ? CALENDAR_CONFIG.NEPALI_MONTHS[month - 1] : CALENDAR_CONFIG.ENGLISH_MONTHS[month - 1];
        const weekdayLabels = isNepali ? CALENDAR_CONFIG.NEPALI_WEEKDAYS : CALENDAR_CONFIG.ENGLISH_WEEKDAYS;
        const numFn = isNepali ? toDevanagari : (n) => String(n);

        ymLabel.textContent = `${numFn(year)} ${monthName}`;
        grid.innerHTML = '';

        const thead = document.createElement('thead');
        const trh = document.createElement('tr');
        weekdayLabels.forEach((wd) => {
            const th = document.createElement('th');
            th.textContent = wd;
            trh.appendChild(th);
        });
        thead.appendChild(trh);
        grid.appendChild(thead);

        const tbody = document.createElement('tbody');
        const days = getDaysInBSMonth(year, month);

        const adFirst = pageWindow.NepaliDate.BS_TO_AD(`${year}-${padZero(month)}-01`);
        let firstDay = 0;
        if (adFirst && !adFirst.includes('Error')) {
            const [y, m, d] = adFirst.split('-').map(Number);
            firstDay = new Date(y, m - 1, d).getDay();
        }

        let tr = document.createElement('tr');

        for (let i = 0; i < firstDay; i++) {
            tr.appendChild(document.createElement('td'));
        }

        for (let day = 1; day <= days; day++) {
            if ((firstDay + day - 1) % 7 === 0 && day !== 1) {
                tbody.appendChild(tr);
                tr = document.createElement('tr');
            }

            const dayOfWeek = (firstDay + day - 1) % 7;
            const td = createDayCell(day, year, month, selectedDay, numFn, inputElem, popup, dayOfWeek);
            tr.appendChild(td);
        }

        while (tr.children.length < 7) {
            tr.appendChild(document.createElement('td'));
        }
        tbody.appendChild(tr);
        grid.appendChild(tbody);
    }

    /**
     * Creates a theme-aware day cell for the BS calendar popup
     */
    function createDayCell(day, year, month, selectedDay, numFn, inputElem, popup, dayOfWeek) {
        const td = document.createElement('td');
        td.className = 'bs-cal-day';
        td.textContent = numFn(day);

        const bsDateStr = `${year}-${padZero(month)}-${padZero(day)}`;
        const holiday = getHolidayInfo(bsDateStr);
        const isSaturday = dayOfWeek === 6;

        if (holiday) {
            const holidayName = calendarLang === 'ne' ? holiday.nameNep : holiday.nameEng;
            const typeClass = `bs-cal-holiday-${holiday.type || 'national'}`;
            td.classList.add(typeClass);
            td.title = `🎉 ${holidayName} (${holiday.type})`;
        } else if (isSaturday) {
            td.classList.add('bs-cal-saturday');
            td.title = '📅 Saturday';
        }

        if (day === selectedDay) {
            td.classList.add('bs-cal-selected');
        }

        td.addEventListener('click', () => handleDaySelect(day, year, month, inputElem, popup));
        return td;
    }

    /**
     * Handles day selection in the BS calendar popup and applies the AD date to WME's picker
     */
    function handleDaySelect(day, year, month, inputElem, popup) {
        const bsStr = `${year}-${padZero(month)}-${padZero(day)}`;
        const adDateStr = pageWindow.NepaliDate.BS_TO_AD(bsStr);
        log(`BS_TO_AD conversion: ${bsStr} -> ${adDateStr}`);

        if (!adDateStr || adDateStr.includes('Error') || adDateStr.includes('Invalid')) {
            if (WazeToastr?.Alerts?.error) {
                WazeToastr.Alerts.error(scriptName, `Conversion failed: ${adDateStr}`);
            } else {
                alert('Conversion failed: ' + adDateStr);
            }
            return;
        }

        const adParts = adDateStr.split('-');
        if (adParts.length !== 3) {
            if (WazeToastr?.Alerts?.error) {
                WazeToastr.Alerts.error(scriptName, `Unexpected AD date format: ${adDateStr}`);
            } else {
                alert('Unexpected AD date format: ' + adDateStr);
            }
            return;
        }

        const [yyyy, mm, dd] = adParts.map((part) => padZero(parseInt(part, 10)));
        const adInputVal = isAdvancedClosureInput(inputElem)
            ? `${yyyy}-${mm}-${dd}`
            : formatDateForInput(yyyy, mm, dd, inputElem.value);

        const selectedDate = new Date(parseInt(yyyy, 10), parseInt(mm, 10) - 1, parseInt(dd, 10));

        inputElem.focus();
        inputElem.value = adInputVal;

        let daterangepickerInstance = null;
        if (inputElem.daterangepicker) {
            daterangepickerInstance = inputElem.daterangepicker;
        } else if (pageWindow.$ && pageWindow.$(inputElem).data('daterangepicker')) {
            daterangepickerInstance = pageWindow.$(inputElem).data('daterangepicker');
        }

        if (daterangepickerInstance) {
            try {
                log('Setting date via daterangepicker API');
                if (typeof daterangepickerInstance.setStartDate === 'function') {
                    daterangepickerInstance.setStartDate(selectedDate);
                }
                if (typeof daterangepickerInstance.setEndDate === 'function') {
                    daterangepickerInstance.setEndDate(selectedDate);
                }

                const applyBtn = document.querySelector('.daterangepicker .applyBtn');
                if (applyBtn) {
                    applyBtn.click();
                } else if (typeof daterangepickerInstance.clickApply === 'function') {
                    daterangepickerInstance.clickApply();
                } else if (typeof daterangepickerInstance.hide === 'function') {
                    daterangepickerInstance.hide();
                }
            } catch (e) {
                log('Error using daterangepicker API: ' + e.message);
            }
        }

        inputElem.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        inputElem.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));

        if (pageWindow.$ && pageWindow.$(inputElem).trigger) {
            try {
                pageWindow.$(inputElem).trigger('change');
                pageWindow.$(inputElem).trigger('apply.daterangepicker', [daterangepickerInstance, selectedDate, selectedDate]);
            } catch (e) {
                log('jQuery trigger failed: ' + e.message);
            }
        }

        setTimeout(() => {
            inputElem.blur();
            inputElem.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        }, 50);

        popup.remove();
    }

    /**
     * Formats AD date according to input format or cached WME locale
     */
    function formatDateForInput(yyyy, mm, dd, currentValue) {
        const curVal = currentValue.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(curVal)) {
            return `${yyyy}-${mm}-${dd}`;
        }

        const dateFormat = getDateFormatForLocale(_wmeLocale, _wmeRegion);
        return dateFormat === 'DD/MM/YYYY' ? `${dd}/${mm}/${yyyy}` : `${mm}/${dd}/${yyyy}`;
    }

    /**
     * Injects the clickable BS date display below an AD input field
     * @param {HTMLElement} inputElem - The date input element
     */
    function setupDateDisplay(inputElem) {
        const key = getOrAssignInputKey(inputElem);
        const containerId = `${key}-bs-val`;
        if (document.getElementById(containerId)) return;

        const bsDisplay = createBSDisplayElement(containerId);
        trackedDateInputs.set(inputElem, bsDisplay);

        bsDisplay.addEventListener('click', () => {
            if (!isNepaliDateAvailable()) {
                log('NepaliDate library not ready for BS_TO_AD');
                return;
            }

            const { popup, grid, prevMonth, nextMonth, ymLabel, bsYear, bsMonth, bsDay } =
                createCalendarPopup(bsDisplay);

            let currentYear = bsYear;
            let currentMonth = bsMonth;

            function render(year, month, selectedDay) {
                renderCalendar(grid, ymLabel, year, month, selectedDay, inputElem, popup);
            }

            prevMonth.onclick = () => {
                if (currentMonth === 1) {
                    currentYear--;
                    currentMonth = 12;
                } else {
                    currentMonth--;
                }
                render(currentYear, currentMonth, null);
            };

            nextMonth.onclick = () => {
                if (currentMonth === 12) {
                    currentYear++;
                    currentMonth = 1;
                } else {
                    currentMonth++;
                }
                render(currentYear, currentMonth, null);
            };

            function onDocClick(ev) {
                if (!popup.contains(ev.target) && ev.target !== bsDisplay) {
                    popup.remove();
                    document.removeEventListener('mousedown', onDocClick);
                }
            }
            setTimeout(() => {
                document.addEventListener('mousedown', onDocClick);
            }, 0);

            document.body.appendChild(popup);
            render(currentYear, currentMonth, bsDay);
        });

        insertBSDisplay(inputElem, bsDisplay);
        updateBSValue(inputElem, bsDisplay);

        inputElem.addEventListener('input', () => updateBSValue(inputElem, bsDisplay));
        inputElem.addEventListener('change', () => updateBSValue(inputElem, bsDisplay));

        if (isAdvancedClosureInput(inputElem)) {
            let lastValue = inputElem.value;
            setInterval(() => {
                if (inputElem.value !== lastValue) {
                    lastValue = inputElem.value;
                    updateBSValue(inputElem, bsDisplay);
                }
            }, TIMING.POLLING_INTERVAL);
        }

        const valObserver = new MutationObserver(() => updateBSValue(inputElem, bsDisplay));
        valObserver.observe(inputElem, { attributes: true, attributeFilter: ['value'] });
    }

    /**
     * Creates the BS display element styled via CSS tokens
     * @param {string} containerId - The ID for the display element
     * @returns {HTMLElement} - The display element
     */
    function createBSDisplayElement(containerId) {
        const bsDisplay = document.createElement('div');
        bsDisplay.id = containerId;
        bsDisplay.className = 'wme-ad-bs-today-display';
        bsDisplay.title = 'Click to open Bikram Sambat (BS) calendar picker';
        bsDisplay.innerText = 'BS Date: --';
        return bsDisplay;
    }

    /**
     * Inserts the BS display element in the appropriate location
     * @param {HTMLElement} inputElem - The input element
     * @param {HTMLElement} bsDisplay - The BS display element
     */
    function insertBSDisplay(inputElem, bsDisplay) {
        if (isAdvancedClosureInput(inputElem)) {
            inputElem.parentNode.insertBefore(bsDisplay, inputElem.nextSibling);
            return;
        }

        const dateTimePicker = inputElem.closest(SELECTORS.DATE_PICKER);
        if (dateTimePicker?.parentNode) {
            dateTimePicker.parentNode.insertBefore(bsDisplay, dateTimePicker.nextSibling);
            return;
        }

        const wzTextInput = inputElem.closest('wz-text-input');
        if (wzTextInput?.parentNode) {
            wzTextInput.parentNode.insertBefore(bsDisplay, wzTextInput.nextSibling);
            return;
        }

        inputElem.parentNode.insertBefore(bsDisplay, inputElem.nextSibling);
    }

    // =================================================================
    // DATE CONVERSION & ASYNC SDK SETTINGS
    // =================================================================

    /**
     * Asynchronously fetches and caches WME locale and region code via AsyncWmeSDK
     */
    async function refreshWmeLocaleAndRegion() {
        if (!wmeSDK?.Settings) return;
        try {
            const [localeInfo, regionInfo] = await Promise.all([
                wmeSDK.Settings.getLocale?.(),
                wmeSDK.Settings.getRegionCode?.()
            ]);

            if (localeInfo?.localeCode) {
                _wmeLocale = localeInfo.localeCode;
            }
            if (localeInfo?.localeName) {
                _wmeRegion = localeInfo.localeName;
            }

            if (typeof regionInfo === 'string' && regionInfo) {
                _wmeRegion = regionInfo;
            } else if (regionInfo?.regionCode) {
                _wmeRegion = regionInfo.regionCode;
            }
        } catch (e) {
            log('Error getting WME locale/region: ' + e.message);
        }
    }

    /**
     * Determines date format for a given locale/region
     * @param {string|null} locale - Locale code
     * @param {string|null} region - Region code
     * @returns {string} - 'DD/MM/YYYY' or 'MM/DD/YYYY'
     */
    function getDateFormatForLocale(locale, region) {
        if (locale) {
            const l = locale.toLowerCase();
            const ddmmLocales = ['en-gb', 'en-au', 'en-nz', 'en-ie', 'en-za'];
            if (ddmmLocales.includes(l) || l.startsWith('hi') || l.startsWith('ne')) {
                return 'DD/MM/YYYY';
            }
            if (l === 'en-us' || l === 'en-ca') {
                return 'MM/DD/YYYY';
            }
        }

        if (region && typeof region === 'string') {
            const r = region.toUpperCase();
            const ddmmRegions = ['GB', 'AU', 'NZ', 'IE', 'ZA', 'ROW', 'IL'];
            const mmddRegions = ['US', 'USA', 'CA'];

            if (ddmmRegions.includes(r)) return 'DD/MM/YYYY';
            if (mmddRegions.includes(r)) return 'MM/DD/YYYY';
        }

        return 'MM/DD/YYYY';
    }

    /**
     * Parses an AD date string and returns components
     * @param {string} adValue - AD date string
     * @returns {Object|null} - {year, month, day, dateStr} or null if invalid
     */
    function parseADDate(adValue) {
        if (!adValue || adValue.length < 8) return null;

        let mm, dd, yyyy;

        if (/^\d{4}-\d{2}-\d{2}$/.test(adValue)) {
            [yyyy, mm, dd] = adValue.split('-').map(Number);
            if (isNaN(mm) || isNaN(dd) || isNaN(yyyy)) return null;

            return {
                year: yyyy,
                month: mm,
                day: dd,
                dateStr: `${yyyy}-${padZero(mm)}-${padZero(dd)}`
            };
        }

        const dateParts = adValue.split('/');
        if (dateParts.length !== 3) return null;

        const dateFormat = getDateFormatForLocale(_wmeLocale, _wmeRegion);
        if (dateFormat === 'DD/MM/YYYY') {
            [dd, mm, yyyy] = dateParts.map((p) => parseInt(p, 10));
        } else {
            [mm, dd, yyyy] = dateParts.map((p) => parseInt(p, 10));
        }

        if (isNaN(mm) || isNaN(dd) || isNaN(yyyy)) return null;

        const utcDate = new Date(Date.UTC(yyyy, mm - 1, dd));
        const dateStr = `${utcDate.getUTCFullYear()}-${padZero(utcDate.getUTCMonth() + 1)}-${padZero(utcDate.getUTCDate())}`;

        return { year: yyyy, month: mm, day: dd, dateStr };
    }

    /**
     * Converts AD value to BS and updates the display element
     * @param {HTMLElement} inputElem - The input element
     * @param {HTMLElement} displayElem - The display element
     */
    async function updateBSValue(inputElem, displayElem) {
        let adValue = inputElem.value || '';
        adValue = normalizeDevanagariNumerals(adValue);

        if (!adValue || adValue.length < 8) {
            displayElem.innerText = 'BS Date: --';
            return;
        }

        try {
            if (!isNepaliDateAvailable()) {
                displayElem.innerText = 'BS Date: ⏳ Loading...';
                setTimeout(() => updateBSValue(inputElem, displayElem), TIMING.LIBRARY_RETRY);
                return;
            }

            if (!_wmeLocale && wmeSDK?.Settings) {
                await refreshWmeLocaleAndRegion();
            }

            const parsedDate = parseADDate(adValue);
            if (!parsedDate) {
                displayElem.innerText = 'BS Date: Invalid format';
                log('Invalid date format: ' + adValue);
                return;
            }

            const bsDateStr = pageWindow.NepaliDate.AD_TO_BS(parsedDate.dateStr);
            if (bsDateStr && !bsDateStr.includes('Error') && !bsDateStr.includes('Invalid')) {
                displayElem.innerText = calendarLang === 'ne'
                    ? `बि.सं.: ${toDevanagari(bsDateStr)}`
                    : `BS: ${bsDateStr}`;
            } else {
                displayElem.innerText = `BS Date: ${bsDateStr}`;
                log('Conversion returned error: ' + bsDateStr);
            }
        } catch (e) {
            displayElem.innerText = 'BS Date: Error';
            log('Error: ' + e.message);
        }
    }

    // =================================================================
    // SCRIPT UPDATE MONITOR
    // =================================================================

    /**
     * Initializes the WazeToastr script update monitor
     */
    function scriptupdatemonitor() {
        if (WazeToastr?.Ready) {
            const updateMonitor = new WazeToastr.Alerts.ScriptUpdateMonitor(
                scriptName,
                scriptVersion,
                downloadUrl,
                GM_xmlhttpRequest
            );
            updateMonitor.start(2, true);

            WazeToastr.Interface.ShowScriptUpdate(
                scriptName,
                scriptVersion,
                updateMessage,
                downloadUrl,
                forumURL
            );
        } else {
            setTimeout(scriptupdatemonitor, TIMING.BOOTSTRAP_RETRY);
        }
    }

    scriptupdatemonitor();
    log(`${scriptName} v${scriptVersion} initialized.`);
})();

/******** Version changelog  ********
Version 0.3.0 - 2026-12-01:
    - Migrated WME SDK initialization and calls to async mode (`mode: 'async'`)
    - Fixed `wmeSDK.State.isReady()` call and async country/locale/region reads
    - Redesigned sidebar panel with house crimson header, cyan-accent collapsible cards, and real WME CSS tokens
    - Redesigned BS calendar popup and toolbar clock for automatic light/dark WME theme support
    - Added persistent calendar language preference and card collapse states
Version 0.2.7 - 2026-09-26:
    - Fixed BS date display not showing under native WME date pickers
    - Date picker detection now uses data-testid selectors (WME renamed the native CSS classes)
Version 0.2.6 - 2026-09-05:
    - Added a live Nepali (BS) date & time clock to the secondary toolbar
    - Added 'Show date & time in toolbar' checkbox in the script tab; preference is remembered
    - Script tab 'Current date and time (NPL)' now matches the toolbar clock (seconds + month names) and updates every second
    - Fixed toolbar date not showing when the clock is re-enabled
    - Various minor bug fixes and improved stability
Version 0.2.2 - 2026-03-05:
    - Added Nepali Public Holidays
Version 0.2.1 - 2026-02-09:
    - Now properly apply dates for both regular date inputs and closure start/end dates
    - Code cleanup for various minor bugs and improved stability
Version 0.2.0 - 2026-01-26:
    - Now it will able to convert all the native WME calenders into BS calenders
    - Fixed date conversion format issue
    - Fixed various minor bugs and improved stability
Version 0.1.9 - 2026-01-26:
    - Added support for WME Advanced Closures script's calender date to BS conversion
    - Fixed date conversion format issue
    - Fixed various minor bugs and improved stability
Version 0.1.6-8 - 2026-01-25:
    - Added Nepali calendar display support
    - Added an option to choose between Nepali and English calendar display in the script tab
    - Fixed date conversion issues due to timezone discrepancies
    - Fixed various minor bugs and improved stability
Version 0.1.6-7 - 2026-01-25:
    - Added support for various WME Locales
    - Added Nepali calendar display support
    - Added an option to choose between Nepali and English calendar display in the script tab
    - Fixed date conversion issues due to timezone discrepancies
    - Fixed various minor bugs and improved stability
Version 0.1.5 - 2026-01-24
    - Fixed issue where calender was showing wrong dates for BS
    - Will add support for more date inputs in future updates
Version 0.1.4 - 2026-01-24
    - Currently supports for native UI for closure segment
    - Will add support for more date inputs in future updates
*********************/
