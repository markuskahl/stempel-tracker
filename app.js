/**
 * =========================================================================
 * STEMPEL-TRACKER PWA (BELOHNUNGSSTUNDE) – HAUPTLOGIK (Vanilla JS ES6+)
 * 100 % Lokal & Offline-fähig · DSGVO-konform · Material Design 3
 * =========================================================================
 */

(() => {
  'use strict';

  // -----------------------------------------------------------------------
  // KONSTANTEN & KONFIGURATION
  // -----------------------------------------------------------------------
  const STORAGE_KEY = 'stempel_tracker_data_v1';
  const THEME_STORAGE_KEY = 'stempel_tracker_theme_v1';
  const LOCALSTORAGE_LIMIT_BYTES = 5 * 1024 * 1024; // ~5.000 KB (5 MB typisches Browser-Limit)
  const CRITICAL_STORAGE_THRESHOLD = 0.90; // 90 % kritischer Schwellenwert
  const DEFAULT_THRESHOLD_PERCENT = 80; // Standard: >= 80,0 % für die Belohnungsstunde

  // Frühes Abfangen des Installations-Events (bevor DOMContentLoaded feuert)
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (isInitialized && !isStandalonePWA()) {
      updateInstallGateUI();
    }
  });

  // -----------------------------------------------------------------------
  // SICHERER SPEICHER-WRAPPER
  // -----------------------------------------------------------------------
  const memoryFallbackStore = new Map();

  const safeStorage = {
    getItem(key) {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          return window.localStorage.getItem(key);
        }
      } catch (_) {}
      return memoryFallbackStore.has(key) ? memoryFallbackStore.get(key) : null;
    },
    setItem(key, value) {
      const strVal = String(value);
      memoryFallbackStore.set(key, strVal);
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, strVal);
      }
    },
    removeItem(key) {
      memoryFallbackStore.delete(key);
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(key);
        }
      } catch (_) {}
    }
  };

  // -----------------------------------------------------------------------
  // APPLIKATIONS-ZUSTAND (STATE)
  // -----------------------------------------------------------------------
  let appData = {
    settings: {
      thresholdPercent: DEFAULT_THRESHOLD_PERCENT
    },
    students: [],
    records: {}
  };

  let currentWeekKey = ''; // Format: "YYYY-Www", z. B. "2026-W48"
  let activeTab = 'tracker';
  let filterOnlyQualified = false;
  let searchQuery = '';
  let currentThemePreference = 'system'; // 'light' | 'dark' | 'system'
  let currentShareUrl = '';

  // Speicherüberwachung & Schreibschutz
  let quotaExceededErrorTriggered = false;
  let simulateFullStorage = false;
  let isWriteLocked = false;

  // Temporärer State für Dialoge & Init
  let pendingDeleteStudentId = null;
  let pendingEditStudentId = null;
  let pendingDeleteWeekKey = null;
  let snackbarTimeout = null;
  let isInitialized = false;
  let appShellBootstrapped = false;
  let isInternalClipboardCopy = false;

  // Service Worker & Auto-Update State
  const UPDATE_RELOAD_STORAGE_KEY = 'stempel_tracker_last_update_reload';
  const UPDATE_RELOAD_COOLDOWN_MS = 15000;
  const AUTO_UPDATE_CHECK_INTERVAL_MS = 30000;
  let swRegistration = null;
  let isReloadingForUpdate = false;
  let isUpdateCheckRunning = false;
  let lastAutoUpdateCheckAt = 0;

  // -----------------------------------------------------------------------
  // STANDALONE-ERKENNUNG & INSTALLATIONS-GATE (NUR LOKAL INSTALLIERT)
  // -----------------------------------------------------------------------

  /**
   * Prüft zuverlässig, ob die App als lokal installierte PWA (Standalone) gestartet wurde
   */
  function isStandalonePWA() {
    try {
      if (window.navigator && window.navigator.standalone === true) {
        return true;
      }
      if (typeof window.matchMedia === 'function') {
        if (
          window.matchMedia('(display-mode: fullscreen)').matches ||
          window.matchMedia('(display-mode: standalone)').matches ||
          window.matchMedia('(display-mode: window-controls-overlay)').matches ||
          window.matchMedia('(display-mode: minimal-ui)').matches
        ) {
          return true;
        }
      }
      if (document.referrer && document.referrer.startsWith('android-app://')) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * Erkennt Apple-Hardware (iPhone, iPad inkl. iPadOS Desktop-UA, macOS) und Safari
   */
  function detectApplePlatform() {
    const ua = navigator.userAgent || '';
    const platform = navigator.platform || '';
    const maxTouch = navigator.maxTouchPoints || 0;

    const isIOS = /iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
    const isMacOS = !isIOS && (/Macintosh|Mac OS X/.test(ua) || /Mac/.test(platform));
    const isSafari =
      /Safari/.test(ua) &&
      !/Chrome|Chromium|CriOS|Edg|EdgiOS|FxiOS|Firefox|OPR|Opera/.test(ua);

    return { isIOS, isMacOS, isSafari };
  }

  /**
   * Schaltet je nach Modus zwischen Installations-Gate (Browser) und App-Shell (Standalone) um
   */
  function updateInstallGateUI() {
    const gateView = document.getElementById('install-gate-view');
    const appShell = document.getElementById('app-shell-root');
    const errorBanner = document.getElementById('storage-error-banner');

    if (isStandalonePWA()) {
      if (gateView) gateView.hidden = true;
      if (appShell) appShell.hidden = false;
      if (!appShellBootstrapped) {
        bootstrapMainApp();
      } else {
        updateStorageMonitorUI();
      }
      return;
    }

    // Im normalen Browser: App komplett ausblenden, nur Installations-Screen zeigen
    if (appShell) appShell.hidden = true;
    if (errorBanner) errorBanner.hidden = true;
    if (gateView) gateView.hidden = false;

    const standardPanel = document.getElementById('install-gate-standard');
    const iosPanel = document.getElementById('install-gate-ios');
    const macosPanel = document.getElementById('install-gate-macos');
    const iosNonSafariWarn = document.getElementById('ios-non-safari-warning');

    const { isIOS, isMacOS, isSafari } = detectApplePlatform();

    if (isIOS) {
      if (iosPanel) iosPanel.hidden = false;
      if (macosPanel) macosPanel.hidden = true;
      if (standardPanel) standardPanel.hidden = true;
      if (iosNonSafariWarn) iosNonSafariWarn.hidden = isSafari;
    } else if (isMacOS && !deferredInstallPrompt) {
      // Auf macOS Safari (oder Mac ohne Chrome/Edge Install-Prompt) klare macOS-Anleitung zeigen
      if (iosPanel) iosPanel.hidden = true;
      if (macosPanel) macosPanel.hidden = false;
      if (standardPanel) standardPanel.hidden = true;
    } else {
      // Standard-Browser (Android, Windows, Linux, ChromeOS, Mac Chrome/Edge mit Prompt)
      if (iosPanel) iosPanel.hidden = true;
      if (macosPanel) macosPanel.hidden = true;
      if (standardPanel) standardPanel.hidden = false;
    }

    renderInstallGateShare();
  }

  /**
   * Generiert zur Laufzeit den QR-Code im Browser-Installations-Gate
   */
  function renderInstallGateShare() {
    const qrBlock = document.getElementById('gate-qr-block');
    const qrContainer = document.getElementById('gate-qr-container');
    const urlDisplay = document.getElementById('gate-share-url-display');
    const nonHttpHint = document.getElementById('gate-qr-non-http-hint');

    const detectedUrl = getDetectedHttpShareUrl();

    if (!detectedUrl) {
      if (qrBlock) qrBlock.hidden = true;
      if (nonHttpHint) nonHttpHint.hidden = false;
      return;
    }

    if (nonHttpHint) nonHttpHint.hidden = true;
    if (qrBlock) qrBlock.hidden = false;
    if (urlDisplay) urlDisplay.textContent = detectedUrl;

    if (
      qrContainer &&
      typeof window.LocalQRCode !== 'undefined' &&
      typeof window.LocalQRCode.generateSVG === 'function'
    ) {
      try {
        qrContainer.innerHTML = window.LocalQRCode.generateSVG(detectedUrl, {
          quietZone: 4,
          darkColor: '#0f2b23',
          lightColor: '#ffffff',
          ariaLabel: `QR-Code zur App-Adresse ${detectedUrl}`
        });
      } catch (err) {
        qrContainer.innerHTML = `<p class="gate-qr-hint">${escapeHTML(err.message || 'QR-Code konnte nicht erzeugt werden.')}</p>`;
      }
    }
  }

  /**
   * Klick auf den „Teilen“-Button im Browser-Installations-Gate
   */
  async function handleInstallGateShareClick() {
    const url = getDetectedHttpShareUrl() || window.location.href;
    if (!url) return;

    if (
      (location.protocol === 'http:' || location.protocol === 'https:') &&
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function'
    ) {
      try {
        await navigator.share({
          title: 'Stempel-Tracker (Belohnungsstunde)',
          text: 'Installiere den offline-fähigen Stempel-Tracker direkt auf deinem Gerät:',
          url
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return;
        }
      }
    }

    await copyTextToClipboard(url, 'App-Adresse zum Teilen in die Zwischenablage kopiert.');
  }

  /**
   * Klick auf den „App jetzt installieren“-Button im Browser
   */
  async function handlePWAInstallClick() {
    const hintBox = document.getElementById('install-gate-hint');
    const hintText = document.getElementById('install-gate-hint-text');

    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;

        if (choice && choice.outcome === 'accepted') {
          if (hintBox && hintText) {
            hintBox.hidden = false;
            hintText.textContent =
              'Installation gestartet! Du kannst dieses Browser-Fenster schließen und den Stempel-Tracker direkt über dein App-Symbol öffnen.';
          }
          showSnackbar('Installation gestartet!');
        } else if (hintBox && hintText) {
          hintBox.hidden = false;
          hintText.textContent =
            'Installation abgebrochen. Tippe erneut auf „App jetzt installieren“, wenn du bereit bist.';
        }
      } catch (_) {
        if (hintBox && hintText) {
          hintBox.hidden = false;
          hintText.textContent =
            'Der automatische Installations-Dialog konnte nicht geöffnet werden. Nutze bitte das Installations-Symbol in der Adressleiste oder im Browser-Menü.';
        }
      }
      return;
    }

    // Fallback-Hinweis, falls der Browser kein beforeinstallprompt bereitstellt (z. B. bereits installiert oder Firefox)
    if (hintBox && hintText) {
      hintBox.hidden = false;
      const isSecureContextOrLocal =
        location.protocol === 'https:' ||
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1';

      if (!isSecureContextOrLocal) {
        hintText.textContent =
          'Hinweis: Für die PWA-Installation muss die App über HTTPS (oder localhost) aufgerufen werden. Aktuell läuft sie über ' +
          location.protocol +
          '.';
      } else {
        hintText.textContent =
          'Falls die App bereits installiert ist, öffne sie bitte direkt über dein Startmenü / deinen Startbildschirm. Andernfalls wähle im Browser-Menü bzw. in der Adressleiste „App installieren“ oder „Zum Startbildschirm hinzufügen“.';
      }
    }
  }

  // -----------------------------------------------------------------------
  // HILFSFUNKTIONEN: UUID, ZAHLEN, SCHWELLE & FORMATIERUNG
  // -----------------------------------------------------------------------

  function generateUUID() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (_) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function roundToHalf(value) {
    let normalized = value;
    if (typeof normalized === 'string') {
      normalized = normalized.trim().replace(',', '.');
    }
    const num = Number(normalized);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 2) / 2;
  }

  function formatStampNumber(value) {
    const num = roundToHalf(value);
    return Number.isInteger(num)
      ? num.toString()
      : num.toFixed(1).replace('.', ',');
  }

  function formatPercent(percent) {
    const safe = Number.isFinite(percent) ? percent : 0;
    return `${safe.toFixed(1).replace('.', ',')} %`;
  }

  /**
   * Liefert die aktuell eingestellte Belohnungs-Schwelle in % (Standard: 80 %)
   */
  function getQualificationThreshold() {
    const raw = appData?.settings?.thresholdPercent;
    const rounded = roundToHalf(raw ?? DEFAULT_THRESHOLD_PERCENT);
    if (!Number.isFinite(rounded) || rounded < 1) return DEFAULT_THRESHOLD_PERCENT;
    return Math.min(100, Math.max(1, rounded));
  }

  function evaluateStamps(earnedStamps, maxStamps) {
    const max = roundToHalf(maxStamps);
    const earned = Math.max(0, Math.min(max, roundToHalf(earnedStamps)));
    if (max <= 0) {
      return {
        earned,
        max: 0,
        percent: 0,
        isQualified: false
      };
    }
    const percent = (earned / max) * 100;
    const threshold = getQualificationThreshold();
    const isQualified = percent >= threshold - 1e-9;
    return {
      earned,
      max,
      percent,
      isQualified
    };
  }

  function getInitials(name) {
    const cleaned = String(name || '').trim();
    if (!cleaned) return '?';
    const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }

  function escapeHTML(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
  }

  function escapeSelector(str) {
    const val = String(str ?? '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return val.replace(/["\\]/g, '\\$&');
  }

  function getByteSize(str) {
    const s = String(str ?? '');
    try {
      if (typeof Blob !== 'undefined') {
        return new Blob([s]).size;
      }
    } catch (_) {}
    return s.length;
  }

  // -----------------------------------------------------------------------
  // KALENDERWOCHEN- & DATUMSBERECHNUNG (ISO-8601)
  // -----------------------------------------------------------------------

  function getISOWeekKeyFromDate(dateInput) {
    const d = new Date(Date.UTC(
      dateInput.getFullYear(),
      dateInput.getMonth(),
      dateInput.getDate()
    ));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    const isoYear = d.getUTCFullYear();
    return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
  }

  function getMondayFromISOWeekKey(weekKey) {
    const match = /^(\d{4})-W(\d{2})$/.exec(String(weekKey).trim());
    if (!match) {
      return getMondayFromISOWeekKey(getISOWeekKeyFromDate(new Date()));
    }
    const year = parseInt(match[1], 10);
    const week = parseInt(match[2], 10);

    const jan4 = new Date(Date.UTC(year, 0, 4));
    const jan4Day = jan4.getUTCDay() || 7;
    const mondayWeek1 = new Date(jan4);
    mondayWeek1.setUTCDate(jan4.getUTCDate() - jan4Day + 1);

    const targetMondayUTC = new Date(mondayWeek1);
    targetMondayUTC.setUTCDate(mondayWeek1.getUTCDate() + (week - 1) * 7);

    return new Date(
      targetMondayUTC.getUTCFullYear(),
      targetMondayUTC.getUTCMonth(),
      targetMondayUTC.getUTCDate()
    );
  }

  function shiftWeekKey(weekKey, deltaWeeks) {
    const monday = getMondayFromISOWeekKey(weekKey);
    monday.setDate(monday.getDate() + deltaWeeks * 7);
    return getISOWeekKeyFromDate(monday);
  }

  function formatDateISO(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getWeekMeta(weekKey) {
    const monday = getMondayFromISOWeekKey(weekKey);
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);

    const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
    const weekNumber = match ? parseInt(match[2], 10) : 1;

    const monDay = String(monday.getDate()).padStart(2, '0');
    const monMonth = String(monday.getMonth() + 1).padStart(2, '0');
    const friDay = String(friday.getDate()).padStart(2, '0');
    const friMonth = String(friday.getMonth() + 1).padStart(2, '0');
    const friYear = friday.getFullYear();

    const monYearPart = monday.getFullYear() !== friYear ? `${monday.getFullYear()}` : '';
    const shortRange = `${monDay}.${monMonth}.${monYearPart} – ${friDay}.${friMonth}.${friYear}`;
    const displayRange = `Mo, ${monDay}.${monMonth}. – Fr, ${friDay}.${friMonth}.${friYear}`;
    const weekLabel = `KW ${weekNumber} (${shortRange})`;

    return {
      weekKey,
      weekNumber,
      kwTitle: `KW ${weekNumber}`,
      shortRange,
      displayRange,
      weekLabel,
      mondayISO: formatDateISO(monday)
    };
  }

  // -----------------------------------------------------------------------
  // SPEICHERPLATZ-ÜBERWACHUNG & LOCALSTORAGE PERSISTENZ
  // -----------------------------------------------------------------------

  function calculateStorageStats() {
    let rawJson = safeStorage.getItem(STORAGE_KEY);
    if (!rawJson) {
      rawJson = JSON.stringify(appData);
    }

    const appKeyBytes = getByteSize(rawJson);
    const usageRatio = appKeyBytes / LOCALSTORAGE_LIMIT_BYTES;
    const usagePercent = Math.min(100, usageRatio * 100);
    const isCritical =
      simulateFullStorage ||
      quotaExceededErrorTriggered ||
      usageRatio >= CRITICAL_STORAGE_THRESHOLD;

    return {
      totalBytes: appKeyBytes,
      appKeyBytes,
      limitBytes: LOCALSTORAGE_LIMIT_BYTES,
      usageRatio,
      usagePercent,
      isCritical
    };
  }

  function updateStorageMonitorUI() {
    const stats = calculateStorageStats();
    isWriteLocked = stats.isCritical;

    // Banner nur im Standalone-Modus anzeigen
    const banner = document.getElementById('storage-error-banner');
    const bannerDetail = document.getElementById('storage-banner-detail');
    if (banner) {
      banner.hidden = !isStandalonePWA() || !isWriteLocked;
      if (bannerDetail) {
        const usedKB = (stats.totalBytes / 1024).toFixed(1).replace('.', ',');
        const maxKB = Math.round(stats.limitBytes / 1024).toLocaleString('de-DE');
        if (simulateFullStorage) {
          bannerDetail.textContent = `Test-Simulation aktiv (${usedKB} KB von ~${maxKB} KB belegt). Alle Schreibvorgänge sind gesperrt.`;
        } else if (quotaExceededErrorTriggered) {
          bannerDetail.textContent = `Browser meldete QuotaExceededError (${usedKB} KB belegt). Alle Schreibvorgänge sind gesperrt.`;
        } else {
          bannerDetail.textContent = `Kritische Auslastung erreicht: ${usedKB} KB von ~${maxKB} KB (${stats.usagePercent.toFixed(1).replace('.', ',')} %). Schreibschutz aktiv.`;
        }
      }
    }

    const writeButtons = document.querySelectorAll('[data-write-action="true"]');
    writeButtons.forEach((el) => {
      if (el.tagName === 'BUTTON' || el.tagName === 'INPUT') {
        el.disabled = isWriteLocked;
      } else {
        el.setAttribute('aria-disabled', isWriteLocked ? 'true' : 'false');
      }
    });

    const importFileInput = document.getElementById('input-import-file');
    if (importFileInput) importFileInput.disabled = isWriteLocked;

    const kbText = document.getElementById('storage-kb-text');
    const percentText = document.getElementById('storage-percent-text');
    const progressFill = document.getElementById('storage-progress-fill');
    const progressBar = document.getElementById('storage-progressbar');
    const healthChip = document.getElementById('storage-health-chip');
    const detailsMeta = document.getElementById('storage-details-meta');

    const displayBytes = simulateFullStorage
      ? Math.max(stats.totalBytes, Math.round(stats.limitBytes * 0.94))
      : stats.totalBytes;
    const displayPercent = simulateFullStorage
      ? Math.max(stats.usagePercent, 94.0)
      : stats.usagePercent;

    const usedKBFormatted = (displayBytes >= 1024
      ? (displayBytes / 1024).toFixed(1)
      : (displayBytes / 1024).toFixed(2)
    ).replace('.', ',');
    const limitKBFormatted = Math.round(stats.limitBytes / 1024).toLocaleString('de-DE');

    if (kbText) {
      kbText.textContent = `${usedKBFormatted} KB von ~${limitKBFormatted} KB belegt`;
    }
    if (percentText) {
      percentText.textContent = `${displayPercent.toFixed(1).replace('.', ',')} %`;
    }
    if (progressFill) {
      progressFill.style.width = `${Math.min(100, displayPercent)}%`;
      progressFill.style.backgroundColor = isWriteLocked
        ? 'var(--md-sys-color-error)'
        : 'var(--md-sys-color-primary)';
    }
    if (progressBar) {
      progressBar.setAttribute('aria-valuenow', Math.round(displayPercent).toString());
    }
    if (healthChip) {
      if (isWriteLocked) {
        healthChip.className = 'status-chip status-chip-not-qualified';
        healthChip.textContent = 'Speicher voll · Schreibschutz';
      } else {
        healthChip.className = 'status-chip status-chip-ok';
        healthChip.textContent = 'Speicher OK';
      }
    }
    if (detailsMeta) {
      const weekCount = Object.keys(appData.records || {}).length;
      const studentCount = (appData.students || []).length;
      detailsMeta.innerHTML = `Key: <code>${STORAGE_KEY}</code> · ${studentCount} SuS · ${weekCount} gespeicherte Woche${weekCount === 1 ? '' : 'n'}`;
    }

    try {
      const estimateMeta = document.getElementById('storage-estimate-meta');
      if (estimateMeta && typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
        Promise.resolve(navigator.storage.estimate())
          .then((estimate) => {
            if (estimate && typeof estimate.quota === 'number') {
              const originUsedKB = ((estimate.usage || 0) / 1024).toFixed(1).replace('.', ',');
              const originQuotaMB = (estimate.quota / (1024 * 1024)).toFixed(0);
              estimateMeta.textContent = `Origin-Speicher: ${originUsedKB} KB / ${originQuotaMB} MB`;
            }
          })
          .catch(() => {});
      }
    } catch (_) {}
  }

  function loadDataFromStorage() {
    try {
      const raw = safeStorage.getItem(STORAGE_KEY);
      if (!raw) {
        appData = {
          settings: { thresholdPercent: DEFAULT_THRESHOLD_PERCENT },
          students: [],
          records: {}
        };
        return;
      }
      const parsed = JSON.parse(raw);
      const parsedThreshold = roundToHalf(parsed?.settings?.thresholdPercent ?? DEFAULT_THRESHOLD_PERCENT);
      const validThreshold =
        Number.isFinite(parsedThreshold) && parsedThreshold >= 1 && parsedThreshold <= 100
          ? parsedThreshold
          : DEFAULT_THRESHOLD_PERCENT;

      const validStudents = Array.isArray(parsed?.students)
        ? parsed.students
            .filter((s) => s && typeof s === 'object')
            .map((s) => ({
              id: String(s.id || generateUUID()),
              name: String(s.name || 'Unbekannt').trim() || 'Unbekannt',
              defaultMaxStamps: Math.max(0.5, Math.min(200, roundToHalf(s.defaultMaxStamps ?? 25)))
            }))
        : [];
      const validRecords =
        parsed?.records && typeof parsed.records === 'object' && !Array.isArray(parsed.records)
          ? parsed.records
          : {};

      appData = {
        settings: { thresholdPercent: validThreshold },
        students: validStudents,
        records: validRecords
      };
    } catch (err) {
      console.warn('Fehler beim Laden aus localStorage, initialisiere neu:', err);
      appData = {
        settings: { thresholdPercent: DEFAULT_THRESHOLD_PERCENT },
        students: [],
        records: {}
      };
    }
  }

  function saveDataToStorage(options = {}) {
    const { allowWhenLocked = false } = options;

    if (!allowWhenLocked && isWriteLocked) {
      updateStorageMonitorUI();
      showSnackbar('Speichern blockiert: Lokaler Speicher ist voll!');
      return false;
    }

    const serialized = JSON.stringify(appData);
    const projectedBytes = getByteSize(serialized);

    if (!allowWhenLocked && (simulateFullStorage || projectedBytes / LOCALSTORAGE_LIMIT_BYTES >= CRITICAL_STORAGE_THRESHOLD)) {
      quotaExceededErrorTriggered = !simulateFullStorage;
      updateStorageMonitorUI();
      showSnackbar('Lokaler Speicher voll (≥ 90 %)! Schreibschutz aktiviert.');
      return false;
    }

    try {
      safeStorage.setItem(STORAGE_KEY, serialized);
      if (projectedBytes / LOCALSTORAGE_LIMIT_BYTES < CRITICAL_STORAGE_THRESHOLD) {
        quotaExceededErrorTriggered = false;
      }
      updateStorageMonitorUI();
      return true;
    } catch (err) {
      const isQuotaError =
        err &&
        (err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22 ||
          err.code === 1014);

      if (isQuotaError) {
        quotaExceededErrorTriggered = true;
        updateStorageMonitorUI();
        showSnackbar('Fehler: Lokaler Speicher voll (QuotaExceededError)!');
        return false;
      }

      updateStorageMonitorUI();
      return true;
    }
  }

  // -----------------------------------------------------------------------
  // WOCHENDATEN-ZUGRIFF & BERECHNUNG
  // -----------------------------------------------------------------------

  function getStudentEntryForWeek(student, weekKey) {
    const weekRecord = appData.records[weekKey];
    if (weekRecord && weekRecord.entries && weekRecord.entries[student.id]) {
      const saved = weekRecord.entries[student.id];
      const maxStamps = roundToHalf(saved.maxStamps ?? student.defaultMaxStamps ?? 25);
      const earnedStamps = Math.max(0, Math.min(maxStamps, roundToHalf(saved.earnedStamps ?? 0)));
      return { maxStamps, earnedStamps, isSaved: true };
    }
    const defaultMax = roundToHalf(student.defaultMaxStamps ?? 25);
    return {
      maxStamps: defaultMax,
      earnedStamps: 0,
      isSaved: false
    };
  }

  function updateStudentWeekEntry(studentId, newMax, newEarned) {
    if (isWriteLocked) {
      showSnackbar('Schreibschutz aktiv: Lokaler Speicher ist voll!');
      renderTrackerView();
      return false;
    }

    const student = appData.students.find((s) => s.id === studentId);
    const fallbackMax = student ? student.defaultMaxStamps : 25;

    const validMax = Math.max(0.5, Math.min(200, roundToHalf(newMax ?? fallbackMax)));
    const validEarned = Math.max(0, Math.min(validMax, roundToHalf(newEarned ?? 0)));

    const meta = getWeekMeta(currentWeekKey);
    const hadRecord = Boolean(appData.records[currentWeekKey]);
    const previousRecordClone = hadRecord
      ? JSON.parse(JSON.stringify(appData.records[currentWeekKey]))
      : null;

    if (!appData.records[currentWeekKey]) {
      appData.records[currentWeekKey] = {
        weekLabel: meta.weekLabel,
        entries: {}
      };
    } else {
      appData.records[currentWeekKey].weekLabel = meta.weekLabel;
      if (!appData.records[currentWeekKey].entries) {
        appData.records[currentWeekKey].entries = {};
      }
    }

    appData.students.forEach((s) => {
      if (!appData.records[currentWeekKey].entries[s.id]) {
        appData.records[currentWeekKey].entries[s.id] = {
          maxStamps: roundToHalf(s.defaultMaxStamps),
          earnedStamps: 0
        };
      }
    });

    appData.records[currentWeekKey].entries[studentId] = {
      maxStamps: validMax,
      earnedStamps: validEarned
    };

    const ok = saveDataToStorage();
    if (!ok) {
      if (hadRecord && previousRecordClone) {
        appData.records[currentWeekKey] = previousRecordClone;
      } else {
        delete appData.records[currentWeekKey];
      }
      return false;
    }

    updateWeekHeaderUI();
    updateRewardSummaryUI();
    updateStudentCardLiveUI(studentId);
    updateWeekSaveFeedback('Automatisch gespeichert', 'saved');
    return true;
  }

  function saveCurrentWeekExplicitly() {
    if (isWriteLocked) {
      showSnackbar('Speichern nicht möglich: Lokaler Speicher ist voll!');
      return;
    }
    if (appData.students.length === 0) {
      showSnackbar('Bitte lege zuerst Schülerinnen oder Schüler im Reiter „Schüler/innen“ an.');
      switchTab('students');
      document.getElementById('input-student-name')?.focus();
      return;
    }

    const meta = getWeekMeta(currentWeekKey);
    if (!appData.records[currentWeekKey]) {
      appData.records[currentWeekKey] = {
        weekLabel: meta.weekLabel,
        entries: {}
      };
    }
    appData.records[currentWeekKey].weekLabel = meta.weekLabel;
    if (!appData.records[currentWeekKey].entries) {
      appData.records[currentWeekKey].entries = {};
    }

    appData.students.forEach((student) => {
      const current = getStudentEntryForWeek(student, currentWeekKey);
      appData.records[currentWeekKey].entries[student.id] = {
        maxStamps: current.maxStamps,
        earnedStamps: current.earnedStamps
      };
    });

    if (saveDataToStorage()) {
      updateWeekHeaderUI();
      renderTrackerView();
      renderSettingsView();
      updateWeekSaveFeedback(`Gespeichert (${meta.kwTitle})`, 'saved');
      showSnackbar(`Wochenergebnisse für ${meta.weekLabel} gespeichert.`);
    }
  }

  // -----------------------------------------------------------------------
  // UI-RENDERING: WOCHEN-HEADER, SCHWELLE & BELOHNUNGSSTUNDE
  // -----------------------------------------------------------------------

  function updateThresholdLabelsUI() {
    const threshold = getQualificationThreshold();
    const headerSub = document.getElementById('app-header-subtitle');
    const rewardTitle = document.getElementById('reward-card-title');
    const settingBadge = document.getElementById('setting-threshold-badge');
    const rangeInput = document.getElementById('range-setting-threshold');
    const numInput = document.getElementById('input-setting-threshold');

    if (headerSub) {
      headerSub.textContent = `Belohnungsstunde (${formatStampNumber(threshold)} %-Ziel)`;
    }
    if (rewardTitle) {
      rewardTitle.textContent = `Belohnungsstunde (Schwelle ≥ ${formatPercent(threshold)})`;
    }
    if (settingBadge) {
      settingBadge.textContent = `≥ ${formatPercent(threshold)}`;
    }
    if (rangeInput && document.activeElement !== rangeInput) {
      rangeInput.value = String(Math.round(threshold));
    }
    if (numInput && document.activeElement !== numInput) {
      numInput.value = String(threshold);
    }

    document.querySelectorAll('[data-preset-threshold]').forEach((chip) => {
      const val = Number(chip.dataset.presetThreshold);
      chip.classList.toggle('active', Math.abs(val - threshold) < 0.01);
    });
  }

  function updateWeekHeaderUI() {
    const meta = getWeekMeta(currentWeekKey);
    const todayWeekKey = getISOWeekKeyFromDate(new Date());
    const isCurrentWeek = currentWeekKey === todayWeekKey;
    const hasSavedRecord = Boolean(
      appData.records[currentWeekKey] &&
      appData.records[currentWeekKey].entries &&
      Object.keys(appData.records[currentWeekKey].entries).length > 0
    );

    const kwEl = document.getElementById('current-week-kw');
    const rangeEl = document.getElementById('current-week-range');
    const indicatorEl = document.getElementById('week-record-indicator');
    const weekInput = document.getElementById('native-week-input');
    const dateInput = document.getElementById('native-date-input');
    const jumpTodayBtn = document.getElementById('btn-jump-current-week');
    const deleteWeekBtn = document.getElementById('btn-delete-current-week');

    if (kwEl) kwEl.textContent = meta.kwTitle;
    if (rangeEl) rangeEl.textContent = meta.displayRange;

    if (indicatorEl) {
      if (hasSavedRecord && isCurrentWeek) {
        indicatorEl.textContent = 'Aktuelle Woche · Gespeichert';
        indicatorEl.className = 'week-state-chip chip-saved';
      } else if (hasSavedRecord) {
        indicatorEl.textContent = 'Gespeichertes Ergebnis';
        indicatorEl.className = 'week-state-chip chip-saved';
      } else if (isCurrentWeek) {
        indicatorEl.textContent = 'Aktuelle Woche';
        indicatorEl.className = 'week-state-chip';
      } else {
        indicatorEl.textContent = 'Noch keine Einträge';
        indicatorEl.className = 'week-state-chip chip-empty';
      }
    }

    if (weekInput && weekInput.value !== currentWeekKey) {
      weekInput.value = currentWeekKey;
    }
    if (dateInput && dateInput.value !== meta.mondayISO) {
      dateInput.value = meta.mondayISO;
    }
    if (jumpTodayBtn) {
      jumpTodayBtn.disabled = isCurrentWeek;
    }
    if (deleteWeekBtn) {
      deleteWeekBtn.disabled = !hasSavedRecord;
    }
  }

  function updateWeekSaveFeedback(text, stateClass = '') {
    const textEl = document.getElementById('week-save-status-text');
    const dotEl = document.querySelector('#week-save-feedback .status-dot');
    if (textEl) {
      textEl.textContent = isWriteLocked
        ? 'Schreibschutz aktiv (Speicher voll)'
        : text;
    }
    if (dotEl) {
      dotEl.className = 'status-dot';
      if (isWriteLocked) {
        dotEl.classList.add('locked');
      } else if (stateClass) {
        dotEl.classList.add(stateClass);
      }
    }
  }

  function updateRewardSummaryUI() {
    const meta = getWeekMeta(currentWeekKey);
    const threshold = getQualificationThreshold();
    const subtitleEl = document.getElementById('reward-summary-subtitle');
    const countBadgeEl = document.getElementById('reward-count-badge');
    const containerEl = document.getElementById('reward-participants-container');

    updateThresholdLabelsUI();

    if (subtitleEl) {
      subtitleEl.textContent = `${meta.weekLabel} · Mindestens ${formatPercent(threshold)} für Teilnahme`;
    }

    const totalStudents = appData.students.length;
    const qualifiedStudents = [];

    appData.students.forEach((student) => {
      const entry = getStudentEntryForWeek(student, currentWeekKey);
      const evalResult = evaluateStamps(entry.earnedStamps, entry.maxStamps);
      if (evalResult.isQualified) {
        qualifiedStudents.push({ student, evalResult });
      }
    });

    if (countBadgeEl) {
      countBadgeEl.textContent = `${qualifiedStudents.length} / ${totalStudents} Dabei`;
    }

    if (!containerEl) return;

    if (totalStudents === 0) {
      containerEl.innerHTML = `<p class="participant-empty-hint">Noch keine Schülerinnen oder Schüler angelegt.</p>`;
      return;
    }

    if (qualifiedStudents.length === 0) {
      containerEl.innerHTML = `<p class="participant-empty-hint">In dieser Woche hat bisher noch niemand die ${formatPercent(threshold)}-Marke erreicht.</p>`;
      return;
    }

    containerEl.innerHTML = qualifiedStudents
      .map(({ student, evalResult }) => `
        <span class="participant-chip">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
          </svg>
          <span>${escapeHTML(student.name)} (${formatPercent(evalResult.percent)})</span>
        </span>
      `)
      .join('');
  }

  // -----------------------------------------------------------------------
  // UI-RENDERING: HAUPTANSICHT (STEMPELERFASSUNG)
  // -----------------------------------------------------------------------

  function getThresholdMarkerMeta(maxStamps, thresholdPercent) {
    const needed = Math.max(0, Math.ceil((maxStamps * (thresholdPercent / 100) - 1e-9) * 2) / 2);
    const labelTranslateX = thresholdPercent >= 96 ? '-100%' : thresholdPercent <= 4 ? '0%' : '-50%';
    const lineTranslateX = thresholdPercent >= 99.5 ? '-100%' : thresholdPercent <= 0.5 ? '0%' : '-50%';
    return {
      needed,
      neededLabel: formatStampNumber(needed),
      labelTranslateX,
      lineTranslateX
    };
  }

  function updateStudentCardLiveUI(studentId) {
    const card = document.querySelector(`.student-stamp-card[data-student-id="${escapeSelector(studentId)}"]`);
    if (!card) return;

    const student = appData.students.find((s) => s.id === studentId);
    if (!student) return;

    const threshold = getQualificationThreshold();
    const entry = getStudentEntryForWeek(student, currentWeekKey);
    const evalResult = evaluateStamps(entry.earnedStamps, entry.maxStamps);

    if (filterOnlyQualified && !evalResult.isQualified) {
      renderTrackerView();
      return;
    }

    card.classList.toggle('is-qualified', evalResult.isQualified);
    card.classList.toggle('is-not-qualified', !evalResult.isQualified);

    const markerMeta = getThresholdMarkerMeta(evalResult.max, threshold);
    const hintEl = card.querySelector('.student-default-hint');
    if (hintEl) {
      hintEl.innerHTML = `${formatStampNumber(threshold)} %-Ziel: mind. <strong>${markerMeta.neededLabel}</strong> von ${formatStampNumber(evalResult.max)} Stempeln`;
    }

    const statusChip = card.querySelector('[data-role="status-chip"]');
    if (statusChip) {
      if (evalResult.isQualified) {
        statusChip.className = 'status-chip status-chip-qualified';
        statusChip.innerHTML = `
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
          </svg>
          <span>Dabei (${formatPercent(evalResult.percent)})</span>
        `;
      } else {
        statusChip.className = 'status-chip status-chip-not-qualified';
        statusChip.innerHTML = `
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
          </svg>
          <span>Nicht dabei (${formatPercent(evalResult.percent)})</span>
        `;
      }
    }

    const progressContainer = card.querySelector('.stamp-progress-container');
    if (progressContainer) {
      progressContainer.title = `Fortschritt: ${formatPercent(evalResult.percent)} (Zielmarke: ${markerMeta.neededLabel} Stempel / ${formatStampNumber(threshold)} %)`;
    }

    const progressFill = card.querySelector('[data-role="progress-fill"]');
    if (progressFill) {
      progressFill.style.width = `${Math.min(100, Math.max(0, evalResult.percent))}%`;
    }

    const thresholdLabel = card.querySelector('[data-role="threshold-label"]');
    if (thresholdLabel) {
      thresholdLabel.textContent = markerMeta.neededLabel;
      thresholdLabel.style.left = `${threshold}%`;
      thresholdLabel.style.transform = `translateX(${markerMeta.labelTranslateX})`;
    }

    const thresholdMarker = card.querySelector('.threshold-marker-80');
    if (thresholdMarker) {
      thresholdMarker.style.left = `${threshold}%`;
      thresholdMarker.style.transform = `translateX(${markerMeta.lineTranslateX})`;
      thresholdMarker.title = `Zielmarke: mind. ${markerMeta.neededLabel} Stempel (${formatStampNumber(threshold)} %)`;
    }

    const maxInput = card.querySelector('[data-role="input-max"]');
    const earnedInput = card.querySelector('[data-role="input-earned"]');
    if (maxInput && document.activeElement !== maxInput) {
      maxInput.value = evalResult.max;
    }
    if (earnedInput) {
      earnedInput.max = evalResult.max;
      if (document.activeElement !== earnedInput) {
        earnedInput.value = evalResult.earned;
      }
    }

    const resetDefaultBtn = card.querySelector('[data-action="reset-default-max"]');
    if (resetDefaultBtn) {
      resetDefaultBtn.hidden = evalResult.max === roundToHalf(student.defaultMaxStamps);
    }

    const setMaxBtn = card.querySelector('[data-action="set-earned-max"]');
    if (setMaxBtn) {
      setMaxBtn.textContent = `100 % (${formatStampNumber(evalResult.max)})`;
    }

    const earnedMinusBtn = card.querySelector('[data-action="earned-minus"]');
    const earnedPlusBtn = card.querySelector('[data-action="earned-plus"]');
    const maxMinusBtn = card.querySelector('[data-action="max-minus"]');

    if (earnedMinusBtn) earnedMinusBtn.disabled = isWriteLocked || evalResult.earned <= 0;
    if (earnedPlusBtn) earnedPlusBtn.disabled = isWriteLocked || evalResult.earned >= evalResult.max;
    if (maxMinusBtn) maxMinusBtn.disabled = isWriteLocked || evalResult.max <= 0.5;
  }

  function renderTrackerView() {
    updateWeekHeaderUI();
    updateRewardSummaryUI();

    const threshold = getQualificationThreshold();
    const gridEl = document.getElementById('tracker-students-grid');
    const navBadgeEl = document.getElementById('nav-student-count');
    if (navBadgeEl) {
      navBadgeEl.textContent = String(appData.students.length);
    }
    if (!gridEl) return;

    const hasSavedWeek = Boolean(appData.records[currentWeekKey]);
    updateWeekSaveFeedback(
      hasSavedWeek ? 'Wochenergebnisse gespeichert' : 'Noch keine Einträge für diese Woche gespeichert',
      hasSavedWeek ? 'saved' : ''
    );

    if (appData.students.length === 0) {
      gridEl.innerHTML = `
        <div class="empty-state-box">
          <h3 class="empty-state-title">Noch keine Schülerinnen &amp; Schüler angelegt</h3>
          <p class="empty-state-text">
            Lege deine Klasse im Reiter „Schüler/innen“ an oder lade eine Beispielklasse mit 5 SuS.
          </p>
          <div class="empty-state-actions">
            <button type="button" class="m3-btn m3-btn-filled" data-action="goto-students">
              Schüler/innen anlegen
            </button>
            <button type="button" class="m3-btn m3-btn-tonal" data-action="load-demo-students" ${isWriteLocked ? 'disabled' : ''}>
              Beispielklasse anlegen (5 SuS)
            </button>
          </div>
        </div>
      `;
      renderDeletedStudentsInWeek();
      return;
    }

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const visibleStudents = appData.students.filter((student) => {
      if (normalizedQuery && !student.name.toLowerCase().includes(normalizedQuery)) {
        return false;
      }
      if (filterOnlyQualified) {
        const entry = getStudentEntryForWeek(student, currentWeekKey);
        const evalResult = evaluateStamps(entry.earnedStamps, entry.maxStamps);
        return evalResult.isQualified;
      }
      return true;
    });

    if (visibleStudents.length === 0) {
      gridEl.innerHTML = `
        <div class="empty-state-box">
          <h3 class="empty-state-title">Keine passenden Einträge gefunden</h3>
          <p class="empty-state-text">
            ${filterOnlyQualified
              ? `Für die aktuellen Filterkriterien hat noch kein/e Schüler/in mindestens ${formatPercent(threshold)} erreicht.`
              : 'Kein Name entspricht deiner Suche.'}
          </p>
          <div class="empty-state-actions">
            <button type="button" class="m3-btn m3-btn-tonal" data-action="reset-filters">
              Alle Filter zurücksetzen
            </button>
          </div>
        </div>
      `;
      renderDeletedStudentsInWeek();
      return;
    }

    gridEl.innerHTML = visibleStudents
      .map((student) => {
        const entry = getStudentEntryForWeek(student, currentWeekKey);
        const evalResult = evaluateStamps(entry.earnedStamps, entry.maxStamps);
        const isModifiedMax = evalResult.max !== roundToHalf(student.defaultMaxStamps);
        const markerMeta = getThresholdMarkerMeta(evalResult.max, threshold);

        const statusChipHTML = evalResult.isQualified
          ? `
            <span class="status-chip status-chip-qualified" data-role="status-chip">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
              </svg>
              <span>Dabei (${formatPercent(evalResult.percent)})</span>
            </span>
          `
          : `
            <span class="status-chip status-chip-not-qualified" data-role="status-chip">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
              </svg>
              <span>Nicht dabei (${formatPercent(evalResult.percent)})</span>
            </span>
          `;

        return `
          <article class="student-stamp-card ${evalResult.isQualified ? 'is-qualified' : 'is-not-qualified'}" data-student-id="${escapeHTML(student.id)}">
            <div class="student-card-top">
              <div class="student-identity">
                <div class="student-avatar" aria-hidden="true">${escapeHTML(getInitials(student.name))}</div>
                <div>
                  <h3 class="student-name-heading">${escapeHTML(student.name)}</h3>
                  <p class="student-default-hint">
                    ${formatStampNumber(threshold)} %-Ziel: mind. <strong>${markerMeta.neededLabel}</strong> von ${formatStampNumber(evalResult.max)} Stempeln
                  </p>
                </div>
              </div>
              ${statusChipHTML}
            </div>

            <div class="stamp-progress-container" title="Fortschritt: ${formatPercent(evalResult.percent)} (Zielmarke: ${markerMeta.neededLabel} Stempel / ${formatStampNumber(threshold)} %)">
              <span class="threshold-marker-label" data-role="threshold-label" style="left: ${threshold}%; transform: translateX(${markerMeta.labelTranslateX})">${markerMeta.neededLabel}</span>
              <div class="m3-progress-track">
                <div class="m3-progress-fill" data-role="progress-fill" style="width: ${Math.min(100, Math.max(0, evalResult.percent))}%"></div>
                <div class="threshold-marker-80" style="left: ${threshold}%; transform: translateX(${markerMeta.lineTranslateX})" title="Zielmarke: mind. ${markerMeta.neededLabel} Stempel (${formatStampNumber(threshold)} %)"></div>
              </div>
            </div>

            <div class="stamp-inputs-grid">
              <div class="stamp-control-box">
                <div class="stamp-control-header">
                  <label class="stamp-control-label" for="max-input-${escapeHTML(student.id)}">
                    1. Erreichbare Stempel
                  </label>
                  <button
                    type="button"
                    class="stamp-reset-link"
                    data-action="reset-default-max"
                    title="Auf Standardwert (${formatStampNumber(student.defaultMaxStamps)}) zurücksetzen"
                    ${isModifiedMax ? '' : 'hidden'}
                    ${isWriteLocked ? 'disabled' : ''}
                  >
                    Standard (${formatStampNumber(student.defaultMaxStamps)})
                  </button>
                </div>
                <div class="stepper-input-row">
                  <button
                    type="button"
                    class="m3-stepper-btn"
                    data-action="max-minus"
                    aria-label="Erreichbare Stempel um 0,5 verringern"
                    ${isWriteLocked || evalResult.max <= 0.5 ? 'disabled' : ''}
                  >−0,5</button>
                  <input
                    type="number"
                    id="max-input-${escapeHTML(student.id)}"
                    class="m3-number-input"
                    data-role="input-max"
                    value="${evalResult.max}"
                    min="0.5"
                    max="200"
                    step="0.5"
                    inputmode="decimal"
                    ${isWriteLocked ? 'disabled' : ''}
                  >
                  <button
                    type="button"
                    class="m3-stepper-btn"
                    data-action="max-plus"
                    aria-label="Erreichbare Stempel um 0,5 erhöhen"
                    ${isWriteLocked ? 'disabled' : ''}
                  >+0,5</button>
                </div>
              </div>

              <div class="stamp-control-box">
                <div class="stamp-control-header">
                  <label class="stamp-control-label" for="earned-input-${escapeHTML(student.id)}">
                    2. Erreichte Stempel
                  </label>
                  <button
                    type="button"
                    class="stamp-reset-link"
                    data-action="set-earned-max"
                    title="Volle Stempelzahl (${formatStampNumber(evalResult.max)}) setzen"
                    ${isWriteLocked ? 'disabled' : ''}
                  >
                    100 % (${formatStampNumber(evalResult.max)})
                  </button>
                </div>
                <div class="stepper-input-row">
                  <button
                    type="button"
                    class="m3-stepper-btn"
                    data-action="earned-minus"
                    aria-label="Erreichte Stempel um 0,5 verringern"
                    ${isWriteLocked || evalResult.earned <= 0 ? 'disabled' : ''}
                  >−0,5</button>
                  <input
                    type="number"
                    id="earned-input-${escapeHTML(student.id)}"
                    class="m3-number-input"
                    data-role="input-earned"
                    value="${evalResult.earned}"
                    min="0"
                    max="${evalResult.max}"
                    step="0.5"
                    inputmode="decimal"
                    ${isWriteLocked ? 'disabled' : ''}
                  >
                  <button
                    type="button"
                    class="m3-stepper-btn"
                    data-action="earned-plus"
                    aria-label="Erreichte Stempel um 0,5 erhöhen"
                    ${isWriteLocked || evalResult.earned >= evalResult.max ? 'disabled' : ''}
                  >+0,5</button>
                </div>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    renderDeletedStudentsInWeek();
  }

  function renderDeletedStudentsInWeek() {
    const boxEl = document.getElementById('deleted-students-history-box');
    const listEl = document.getElementById('deleted-students-history-list');
    if (!boxEl || !listEl) return;

    const weekRecord = appData.records[currentWeekKey];
    if (!weekRecord || !weekRecord.entries) {
      boxEl.hidden = true;
      return;
    }

    const activeIds = new Set(appData.students.map((s) => s.id));
    const orphanedEntries = Object.entries(weekRecord.entries).filter(([id]) => !activeIds.has(id));

    if (orphanedEntries.length === 0) {
      boxEl.hidden = true;
      return;
    }

    boxEl.hidden = false;
    listEl.innerHTML = orphanedEntries
      .map(([studentId, entry]) => {
        const evalResult = evaluateStamps(entry.earnedStamps, entry.maxStamps);
        const displayName = entry.deletedStudentName
          ? `${escapeHTML(entry.deletedStudentName)}`
          : `Ehem. ID ${escapeHTML(studentId.slice(0, 6))}`;

        return `
          <div class="deleted-student-row">
            <div>
              <strong>${displayName}</strong>
              <span class="deleted-tag">Gelöschter Schüler</span>
            </div>
            <div>
              <span>${formatStampNumber(evalResult.earned)} / ${formatStampNumber(evalResult.max)} Stempel</span>
              ·
              <strong>${evalResult.isQualified ? `Dabei (${formatPercent(evalResult.percent)})` : `Nicht dabei (${formatPercent(evalResult.percent)})`}</strong>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // -----------------------------------------------------------------------
  // UI-RENDERING: SCHÜLERVERWALTUNG
  // -----------------------------------------------------------------------

  function renderStudentsManagementView() {
    const listEl = document.getElementById('students-management-list');
    const totalLabel = document.getElementById('students-total-label');
    const navBadgeEl = document.getElementById('nav-student-count');
    const threshold = getQualificationThreshold();

    if (totalLabel) totalLabel.textContent = String(appData.students.length);
    if (navBadgeEl) navBadgeEl.textContent = String(appData.students.length);
    if (!listEl) return;

    if (appData.students.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state-box">
          <h3 class="empty-state-title">Die Klassenliste ist noch leer</h3>
          <p class="empty-state-text">
            Füge oben über das Formular neue Schülerinnen und Schüler mit ihrem Vornamen oder Kürzel hinzu.
          </p>
        </div>
      `;
      return;
    }

    const allWeeks = Object.values(appData.records || {});

    listEl.innerHTML = appData.students
      .map((student) => {
        let recordedWeeks = 0;
        let qualifiedWeeks = 0;

        allWeeks.forEach((weekRec) => {
          if (weekRec && weekRec.entries && weekRec.entries[student.id]) {
            recordedWeeks++;
            const e = weekRec.entries[student.id];
            if (evaluateStamps(e.earnedStamps, e.maxStamps).isQualified) {
              qualifiedWeeks++;
            }
          }
        });

        const statsText = recordedWeeks > 0
          ? `In ${qualifiedWeeks} von ${recordedWeeks} erfassten Woche${recordedWeeks === 1 ? '' : 'n'} dabei (≥ ${formatStampNumber(threshold)} %)`
          : 'Noch keine Wochenergebnisse gespeichert';

        return `
          <div class="manage-student-item" data-student-id="${escapeHTML(student.id)}">
            <div class="manage-item-info">
              <div class="student-avatar" aria-hidden="true">${escapeHTML(getInitials(student.name))}</div>
              <div>
                <h3 class="manage-item-title">${escapeHTML(student.name)}</h3>
                <p class="manage-item-meta">
                  Standard: <strong>${formatStampNumber(student.defaultMaxStamps)} Stempel / Woche</strong> · ${statsText}
                </p>
              </div>
            </div>
            <div class="manage-item-actions">
              <button
                type="button"
                class="m3-btn m3-btn-tonal m3-btn-sm"
                data-action="edit-student"
                data-student-id="${escapeHTML(student.id)}"
                ${isWriteLocked ? 'disabled' : ''}
              >
                Bearbeiten
              </button>
              <button
                type="button"
                class="m3-btn m3-btn-outlined-danger m3-btn-sm"
                data-action="delete-student"
                data-student-id="${escapeHTML(student.id)}"
              >
                Löschen
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // -----------------------------------------------------------------------
  // UI-RENDERING: TEILEN (LOKALER QR-CODE ZUR LAUFZEIT)
  // -----------------------------------------------------------------------

  function getDetectedHttpShareUrl() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return `${location.origin}${location.pathname}`;
    }
    return '';
  }

  function renderQRCodeForUrl(url) {
    const qrContainer = document.getElementById('share-qr-container');
    const qrStage = document.getElementById('share-qr-stage');
    const urlDisplay = document.getElementById('share-url-display');
    const nativeShareBtn = document.getElementById('btn-native-share');

    currentShareUrl = url;

    if (!url) {
      if (qrStage) qrStage.hidden = true;
      return;
    }

    if (qrStage) qrStage.hidden = false;
    if (urlDisplay) urlDisplay.textContent = url;
    if (nativeShareBtn) {
      nativeShareBtn.hidden = typeof navigator === 'undefined' || typeof navigator.share !== 'function';
    }

    if (!qrContainer) return;

    if (typeof window.LocalQRCode !== 'undefined' && typeof window.LocalQRCode.generateSVG === 'function') {
      try {
        qrContainer.innerHTML = window.LocalQRCode.generateSVG(url, {
          quietZone: 4,
          darkColor: '#0f2b23',
          lightColor: '#ffffff',
          ariaLabel: `QR-Code für ${url}`
        });
      } catch (err) {
        qrContainer.innerHTML = `<p class="participant-empty-hint">${escapeHTML(err.message || 'QR-Code konnte nicht erzeugt werden.')}</p>`;
      }
    } else {
      qrContainer.innerHTML = `<p class="participant-empty-hint">Lokaler QR-Generator nicht geladen.</p>`;
    }
  }

  function renderShareView() {
    const nonHttpNotice = document.getElementById('share-non-http-notice');
    const detectedUrl = getDetectedHttpShareUrl();

    if (detectedUrl) {
      if (nonHttpNotice) nonHttpNotice.hidden = true;
      renderQRCodeForUrl(detectedUrl);
    } else {
      if (nonHttpNotice) nonHttpNotice.hidden = false;
      renderQRCodeForUrl(currentShareUrl || '');
    }
  }

  async function copyTextToClipboard(text, successMsg = 'App-Adresse in die Zwischenablage kopiert.') {
    if (!text) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        showSnackbar(successMsg);
        return;
      }
    } catch (_) {}

    // Fallback über temporäres Textarea
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      isInternalClipboardCopy = true;
      document.execCommand('copy');
      isInternalClipboardCopy = false;
      document.body.removeChild(ta);
      showSnackbar(successMsg);
    } catch (_) {
      isInternalClipboardCopy = false;
      showSnackbar('Kopieren in die Zwischenablage nicht möglich.');
    }
  }

  async function copyShareUrl() {
    await copyTextToClipboard(currentShareUrl);
  }

  async function triggerNativeShare() {
    if (!currentShareUrl || !navigator.share) return;
    try {
      await navigator.share({
        title: 'Stempel-Tracker (Belohnungsstunde)',
        text: 'Installiere den offline-fähigen Stempel-Tracker direkt auf deinem Gerät:',
        url: currentShareUrl
      });
    } catch (_) {
      // Abbruch durch Benutzer ignorieren
    }
  }

  // -----------------------------------------------------------------------
  // UI-RENDERING: EINSTELLUNGEN
  // -----------------------------------------------------------------------

  function renderSettingsView() {
    updateThresholdLabelsUI();
    updateThemeSegmentedUI();
    updateStorageMonitorUI();

    const delRecordsBtn = document.getElementById('btn-delete-all-records');
    const delStudentsBtn = document.getElementById('btn-delete-all-students');
    const weekKeys = Object.keys(appData.records || {}).sort().reverse();
    const threshold = getQualificationThreshold();

    if (delRecordsBtn) delRecordsBtn.disabled = weekKeys.length === 0;
    if (delStudentsBtn) delStudentsBtn.disabled = appData.students.length === 0;

    const listEl = document.getElementById('saved-weeks-list');
    if (!listEl) return;

    if (weekKeys.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state-box">
          <h3 class="empty-state-title">Noch keine Wochenergebnisse gespeichert</h3>
          <p class="empty-state-text">
            Sobald du Stempel in der Hauptansicht vergibst oder speicherst, erscheinen die Kalenderwochen hier im Archiv.
          </p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = weekKeys
      .map((weekKey) => {
        const rec = appData.records[weekKey] || {};
        const entries = rec.entries || {};
        const entryList = Object.values(entries);
        const totalEntries = entryList.length;
        const qualifiedCount = entryList.filter((e) => evaluateStamps(e.earnedStamps, e.maxStamps).isQualified).length;
        const label = rec.weekLabel || getWeekMeta(weekKey).weekLabel;
        const isSelected = weekKey === currentWeekKey;

        return `
          <div class="saved-week-item">
            <div>
              <h3 class="manage-item-title">
                ${escapeHTML(label)}
                ${isSelected ? '<span class="week-state-chip" style="margin-left:6px;">Aktiv gewählt</span>' : ''}
              </h3>
              <p class="manage-item-meta">
                Key: <code>${escapeHTML(weekKey)}</code> ·
                <strong>${qualifiedCount} von ${totalEntries}</strong> erfassten SuS in der Belohnungsstunde (≥ ${formatStampNumber(threshold)} %)
              </p>
            </div>
            <div class="manage-item-actions">
              <button
                type="button"
                class="m3-btn m3-btn-tonal m3-btn-sm"
                data-action="open-saved-week"
                data-week-key="${escapeHTML(weekKey)}"
              >
                Öffnen &amp; Bearbeiten
              </button>
              <button
                type="button"
                class="m3-btn m3-btn-outlined-danger m3-btn-sm"
                data-action="delete-saved-week"
                data-week-key="${escapeHTML(weekKey)}"
              >
                Woche löschen
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function updateThresholdSetting(newValue, announce = false) {
    if (isWriteLocked) {
      showSnackbar('Änderung gesperrt: Lokaler Speicher ist voll!');
      updateThresholdLabelsUI();
      return;
    }
    const parsed = roundToHalf(newValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(100, Math.max(1, parsed));

    if (!appData.settings) {
      appData.settings = { thresholdPercent: DEFAULT_THRESHOLD_PERCENT };
    }
    appData.settings.thresholdPercent = clamped;

    if (saveDataToStorage()) {
      updateThresholdLabelsUI();
      renderTrackerView();
      renderStudentsManagementView();
      renderSettingsView();
      if (announce) {
        showSnackbar(`Belohnungs-Schwelle auf ≥ ${formatPercent(clamped)} gesetzt.`);
      }
    }
  }

  // -----------------------------------------------------------------------
  // NAVIGATION & TAB-WECHSEL
  // -----------------------------------------------------------------------

  function switchTab(tabName) {
    activeTab = tabName;
    const tabButtons = document.querySelectorAll('.nav-tab-btn');
    tabButtons.forEach((btn) => {
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });

    const views = {
      tracker: document.getElementById('view-tracker'),
      students: document.getElementById('view-students'),
      share: document.getElementById('view-share'),
      settings: document.getElementById('view-settings')
    };

    Object.entries(views).forEach(([key, section]) => {
      if (!section) return;
      const isMatch = key === tabName;
      section.hidden = !isMatch;
      section.classList.toggle('active', isMatch);
    });

    if (tabName === 'tracker') {
      renderTrackerView();
    } else if (tabName === 'students') {
      renderStudentsManagementView();
    } else if (tabName === 'share') {
      renderShareView();
    } else if (tabName === 'settings') {
      renderSettingsView();
    }
  }

  function selectWeek(newWeekKey) {
    if (!/^\d{4}-W\d{2}$/.test(String(newWeekKey))) return;
    currentWeekKey = newWeekKey;
    renderTrackerView();
    if (activeTab === 'settings') {
      renderSettingsView();
    }
  }

  // -----------------------------------------------------------------------
  // SNACKBAR & DIALOG-STEUERUNG
  // -----------------------------------------------------------------------

  function showSnackbar(message) {
    const snackbar = document.getElementById('m3-snackbar');
    const textEl = document.getElementById('m3-snackbar-text');
    if (!snackbar || !textEl) return;

    textEl.textContent = message;
    snackbar.hidden = false;

    if (snackbarTimeout) {
      clearTimeout(snackbarTimeout);
    }
    snackbarTimeout = setTimeout(() => {
      snackbar.hidden = true;
    }, 3400);
  }

  function openModal(dialogId) {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return;
    try {
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
        return;
      }
    } catch (_) {}
    dialog.setAttribute('open', 'open');
  }

  function closeModal(dialogId) {
    const dialog = document.getElementById(dialogId);
    if (!dialog) return;
    try {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
        return;
      }
    } catch (_) {}
    dialog.removeAttribute('open');
  }

  // -----------------------------------------------------------------------
  // AKTIONEN: SCHÜLER ANLEGEN, BEARBEITEN, LÖSCHEN
  // -----------------------------------------------------------------------

  function createStudentFromInputs(nameInput, maxInput) {
    if (isWriteLocked) {
      showSnackbar('Anlegen gesperrt: Lokaler Speicher ist voll!');
      return false;
    }
    if (!nameInput) return false;

    const name = String(nameInput.value || '').trim();
    if (!name) {
      nameInput.focus();
      showSnackbar('Bitte gib einen Vornamen oder ein Kürzel ein.');
      return false;
    }

    const parsedMax = roundToHalf(maxInput ? maxInput.value : 25);
    const defaultMax = Math.max(0.5, Math.min(200, parsedMax > 0 ? parsedMax : 25));

    const newStudent = {
      id: generateUUID(),
      name,
      defaultMaxStamps: defaultMax
    };

    appData.students.push(newStudent);

    if (appData.records[currentWeekKey] && appData.records[currentWeekKey].entries) {
      appData.records[currentWeekKey].entries[newStudent.id] = {
        maxStamps: defaultMax,
        earnedStamps: 0
      };
    }

    if (saveDataToStorage()) {
      nameInput.value = '';
      nameInput.focus();
      renderStudentsManagementView();
      renderTrackerView();
      renderSettingsView();
      showSnackbar(`„${newStudent.name}“ (${formatStampNumber(defaultMax)} Stempel) wurde angelegt.`);
      return true;
    } else {
      appData.students.pop();
      return false;
    }
  }

  function handleAddStudent(event) {
    if (event) event.preventDefault();
    createStudentFromInputs(
      document.getElementById('input-student-name'),
      document.getElementById('input-student-default-max')
    );
  }

  function promptDeleteStudent(studentId) {
    const student = appData.students.find((s) => s.id === studentId);
    if (!student) return;

    pendingDeleteStudentId = studentId;
    const textEl = document.getElementById('dialog-del-student-text');
    if (textEl) {
      textEl.textContent = `Möchtest du „${student.name}“ wirklich aus der aktiven Klassenliste löschen?`;
    }
    openModal('dialog-delete-student');
  }

  function confirmDeleteStudent() {
    if (!pendingDeleteStudentId) return;
    const studentIndex = appData.students.findIndex((s) => s.id === pendingDeleteStudentId);
    if (studentIndex === -1) {
      closeModal('dialog-delete-student');
      return;
    }

    const student = appData.students[studentIndex];
    const modeRadio = document.querySelector('input[name="delete-student-mode"]:checked');
    const mode = modeRadio ? modeRadio.value : 'keep-history';

    appData.students.splice(studentIndex, 1);

    Object.keys(appData.records || {}).forEach((weekKey) => {
      const rec = appData.records[weekKey];
      if (!rec || !rec.entries || !rec.entries[student.id]) return;

      if (mode === 'purge-all') {
        delete rec.entries[student.id];
        if (Object.keys(rec.entries).length === 0) {
          delete appData.records[weekKey];
        }
      } else {
        rec.entries[student.id].deletedStudentName = student.name;
      }
    });

    saveDataToStorage({ allowWhenLocked: true });
    pendingDeleteStudentId = null;
    closeModal('dialog-delete-student');
    renderStudentsManagementView();
    renderTrackerView();
    renderSettingsView();
    showSnackbar(`„${student.name}“ wurde gelöscht.`);
  }

  function promptEditStudent(studentId) {
    if (isWriteLocked) {
      showSnackbar('Bearbeiten gesperrt: Lokaler Speicher ist voll!');
      return;
    }
    const student = appData.students.find((s) => s.id === studentId);
    if (!student) return;

    pendingEditStudentId = studentId;
    const nameInput = document.getElementById('edit-student-name');
    const maxInput = document.getElementById('edit-student-max');
    if (nameInput) nameInput.value = student.name;
    if (maxInput) maxInput.value = student.defaultMaxStamps;
    openModal('dialog-edit-student');
  }

  function handleSaveEditStudent(event) {
    if (event) event.preventDefault();
    if (!pendingEditStudentId || isWriteLocked) return;

    const student = appData.students.find((s) => s.id === pendingEditStudentId);
    if (!student) return;

    const nameInput = document.getElementById('edit-student-name');
    const maxInput = document.getElementById('edit-student-max');
    const newName = nameInput ? nameInput.value.trim() : '';
    if (!newName) {
      showSnackbar('Name darf nicht leer sein.');
      return;
    }

    const oldMax = student.defaultMaxStamps;
    const parsedMax = roundToHalf(maxInput ? maxInput.value : oldMax);
    const newMax = Math.max(0.5, Math.min(200, parsedMax > 0 ? parsedMax : oldMax));

    student.name = newName;
    student.defaultMaxStamps = newMax;

    if (saveDataToStorage()) {
      closeModal('dialog-edit-student');
      pendingEditStudentId = null;
      renderStudentsManagementView();
      renderTrackerView();
      showSnackbar(`Änderungen für „${student.name}“ gespeichert.`);
    }
  }

  // -----------------------------------------------------------------------
  // AKTIONEN: WOCHE LÖSCHEN, STEMPEL-DATEN LÖSCHEN, SCHÜLER KOMPLETT, RESET
  // -----------------------------------------------------------------------

  function promptDeleteWeek(weekKey) {
    if (!appData.records[weekKey]) {
      showSnackbar('Für diese Kalenderwoche sind keine gespeicherten Ergebnisse vorhanden.');
      return;
    }
    pendingDeleteWeekKey = weekKey;
    const label = appData.records[weekKey].weekLabel || getWeekMeta(weekKey).weekLabel;
    const textEl = document.getElementById('dialog-del-week-text');
    if (textEl) {
      textEl.textContent = `Möchtest du alle gespeicherten Stempel-Ergebnisse für „${label}“ unwiderruflich löschen?`;
    }
    openModal('dialog-delete-week');
  }

  function confirmDeleteWeek() {
    if (!pendingDeleteWeekKey) return;
    const label = appData.records[pendingDeleteWeekKey]?.weekLabel || pendingDeleteWeekKey;
    delete appData.records[pendingDeleteWeekKey];

    saveDataToStorage({ allowWhenLocked: true });
    pendingDeleteWeekKey = null;
    closeModal('dialog-delete-week');
    renderTrackerView();
    renderSettingsView();
    renderStudentsManagementView();
    showSnackbar(`Ergebnisse für ${label} wurden gelöscht.`);
  }

  function promptDeleteAllRecords() {
    const count = Object.keys(appData.records || {}).length;
    if (count === 0) {
      showSnackbar('Es sind aktuell keine Stempel-Daten gespeichert.');
      return;
    }
    const textEl = document.getElementById('dialog-del-records-text');
    if (textEl) {
      textEl.textContent = `Es werden alle ${count} gespeicherten Wochenergebnisse unwiderruflich gelöscht. Deine ${appData.students.length} angelegten SuS sowie die Einstellungen bleiben erhalten.`;
    }
    openModal('dialog-delete-all-records');
  }

  function confirmDeleteAllRecords() {
    appData.records = {};
    saveDataToStorage({ allowWhenLocked: true });
    closeModal('dialog-delete-all-records');
    renderTrackerView();
    renderStudentsManagementView();
    renderSettingsView();
    showSnackbar('Alle Stempel-Daten wurden gelöscht. Die Klassenliste blieb erhalten.');
  }

  function promptDeleteAllStudents() {
    const count = appData.students.length;
    if (count === 0) {
      showSnackbar('Es sind aktuell keine Schülerinnen oder Schüler angelegt.');
      return;
    }
    const textEl = document.getElementById('dialog-del-all-students-text');
    if (textEl) {
      textEl.textContent = `Möchtest du wirklich alle ${count} Schülerinnen und Schüler aus der Klassenliste löschen?`;
    }
    openModal('dialog-delete-all-students');
  }

  function confirmDeleteAllStudents() {
    const modeRadio = document.querySelector('input[name="delete-all-students-mode"]:checked');
    const mode = modeRadio ? modeRadio.value : 'purge-all';

    if (mode === 'purge-all') {
      appData.students = [];
      appData.records = {};
    } else {
      const nameById = new Map(appData.students.map((s) => [s.id, s.name]));
      Object.values(appData.records || {}).forEach((rec) => {
        if (!rec || !rec.entries) return;
        Object.entries(rec.entries).forEach(([id, entry]) => {
          if (nameById.has(id) && entry && !entry.deletedStudentName) {
            entry.deletedStudentName = nameById.get(id);
          }
        });
      });
      appData.students = [];
    }

    saveDataToStorage({ allowWhenLocked: true });
    closeModal('dialog-delete-all-students');
    renderTrackerView();
    renderStudentsManagementView();
    renderSettingsView();
    showSnackbar(
      mode === 'purge-all'
        ? 'Alle Schülerinnen, Schüler und Stempel-Daten wurden gelöscht.'
        : 'Alle Schülerinnen und Schüler wurden gelöscht (Wochenhistorie archiviert).'
    );
  }

  function promptResetAllData() {
    const stage1 = document.getElementById('reset-stage-1');
    const stage2 = document.getElementById('reset-stage-2');
    const checkbox = document.getElementById('checkbox-confirm-final-reset');
    const finalBtn = document.getElementById('btn-confirm-final-reset');
    const countsSpan = document.getElementById('reset-summary-counts');

    if (stage1) stage1.hidden = false;
    if (stage2) stage2.hidden = true;
    if (checkbox) checkbox.checked = false;
    if (finalBtn) finalBtn.disabled = true;

    const studentCount = appData.students.length;
    const weekCount = Object.keys(appData.records || {}).length;
    if (countsSpan) {
      countsSpan.textContent = `${studentCount} SuS und ${weekCount} gespeicherte Woche${weekCount === 1 ? '' : 'n'}`;
    }

    openModal('dialog-reset-all');
  }

  function confirmFinalResetAllData() {
    appData = {
      settings: { thresholdPercent: DEFAULT_THRESHOLD_PERCENT },
      students: [],
      records: {}
    };
    quotaExceededErrorTriggered = false;
    simulateFullStorage = false;
    const simToggle = document.getElementById('toggle-simulate-full-storage');
    if (simToggle) simToggle.checked = false;

    try {
      safeStorage.removeItem(STORAGE_KEY);
      safeStorage.setItem(STORAGE_KEY, JSON.stringify(appData));
    } catch (_) {}

    closeModal('dialog-reset-all');
    updateStorageMonitorUI();
    renderTrackerView();
    renderStudentsManagementView();
    renderSettingsView();
    showSnackbar('Alle App-Daten wurden vollständig zurückgesetzt.');
  }

  // -----------------------------------------------------------------------
  // BEISPIELKLASSE & LOKALES JSON-BACKUP (EXPORT / IMPORT)
  // -----------------------------------------------------------------------

  function loadDemoClass() {
    if (isWriteLocked) {
      showSnackbar('Schreibschutz aktiv: Lokaler Speicher ist voll!');
      return;
    }

    const demoStudents = [
      { id: generateUUID(), name: 'Mia K.', defaultMaxStamps: 25, sampleEarned: 22.5 },
      { id: generateUUID(), name: 'Leon S.', defaultMaxStamps: 25, sampleEarned: 20.0 },
      { id: generateUUID(), name: 'Noah B.', defaultMaxStamps: 25, sampleEarned: 18.5 },
      { id: generateUUID(), name: 'Hannah M.', defaultMaxStamps: 20, sampleEarned: 17.5 },
      { id: generateUUID(), name: 'Finn T.', defaultMaxStamps: 25, sampleEarned: 19.5 }
    ];

    const meta = getWeekMeta(currentWeekKey);
    if (!appData.records[currentWeekKey]) {
      appData.records[currentWeekKey] = {
        weekLabel: meta.weekLabel,
        entries: {}
      };
    }
    if (!appData.records[currentWeekKey].entries) {
      appData.records[currentWeekKey].entries = {};
    }

    demoStudents.forEach((d) => {
      appData.students.push({
        id: d.id,
        name: d.name,
        defaultMaxStamps: d.defaultMaxStamps
      });
      appData.records[currentWeekKey].entries[d.id] = {
        maxStamps: d.defaultMaxStamps,
        earnedStamps: d.sampleEarned
      };
    });

    if (saveDataToStorage()) {
      renderTrackerView();
      renderStudentsManagementView();
      renderSettingsView();
      showSnackbar('Beispielklasse mit 5 SuS für diese Woche geladen.');
    }
  }

  function exportDataAsJSON() {
    const serialized = JSON.stringify(appData, null, 2);
    const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = formatDateISO(new Date());
    a.href = url;
    a.download = `stempel-tracker-backup-${dateStamp}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showSnackbar('JSON-Backup wurde heruntergeladen.');
  }

  function handleImportJSON(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    if (isWriteLocked) {
      showSnackbar('Import gesperrt: Lokaler Speicher ist voll!');
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(String(e.target.result));
        if (!parsed || !Array.isArray(parsed.students) || typeof parsed.records !== 'object') {
          showSnackbar('Ungültiges Format: Datei enthält kein Stempel-Tracker-Datenmodell.');
          return;
        }
        const previousBackup = JSON.parse(JSON.stringify(appData));
        const parsedThreshold = roundToHalf(parsed?.settings?.thresholdPercent ?? getQualificationThreshold());
        const validThreshold =
          Number.isFinite(parsedThreshold) && parsedThreshold >= 1 && parsedThreshold <= 100
            ? parsedThreshold
            : DEFAULT_THRESHOLD_PERCENT;

        appData = {
          settings: { thresholdPercent: validThreshold },
          students: parsed.students.map((s) => ({
            id: String(s.id || generateUUID()),
            name: String(s.name || 'Unbekannt').slice(0, 40),
            defaultMaxStamps: Math.max(0.5, Math.min(200, roundToHalf(s.defaultMaxStamps ?? 25)))
          })),
          records: parsed.records || {}
        };

        if (saveDataToStorage()) {
          renderTrackerView();
          renderStudentsManagementView();
          renderSettingsView();
          showSnackbar(`Backup importiert (${appData.students.length} SuS, ${Object.keys(appData.records).length} Wochen).`);
        } else {
          appData = previousBackup;
        }
      } catch (_) {
        showSnackbar('Fehler beim Lesen der JSON-Datei.');
      } finally {
        event.target.value = '';
      }
    };
    reader.readAsText(file);
  }

  // -----------------------------------------------------------------------
  // THEME-VERWALTUNG (LIGHT / DARK / SYSTEM MATERIAL 3)
  // -----------------------------------------------------------------------

  function resolveEffectiveTheme(preference) {
    if (preference === 'light' || preference === 'dark') {
      return preference;
    }
    const prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
  }

  function updateThemeSegmentedUI() {
    document.querySelectorAll('[data-theme-option]').forEach((btn) => {
      const isSelected = btn.dataset.themeOption === currentThemePreference;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });
  }

  function applyThemePreference(preference, persist = false) {
    const validPref = ['light', 'dark', 'system'].includes(preference) ? preference : 'system';
    currentThemePreference = validPref;
    const effective = resolveEffectiveTheme(validPref);

    document.documentElement.setAttribute('data-theme', effective);
    const darkIcon = document.getElementById('icon-theme-dark');
    const lightIcon = document.getElementById('icon-theme-light');
    if (darkIcon && lightIcon) {
      darkIcon.hidden = effective === 'dark';
      lightIcon.hidden = effective !== 'dark';
    }

    updateThemeSegmentedUI();

    if (persist) {
      try {
        safeStorage.setItem(THEME_STORAGE_KEY, validPref);
      } catch (_) {}
    }
  }

  function initTheme() {
    try {
      const saved = safeStorage.getItem(THEME_STORAGE_KEY);
      applyThemePreference(saved || 'system', false);

      if (typeof window.matchMedia === 'function') {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onSystemChange = () => {
          if (currentThemePreference === 'system') {
            applyThemePreference('system', false);
          }
        };
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', onSystemChange);
        } else if (typeof mq.addListener === 'function') {
          mq.addListener(onSystemChange);
        }
      }
    } catch (_) {
      applyThemePreference('light', false);
    }
  }

  function toggleThemeQuick() {
    const currentEffective = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = currentEffective === 'dark' ? 'light' : 'dark';
    applyThemePreference(next, true);
  }

  // -----------------------------------------------------------------------
  // VOLLBILD-STEUERUNG (FULLSCREEN API ERGÄNZUNG)
  // -----------------------------------------------------------------------

  function updateFullscreenToggleUI() {
    const btn = document.getElementById('btn-fullscreen-toggle');
    const enterIcon = document.getElementById('icon-fs-enter');
    const exitIcon = document.getElementById('icon-fs-exit');
    if (!btn) return;

    const isNativePWAFullscreen =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: fullscreen)').matches;

    const canUseApi = Boolean(
      document.fullscreenEnabled &&
      typeof document.documentElement?.requestFullscreen === 'function'
    );

    // Button nur zeigen, wenn Fullscreen API unterstützt wird und App nicht bereits nativ im PWA-Vollbild läuft
    btn.hidden = !canUseApi || isNativePWAFullscreen;

    const isActive = Boolean(document.fullscreenElement);
    if (enterIcon) enterIcon.hidden = isActive;
    if (exitIcon) exitIcon.hidden = !isActive;
  }

  async function toggleFullscreenMode() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } else {
        await document.exitFullscreen();
      }
    } catch (_) {
      showSnackbar('Vollbildmodus wird von diesem Gerät automatisch über die PWA gesteuert.');
    } finally {
      updateFullscreenToggleUI();
    }
  }

  // -----------------------------------------------------------------------
  // EVENT-LISTENER REGISTRIEREN
  // -----------------------------------------------------------------------

  function attachGateListeners() {
    document.getElementById('btn-pwa-install')?.addEventListener('click', handlePWAInstallClick);
    document.getElementById('btn-gate-share')?.addEventListener('click', handleInstallGateShareClick);

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      showSnackbar('Stempel-Tracker wurde erfolgreich installiert!');
      updateInstallGateUI();
    });

    try {
      if (typeof window.matchMedia === 'function') {
        ['(display-mode: fullscreen)', '(display-mode: standalone)'].forEach((query) => {
          const mq = window.matchMedia(query);
          if (typeof mq.addEventListener === 'function') {
            mq.addEventListener('change', () => {
              updateInstallGateUI();
              updateFullscreenToggleUI();
            });
          }
        });
      }
    } catch (_) {}
  }

  function attachAppEventListeners() {
    // Vollbild-Toggle & Theme-Toggle im Header
    document.getElementById('btn-fullscreen-toggle')?.addEventListener('click', toggleFullscreenMode);
    document.addEventListener('fullscreenchange', updateFullscreenToggleUI);
    updateFullscreenToggleUI();

    document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleThemeQuick);

    document.querySelectorAll('[data-theme-option]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const opt = btn.dataset.themeOption;
        if (opt) {
          applyThemePreference(opt, true);
          const labels = { light: 'Hell (Light-Mode)', dark: 'Dunkel (Dark-Mode)', system: 'System-Standard' };
          showSnackbar(`Darstellung: ${labels[opt] || opt}`);
        }
      });
    });

    // Navigation Tabs
    document.querySelectorAll('.nav-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.tab) switchTab(btn.dataset.tab);
      });
    });

    // Wochen-Navigation
    document.getElementById('btn-prev-week')?.addEventListener('click', () => {
      selectWeek(shiftWeekKey(currentWeekKey, -1));
    });

    document.getElementById('btn-next-week')?.addEventListener('click', () => {
      selectWeek(shiftWeekKey(currentWeekKey, 1));
    });

    document.getElementById('native-week-input')?.addEventListener('change', (e) => {
      if (e.target.value) selectWeek(e.target.value);
    });

    document.getElementById('native-date-input')?.addEventListener('change', (e) => {
      if (e.target.value) {
        const parts = e.target.value.split('-').map(Number);
        if (parts.length === 3) {
          const pickedDate = new Date(parts[0], parts[1] - 1, parts[2]);
          selectWeek(getISOWeekKeyFromDate(pickedDate));
        }
      }
    });

    document.getElementById('btn-jump-current-week')?.addEventListener('click', () => {
      selectWeek(getISOWeekKeyFromDate(new Date()));
    });

    // Filter-Toggle & Suche
    document.getElementById('filter-only-qualified')?.addEventListener('change', (e) => {
      filterOnlyQualified = Boolean(e.target.checked);
      renderTrackerView();
    });

    document.getElementById('student-search-input')?.addEventListener('input', (e) => {
      searchQuery = e.target.value || '';
      renderTrackerView();
    });

    // Wochen-Aktionsleiste
    document.getElementById('btn-save-week')?.addEventListener('click', saveCurrentWeekExplicitly);
    document.getElementById('btn-delete-current-week')?.addEventListener('click', () => {
      promptDeleteWeek(currentWeekKey);
    });

    // Verwaiste Einträge gelöschter SuS bereinigen
    document.getElementById('btn-clean-orphaned-week')?.addEventListener('click', () => {
      const weekRec = appData.records[currentWeekKey];
      if (!weekRec || !weekRec.entries) return;
      const activeIds = new Set(appData.students.map((s) => s.id));
      Object.keys(weekRec.entries).forEach((id) => {
        if (!activeIds.has(id)) delete weekRec.entries[id];
      });
      if (Object.keys(weekRec.entries).length === 0) {
        delete appData.records[currentWeekKey];
      }
      saveDataToStorage({ allowWhenLocked: true });
      renderTrackerView();
      renderSettingsView();
      showSnackbar('Historische Einträge gelöschter SuS in dieser Woche bereinigt.');
    });

    // Event-Delegation auf dem Schüler-Karten-Grid
    const trackerGrid = document.getElementById('tracker-students-grid');
    if (trackerGrid) {
      trackerGrid.addEventListener('click', (e) => {
        const actionBtn = e.target.closest('[data-action]');
        if (!actionBtn) return;

        const action = actionBtn.dataset.action;

        if (action === 'goto-students') {
          switchTab('students');
          document.getElementById('input-student-name')?.focus();
          return;
        }
        if (action === 'load-demo-students') {
          loadDemoClass();
          return;
        }
        if (action === 'reset-filters') {
          filterOnlyQualified = false;
          searchQuery = '';
          const filterToggle = document.getElementById('filter-only-qualified');
          const searchInput = document.getElementById('student-search-input');
          if (filterToggle) filterToggle.checked = false;
          if (searchInput) searchInput.value = '';
          renderTrackerView();
          return;
        }

        const card = actionBtn.closest('.student-stamp-card');
        if (!card) return;
        const studentId = card.dataset.studentId;
        const student = appData.students.find((s) => s.id === studentId);
        if (!student) return;

        const current = getStudentEntryForWeek(student, currentWeekKey);

        if (action === 'max-minus') {
          const nextMax = Math.max(0.5, roundToHalf(current.maxStamps - 0.5));
          const clampedEarned = Math.min(current.earnedStamps, nextMax);
          updateStudentWeekEntry(studentId, nextMax, clampedEarned);
        } else if (action === 'max-plus') {
          const nextMax = Math.min(200, roundToHalf(current.maxStamps + 0.5));
          updateStudentWeekEntry(studentId, nextMax, current.earnedStamps);
        } else if (action === 'earned-minus') {
          const nextEarned = Math.max(0, roundToHalf(current.earnedStamps - 0.5));
          updateStudentWeekEntry(studentId, current.maxStamps, nextEarned);
        } else if (action === 'earned-plus') {
          const nextEarned = Math.min(current.maxStamps, roundToHalf(current.earnedStamps + 0.5));
          updateStudentWeekEntry(studentId, current.maxStamps, nextEarned);
        } else if (action === 'reset-default-max') {
          const defMax = roundToHalf(student.defaultMaxStamps);
          const clampedEarned = Math.min(current.earnedStamps, defMax);
          updateStudentWeekEntry(studentId, defMax, clampedEarned);
        } else if (action === 'set-earned-max') {
          updateStudentWeekEntry(studentId, current.maxStamps, current.maxStamps);
        }
      });

      trackerGrid.addEventListener('input', (e) => {
        const inputEl = e.target;
        if (!(inputEl instanceof HTMLInputElement)) return;
        const card = inputEl.closest('.student-stamp-card');
        if (!card) return;
        const studentId = card.dataset.studentId;
        const student = appData.students.find((s) => s.id === studentId);
        if (!student || inputEl.value === '') return;

        const parsedVal = parseFloat(inputEl.value.replace(',', '.'));
        if (!Number.isFinite(parsedVal)) return;

        const current = getStudentEntryForWeek(student, currentWeekKey);

        if (inputEl.dataset.role === 'input-max') {
          const nextMax = Math.max(0.5, Math.min(200, roundToHalf(parsedVal)));
          const clampedEarned = Math.min(current.earnedStamps, nextMax);
          updateStudentWeekEntry(studentId, nextMax, clampedEarned);
        } else if (inputEl.dataset.role === 'input-earned') {
          const nextEarned = Math.max(0, Math.min(current.maxStamps, roundToHalf(parsedVal)));
          updateStudentWeekEntry(studentId, current.maxStamps, nextEarned);
        }
      });

      trackerGrid.addEventListener('change', (e) => {
        const inputEl = e.target;
        if (!(inputEl instanceof HTMLInputElement)) return;
        const card = inputEl.closest('.student-stamp-card');
        if (!card) return;
        const studentId = card.dataset.studentId;
        const student = appData.students.find((s) => s.id === studentId);
        if (!student) return;

        const current = getStudentEntryForWeek(student, currentWeekKey);
        const rawVal = parseFloat(inputEl.value.replace(',', '.'));

        if (inputEl.dataset.role === 'input-max') {
          const nextMax = Number.isFinite(rawVal)
            ? Math.max(0.5, Math.min(200, roundToHalf(rawVal)))
            : current.maxStamps;
          const clampedEarned = Math.min(current.earnedStamps, nextMax);
          inputEl.value = nextMax;
          updateStudentWeekEntry(studentId, nextMax, clampedEarned);
        } else if (inputEl.dataset.role === 'input-earned') {
          const nextEarned = Number.isFinite(rawVal)
            ? Math.max(0, Math.min(current.maxStamps, roundToHalf(rawVal)))
            : 0;
          inputEl.value = nextEarned;
          updateStudentWeekEntry(studentId, current.maxStamps, nextEarned);
        }
      });
    }

    // Schüler-Formular im Verwaltungs-Tab
    document.getElementById('form-add-student')?.addEventListener('submit', handleAddStudent);

    document.getElementById('btn-new-max-minus')?.addEventListener('click', () => {
      const input = document.getElementById('input-student-default-max');
      if (!input) return;
      input.value = Math.max(0.5, roundToHalf(roundToHalf(input.value || 25) - 0.5));
    });

    document.getElementById('btn-new-max-plus')?.addEventListener('click', () => {
      const input = document.getElementById('input-student-default-max');
      if (!input) return;
      input.value = Math.min(200, roundToHalf(roundToHalf(input.value || 25) + 0.5));
    });

    document.querySelectorAll('[data-preset-max]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const input = document.getElementById('input-student-default-max');
        if (input) input.value = chip.dataset.presetMax;
        document.querySelectorAll('[data-preset-max]').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
      });
    });

    // Klassenliste Aktionen
    document.getElementById('students-management-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const studentId = btn.dataset.studentId;
      if (btn.dataset.action === 'delete-student') {
        promptDeleteStudent(studentId);
      } else if (btn.dataset.action === 'edit-student') {
        promptEditStudent(studentId);
      }
    });

    // Teilen-Ansicht: Link kopieren, System teilen, benutzerdefinierte HTTP(S)-Adresse
    document.getElementById('btn-copy-share-url')?.addEventListener('click', copyShareUrl);
    document.getElementById('btn-native-share')?.addEventListener('click', triggerNativeShare);
    document.getElementById('btn-generate-custom-qr')?.addEventListener('click', () => {
      const input = document.getElementById('input-share-custom-url');
      const val = String(input?.value || '').trim();
      if (!/^https?:\/\/.+/i.test(val)) {
        showSnackbar('Bitte gib eine gültige http://- oder https://-Adresse ein.');
        input?.focus();
        return;
      }
      renderQRCodeForUrl(val);
      showSnackbar('QR-Code erzeugt.');
    });

    // Einstellungen: Prozent-Schwelle
    document.getElementById('range-setting-threshold')?.addEventListener('input', (e) => {
      updateThresholdSetting(e.target.value, false);
    });
    document.getElementById('input-setting-threshold')?.addEventListener('change', (e) => {
      updateThresholdSetting(e.target.value, true);
    });
    document.querySelectorAll('[data-preset-threshold]').forEach((chip) => {
      chip.addEventListener('click', () => {
        updateThresholdSetting(chip.dataset.presetThreshold, true);
      });
    });

    // Gespeicherte Wochen Liste
    document.getElementById('saved-weeks-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const weekKey = btn.dataset.weekKey;
      if (btn.dataset.action === 'open-saved-week') {
        selectWeek(weekKey);
        switchTab('tracker');
        showSnackbar(`${getWeekMeta(weekKey).kwTitle} zur Bearbeitung geladen.`);
      } else if (btn.dataset.action === 'delete-saved-week') {
        promptDeleteWeek(weekKey);
      }
    });

    // Speicher-Voll-Simulation
    document.getElementById('toggle-simulate-full-storage')?.addEventListener('change', (e) => {
      simulateFullStorage = Boolean(e.target.checked);
      updateStorageMonitorUI();
      renderTrackerView();
      renderStudentsManagementView();
      showSnackbar(
        simulateFullStorage
          ? 'Test-Modus: Voller Speicher (≥ 90 %) & Schreibschutz aktiviert.'
          : 'Test-Modus beendet: Schreibschutz aufgehoben.'
      );
    });

    // Warnbanner Schnellaktionen
    document.getElementById('btn-banner-export')?.addEventListener('click', exportDataAsJSON);
    document.getElementById('btn-banner-manage')?.addEventListener('click', () => {
      switchTab('settings');
    });

    // App-Aktualisierung (manuelle Prüfung in den Einstellungen)
    document.getElementById('btn-check-app-update')?.addEventListener('click', () => {
      checkForAppUpdates({ manual: true });
    });

    // Export / Import / Gezieltes Löschen / Voll-Reset
    document.getElementById('btn-export-data')?.addEventListener('click', exportDataAsJSON);
    document.getElementById('input-import-file')?.addEventListener('change', handleImportJSON);
    document.getElementById('btn-delete-all-records')?.addEventListener('click', promptDeleteAllRecords);
    document.getElementById('btn-delete-all-students')?.addEventListener('click', promptDeleteAllStudents);
    document.getElementById('btn-reset-all')?.addEventListener('click', promptResetAllData);

    // Dialog 1: Einzelnen Schüler löschen
    document.getElementById('btn-cancel-del-student')?.addEventListener('click', () => {
      pendingDeleteStudentId = null;
      closeModal('dialog-delete-student');
    });
    document.getElementById('btn-confirm-del-student')?.addEventListener('click', confirmDeleteStudent);

    // Dialog 2: Schüler bearbeiten
    document.getElementById('btn-cancel-edit-student')?.addEventListener('click', () => {
      pendingEditStudentId = null;
      closeModal('dialog-edit-student');
    });
    document.getElementById('form-edit-student')?.addEventListener('submit', handleSaveEditStudent);

    // Dialog 3: Einzelne Woche löschen
    document.getElementById('btn-cancel-del-week')?.addEventListener('click', () => {
      pendingDeleteWeekKey = null;
      closeModal('dialog-delete-week');
    });
    document.getElementById('btn-confirm-del-week')?.addEventListener('click', confirmDeleteWeek);

    // Dialog 4: Nur Stempel-Daten löschen
    document.getElementById('btn-cancel-del-records')?.addEventListener('click', () => {
      closeModal('dialog-delete-all-records');
    });
    document.getElementById('btn-confirm-del-records')?.addEventListener('click', confirmDeleteAllRecords);

    // Dialog 5: Alle Schüler komplett löschen
    document.getElementById('btn-cancel-del-all-students')?.addEventListener('click', () => {
      closeModal('dialog-delete-all-students');
    });
    document.getElementById('btn-confirm-del-all-students')?.addEventListener('click', confirmDeleteAllStudents);

    // Dialog 6: Zweistufiger Reset aller App-Daten
    document.getElementById('btn-cancel-reset-1')?.addEventListener('click', () => {
      closeModal('dialog-reset-all');
    });
    document.getElementById('btn-cancel-reset-2')?.addEventListener('click', () => {
      closeModal('dialog-reset-all');
    });
    document.getElementById('btn-proceed-reset-stage-2')?.addEventListener('click', () => {
      const stage1 = document.getElementById('reset-stage-1');
      const stage2 = document.getElementById('reset-stage-2');
      if (stage1) stage1.hidden = true;
      if (stage2) stage2.hidden = false;
    });
    document.getElementById('checkbox-confirm-final-reset')?.addEventListener('change', (e) => {
      const finalBtn = document.getElementById('btn-confirm-final-reset');
      if (finalBtn) finalBtn.disabled = !e.target.checked;
    });
    document.getElementById('btn-confirm-final-reset')?.addEventListener('click', confirmFinalResetAllData);
  }

  // -----------------------------------------------------------------------
  // SERVICE WORKER REGISTRIERUNG & AUTOMATISCHE APP-UPDATES
  // -----------------------------------------------------------------------

  function showAppUpdateBanner() {
    const banner = document.getElementById('app-update-banner');
    if (banner) {
      banner.hidden = false;
    }
  }

  function hideAppUpdateBanner() {
    const banner = document.getElementById('app-update-banner');
    if (banner) {
      banner.hidden = true;
    }
  }

  function setUpdateStatusHint(text) {
    const statusEl = document.getElementById('app-update-status-text');
    if (statusEl) {
      statusEl.textContent = text;
    }
  }

  function isWithinReloadCooldown() {
    try {
      const raw = window.sessionStorage?.getItem(UPDATE_RELOAD_STORAGE_KEY);
      if (!raw) return false;
      const lastReloadAt = Number(raw);
      return Number.isFinite(lastReloadAt) && Date.now() - lastReloadAt < UPDATE_RELOAD_COOLDOWN_MS;
    } catch (_) {
      return false;
    }
  }

  function canAutoReloadNow() {
    if (isWithinReloadCooldown()) {
      return false;
    }
    if (document.querySelector('dialog[open]')) {
      return false;
    }
    const activeEl = document.activeElement;
    if (activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName)) {
      return false;
    }
    return true;
  }

  function triggerAppReloadForUpdate(force = false) {
    if (isReloadingForUpdate) {
      return;
    }
    if (!force && !canAutoReloadNow()) {
      showAppUpdateBanner();
      setUpdateStatusHint('Update bereit – bitte oben auf „Jetzt aktualisieren“ tippen');
      return;
    }

    isReloadingForUpdate = true;
    try {
      window.sessionStorage?.setItem(UPDATE_RELOAD_STORAGE_KEY, String(Date.now()));
    } catch (_) {}

    window.location.reload();
  }

  function requestSwAssetUpdateCheck() {
    return new Promise((resolve) => {
      const worker =
        (navigator.serviceWorker && navigator.serviceWorker.controller) ||
        (swRegistration && swRegistration.active);

      if (!worker || typeof MessageChannel === 'undefined') {
        resolve({ hasUpdates: false, offline: navigator.onLine === false });
        return;
      }

      const channel = new MessageChannel();
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const timeoutId = setTimeout(() => {
        finish({ hasUpdates: false, offline: navigator.onLine === false });
      }, 6000);

      channel.port1.onmessage = (event) => {
        clearTimeout(timeoutId);
        const data = event.data || {};
        finish({
          hasUpdates: Boolean(data.hasUpdates),
          offline: Boolean(data.offline)
        });
      };

      try {
        worker.postMessage({ type: 'CHECK_FOR_UPDATES' }, [channel.port2]);
      } catch (_) {
        clearTimeout(timeoutId);
        finish({ hasUpdates: false, offline: navigator.onLine === false });
      }
    });
  }

  async function checkForAppUpdates(options = {}) {
    const { manual = false } = options;

    if (isUpdateCheckRunning || isReloadingForUpdate) {
      return;
    }

    if (!manual) {
      if (navigator.onLine === false) {
        return;
      }
      const now = Date.now();
      if (now - lastAutoUpdateCheckAt < AUTO_UPDATE_CHECK_INTERVAL_MS) {
        return;
      }
      lastAutoUpdateCheckAt = now;
    }

    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      (location.protocol !== 'https:' && location.protocol !== 'http:')
    ) {
      if (manual) {
        showSnackbar('Update-Prüfung ist nur über eine Web-Adresse (HTTP/HTTPS) verfügbar.');
      }
      return;
    }

    isUpdateCheckRunning = true;
    const checkBtn = document.getElementById('btn-check-app-update');
    if (manual) {
      if (checkBtn) checkBtn.disabled = true;
      setUpdateStatusHint('Prüfe auf neue Version …');
    }

    try {
      if (swRegistration && typeof swRegistration.update === 'function') {
        await swRegistration.update().catch(() => {});
        if (swRegistration.waiting) {
          swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
          if (manual) {
            setUpdateStatusHint('Neue Version wird installiert …');
            showSnackbar('Update gefunden – App wird aktualisiert …');
          }
          return;
        }
      }

      const result = await requestSwAssetUpdateCheck();

      if (result.hasUpdates) {
        setUpdateStatusHint('Neue Version gefunden – wird geladen …');
        if (manual) {
          showSnackbar('Update gefunden – App wird aktualisiert …');
          setTimeout(() => triggerAppReloadForUpdate(true), 250);
        } else {
          triggerAppReloadForUpdate(false);
        }
        return;
      }

      if (manual) {
        if (result.offline || navigator.onLine === false) {
          setUpdateStatusHint('Offline – keine Verbindung zum Server');
          showSnackbar('Offline – Updates können erst bei Internetverbindung geprüft werden.');
        } else {
          const timeStr = new Date().toLocaleTimeString('de-DE', {
            hour: '2-digit',
            minute: '2-digit'
          });
          setUpdateStatusHint(`Aktuell (geprüft um ${timeStr} Uhr)`);
          showSnackbar('Deine App ist bereits auf dem neuesten Stand.');
        }
      }
    } finally {
      isUpdateCheckRunning = false;
      if (manual && checkBtn) {
        checkBtn.disabled = false;
      }
    }
  }

  function registerServiceWorker() {
    try {
      document.getElementById('btn-apply-app-update')?.addEventListener('click', () => {
        hideAppUpdateBanner();
        triggerAppReloadForUpdate(true);
      });
      document.getElementById('btn-dismiss-app-update')?.addEventListener('click', () => {
        hideAppUpdateBanner();
      });

      if (
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        (location.protocol === 'https:' || location.protocol === 'http:')
      ) {
        let hasActiveController = Boolean(navigator.serviceWorker.controller);

        // Sobald ein neuer Service Worker übernimmt, laufende Instanz aktualisieren
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!hasActiveController) {
            hasActiveController = true;
            return;
          }
          triggerAppReloadForUpdate(false);
        });

        const attachRegistrationListeners = (reg) => {
          if (!reg) return;
          swRegistration = reg;

          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }

          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                newWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });
        };

        const doRegister = () => {
          navigator.serviceWorker
            .register('./service-worker.js', { updateViaCache: 'none' })
            .then((reg) => {
              attachRegistrationListeners(reg);
              if (reg && typeof reg.update === 'function') {
                reg.update().catch(() => {});
              }
            })
            .catch((err) => {
              console.warn('Service Worker Registrierung fehlgeschlagen:', err);
            });
        };

        if (document.readyState === 'complete') {
          doRegister();
        } else {
          window.addEventListener('load', doRegister);
        }

        // Auch wenn eine installierte PWA aus dem Hintergrund zurückkehrt oder wieder online geht:
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkForAppUpdates({ manual: false });
          }
        });

        window.addEventListener('online', () => {
          checkForAppUpdates({ manual: false });
        });
      }
    } catch (_) {}
  }

  // -----------------------------------------------------------------------
  // INITIALISIERUNG BEIM APP-START
  // -----------------------------------------------------------------------

  function bootstrapMainApp() {
    if (appShellBootstrapped) return;
    appShellBootstrapped = true;

    loadDataFromStorage();
    currentWeekKey = getISOWeekKeyFromDate(new Date());
    attachAppEventListeners();
    updateStorageMonitorUI();
    renderTrackerView();
    renderStudentsManagementView();
    renderShareView();
    renderSettingsView();
  }

  function attachCopyAndGraphicProtection() {
    const isEditableTarget = (target) => {
      const el = target && target.nodeType === 1 ? target : target?.parentElement;
      return Boolean(el && el.closest('input, textarea, [contenteditable="true"]'));
    };

    document.addEventListener('copy', (e) => {
      if (!isInternalClipboardCopy && !isEditableTarget(e.target)) {
        e.preventDefault();
      }
    });

    document.addEventListener('cut', (e) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    });

    document.addEventListener('dragstart', (e) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    });

    document.addEventListener('contextmenu', (e) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    });
  }

  function initApp() {
    if (isInitialized) return;
    isInitialized = true;

    attachCopyAndGraphicProtection();
    initTheme();
    registerServiceWorker();
    attachGateListeners();
    updateInstallGateUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})();
