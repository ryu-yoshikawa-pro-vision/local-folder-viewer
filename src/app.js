import {
  buildSourceCodeBlock,
  renderTabularBodyInto,
  renderSourceBodyInto,
  availablePreviewElements,
  reservePreviewElements,
  releasePreviewElements,
  transferPreviewElements,
  renderPreviewBudgetFallback,
} from './renderers.js';
import {
  MARKDOWN_EXTS,
  TABULAR_EXTS,
  IMAGE_MIMES,
  BINARY_EXTS,
  ARCHIVE_EXTS,
  WORD_EXTS,
  SPREADSHEET_EXTS,
  PRESENTATION_EXTS,
  AUDIO_EXTS,
  VIDEO_EXTS,
  EXT_TO_HLJS,
  MD_CODE_HIGHLIGHT_LIMIT,
  MAX_TREE_ENTRIES,
  MAX_MARKDOWN_NODES,
  MAX_IMAGE_PIXELS,
  MAX_TOTAL_IMAGE_PIXELS,
  MAX_TOC_HEADINGS,
  MAX_PATH_DEPTH,
  MAX_TAB_BYTES,
  MAX_PENDING_LOADS,
  MAX_TABS,
  MAX_ZIP_BYTES,
  textSizeLimit,
  MAX_TEXT_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
} from './constants.js';
import {
  formatBytes,
  getExt,
  isIgnoredDirName,
  isIgnoredFileName,
  normalizePathSegments,
  shouldSkipPathSegments,
  assertSize,
  readFileBytes,
  bytesEqual,
  hasNullByte,
  decodeTextMetadata,
  decodeTextBytes,
  encodeTextForDisk,
  downloadBytes,
  inspectZip,
  readZipEntry,
} from './file-system.js';
import {
  escapeHtml,
  formatBreadcrumbHtml,
  slugifyBase,
  slugifyScopedHeading,
  countLines,
  computeByteLength,
} from './utils.js';
import { parseFrontmatter } from './parsers.js';
import { showReplacementReview } from './replacement.js';
import {
  formatSyntaxEvidence,
  inspectSyntax,
  reuseSyntaxMode,
  supportsSyntax,
  syntaxEvidence,
  syntaxContentHash,
  syntaxOffset,
} from './syntax-validation.js';
import {
  inspectReferences,
  referenceEvidenceItem,
  supportsReferences,
  MAX_REFERENCE_CHARS,
} from './reference-validation.js';
import { inspectWorkspace } from './workspace-quality.js';
import { rasterImagePixels } from './image-limits.js';
import { describeFormat, formatSource, supportsFormat, MAX_FORMAT_CHARS } from './formatter.js';
import {
  inspectLint,
  fixLintSource,
  formatLintEvidence,
  supportsLint,
  lintProfilesFor,
  LINT_PROFILES,
} from './lint-validation.js';
import { iconSvg, setActionIcon, setIconTooltip, initActionTooltips } from './action-icons.js';

/**
 * =========================================================================
 * 1. Browser helpers
 * =========================================================================
 */
const jaCollator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
const cssEscape =
  window.CSS && typeof window.CSS.escape === 'function'
    ? (s) => window.CSS.escape(s)
    : (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');

/**
 * =========================================================================
 * 2. Multi-Tab & Single-Tab Workspace State
 * =========================================================================
 */
const MODE_STORAGE_KEY =
  'local-folder-viewer:tab-mode:' +
  location.pathname.replace(/(?:index\.html|local-folder-viewer\.html)$/, '');

function loadSavedTabMode() {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'single' || saved === 'multi') return saved;
  } catch (_) {}
  return 'multi';
}

function saveTabMode(mode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch (_) {}
}

let tabMode = loadSavedTabMode(); // 'multi' | 'single'
let workspaceTitle = 'フォルダビューアー';
let strippedRootPrefix = '';
let workspaceDirHandle = null;
let workspaceRefreshUnavailable = '先にフォルダを開いてください。';
let workspaceWritable = false;
/** @type {Map<string, WorkspaceFile>} */
let workspaceFiles = new Map();
let expandedDirs = new Set();
let workspaceTree = null;
let workspaceSearchPaths = [];
let treeRevision = 0;

// Multi-tab state: each open tab owns its mounted <article class="tab-panel">, blob URLs, scrollTop, and headings
/** @type {TabRecord[]} */
let openTabs = [];
let activeTabId = null;
let nextTabNumericId = 1;
let mruCounter = 0;
let pendingOpenPromises = new Map(); // relPath -> Promise<TabRecord|null> (prevents duplicate tabs on rapid clicks)
let workspaceEpoch = 0;
let openGeneration = 0;
let selectionGeneration = 0;
let selectionController = new AbortController();
let openController = new AbortController();
function nextSelectionGeneration() {
  selectionController.abort();
  selectionController = new AbortController();
  return ++selectionGeneration;
}
let workspaceRequest = 0;
let workspaceAbortController = new AbortController();
let workspaceContentController = new AbortController();
function nextWorkspaceRequest() {
  workspaceAbortController.abort();
  workspaceAbortController = new AbortController();
  return ++workspaceRequest;
}
let loadingCount = 0;
let loadingTimer = null;
let activeLoads = 0;
let pendingReadBytes = 0;
const loadCapacityWaiters = new Set();

function notifyLoadCapacity() {
  for (const wake of loadCapacityWaiters) wake();
}

async function waitForLoadCapacity(ready, signal) {
  while (!ready()) {
    signal.throwIfAborted();
    await new Promise((resolve) => {
      const wake = () => {
        loadCapacityWaiters.delete(wake);
        signal.removeEventListener('abort', wake);
        resolve(undefined);
      };
      loadCapacityWaiters.add(wake);
      signal.addEventListener('abort', wake, { once: true });
    });
  }
  signal.throwIfAborted();
}

function invalidatePendingOpens() {
  openGeneration++;
  openController.abort();
  openController = new AbortController();
  nextSelectionGeneration();
  pendingOpenPromises.clear();
}

function hasSavingTabs() {
  return openTabs.some((tab) => tab.isSaving);
}

function syncWorkspaceRefreshButton() {
  const saving = hasSavingTabs();
  refreshWorkspaceBtn.disabled = !workspaceDirHandle || saving;
  const reason = !workspaceDirHandle
    ? workspaceRefreshUnavailable
    : saving
      ? '保存中は再読み込みできません。'
      : '一覧を再取得し、開いているタブを閉じて現在のファイルを再度開きます。';
  setIconTooltip(refreshWorkspaceBtn, 'フォルダを再読み込み：' + reason);
}

function dirtySnapshot(tabs) {
  return tabs.filter((tab) => tab.isDirty).map((tab) => [tab.id, tab.draftText]);
}

function sameDirtySnapshot(before, tabs) {
  const after = dirtySnapshot(tabs);
  return (
    before.length === after.length &&
    before.every(([id, text], index) => id === after[index][0] && text === after[index][1])
  );
}

async function confirmDiscard(tabs, message, label, valid = () => true) {
  if (tabs.some((tab) => tab.isSaving)) {
    showNotice('保存処理が完了してから操作してください。');
    return false;
  }
  const before = dirtySnapshot(tabs);
  if (before.length && !(await requestInlineConfirm(message, label))) return false;
  if (!valid() || tabs.some((tab) => tab.isSaving) || !sameDirtySnapshot(before, tabs)) {
    showNotice('操作中に状態が変更されたため中止しました。もう一度操作してください。');
    return false;
  }
  return true;
}

let filterQuery = '';
let cleanupScrollSpy = null;
let tocGeneration = 0;
let pendingConfirmResolver = null;

// DOM References
const loadingBarEl = document.getElementById('loading-bar');
const sidebarEl = document.getElementById('sidebar');
const refreshWorkspaceBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById('btn-refresh-workspace')
);
const modeMultiBtn = document.getElementById('btn-mode-multi');
const modeSingleBtn = document.getElementById('btn-mode-single');
const filterBoxEl = document.getElementById('sidebar-filter-box');
const developerFilesEl = /** @type {HTMLInputElement} */ (document.getElementById('developer-files'));
const filterInputEl = /** @type {HTMLInputElement} */ (document.getElementById('filter-input'));
const workspaceRootBarEl = document.getElementById('workspace-root-bar');
const workspaceRootNameEl = document.getElementById('workspace-root-name');
const workspaceAccessBadgeEl = document.getElementById('workspace-access-badge');
const fileTreeEl = document.getElementById('file-tree');
const mobileLabelEl = document.getElementById('mobile-file-label');
const mobileMenuBtn = document.getElementById('btn-mobile-menu');
const backdropEl = document.getElementById('drawer-backdrop');
const tabBarEl = document.getElementById('tab-bar');
const tabStripEl = document.getElementById('tab-strip');
const tabDomStatusEl = document.getElementById('tab-dom-status');
const closeAllTabsBtn = document.getElementById('btn-close-all-tabs');
const mainScrollEl = document.getElementById('main-scroll');
const confirmBarEl = document.getElementById('confirm-bar');
const confirmBarTextEl = document.getElementById('confirm-bar-text');
const confirmProceedBtn = document.getElementById('btn-confirm-proceed');
const confirmCancelBtn = document.getElementById('btn-confirm-cancel');
const noticeBannerEl = document.getElementById('notice-banner');
const noticeTextEl = document.getElementById('notice-text');
const emptyWrapEl = document.getElementById('empty-wrap');
const tabPanelsEl = document.getElementById('tabPanels');
const tocRailEl = document.getElementById('toc-rail');
const tocStickyEl = document.getElementById('toc-sticky');

function getActiveTab() {
  return openTabs.find((t) => t.id === activeTabId) || null;
}

function findTabByPath(relPath) {
  return openTabs.find((t) => t.path === relPath) || null;
}

function hasAnyDirtyTabs() {
  return openTabs.some((t) => t.isDirty);
}

function requestInlineConfirm(message, proceedLabel = '破棄して続行') {
  if (pendingConfirmResolver) {
    pendingConfirmResolver(false);
    pendingConfirmResolver = null;
  }
  confirmBarTextEl.textContent = message;
  confirmProceedBtn.textContent = proceedLabel;
  confirmBarEl.classList.remove('hidden');
  return new Promise((resolve) => {
    pendingConfirmResolver = resolve;
  });
}

function resolveInlineConfirm(result) {
  confirmBarEl.classList.add('hidden');
  if (pendingConfirmResolver) {
    const fn = pendingConfirmResolver;
    pendingConfirmResolver = null;
    fn(result);
  }
}

function getFullDisplayPath(relPath) {
  return strippedRootPrefix ? `${strippedRootPrefix}/${relPath}` : relPath;
}

/**
 * Resolve relative or root-prefixed href against currentFilePath.
 * Returns { path, hash } if target exists in workspaceFiles, otherwise null.
 */
function resolveWorkspacePath(baseFilePath, rawHref) {
  if (typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) return null;
  const hashIdx = trimmed.indexOf('#');
  const hash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
  const pathPart = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).split('?')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch (_) {
    return null;
  }
  if (!decoded) return hash && baseFilePath ? { path: baseFilePath, hash } : null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(decoded) || decoded.includes('\\')) return null;
  const rooted = decoded.startsWith('/');
  const parts = rooted ? [] : baseFilePath.split('/').slice(0, -1);
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(segment);
  }
  const candidate = parts.join('/');
  if (workspaceFiles.has(candidate)) return { path: candidate, hash };
  // Compatibility for an explicitly named workspace root; never reinterpret arbitrary missing relative paths.
  const explicit = decoded.replace(/^\//, '');
  if (
    strippedRootPrefix &&
    explicit.startsWith(`${strippedRootPrefix}/`) &&
    !explicit.split('/').includes('..')
  ) {
    const stripped = normalizePathSegments(explicit.slice(strippedRootPrefix.length + 1)).join('/');
    if (workspaceFiles.has(stripped)) return { path: stripped, hash };
  }
  return null;
}

/** @type {Map<TabRecord, Map<string, number>>} */
const imagePixelReservations = new Map();
const imageByteReservations = new Map();
let totalReservedImagePixels = 0;

function releaseImageReservation(tab, path) {
  const reservations = imagePixelReservations.get(tab);
  const pixels = reservations?.get(path) || 0;
  if (pixels) totalReservedImagePixels = Math.max(0, totalReservedImagePixels - pixels);
  reservations?.delete(path);
  if (reservations?.size === 0) imagePixelReservations.delete(tab);
}

function reserveImagePixels(tab, path, pixels) {
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > MAX_IMAGE_PIXELS)
    throw new Error('画像の画素数が上限を超えています。');
  const previous = imagePixelReservations.get(tab)?.get(path) || 0;
  const total = totalReservedImagePixels - previous + pixels;
  if (total > MAX_TOTAL_IMAGE_PIXELS) throw new Error('全タブの画像の画素数が上限を超えています。');
  if (!imagePixelReservations.has(tab)) imagePixelReservations.set(tab, new Map());
  imagePixelReservations.get(tab).set(path, pixels);
  totalReservedImagePixels = total;
}

function releaseTabImage(tab, path, url) {
  if (tab.blobUrls.get(path) !== url) return;
  releaseImageReservation(tab, path);
  const bytes = imageByteReservations.get(tab)?.get(path) || 0;
  if (bytes) tab.imageBytes = Math.max(0, (tab.imageBytes || 0) - bytes);
  const byteMap = imageByteReservations.get(tab);
  byteMap?.delete(path);
  if (byteMap?.size === 0) imageByteReservations.delete(tab);
  tab.blobUrls.delete(path);
  URL.revokeObjectURL(url);
}

function getTabBlobUrl(tab, keyPath, bytes, mimeType, ext) {
  if (tab.blobUrls.has(keyPath)) return tab.blobUrls.get(keyPath);
  const pixels = rasterImagePixels(bytes, ext);
  if (pixels === null) throw new Error('画像の寸法を安全に確認できないため表示しません。');
  reserveImagePixels(tab, keyPath, pixels);
  try {
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType || 'application/octet-stream' }));
    tab.blobUrls.set(keyPath, url);
    return url;
  } catch (err) {
    releaseImageReservation(tab, keyPath);
    throw err;
  }
}

function attachTabImage(tab, img, path, url) {
  const fail = (err) => {
    if (tab.disposed || !tab.panelEl.contains(img) || tab.blobUrls.get(path) !== url) return;
    for (const candidate of tab.panelEl.querySelectorAll('img')) {
      if (candidate.getAttribute('src') !== url) continue;
      candidate.removeAttribute('src');
      candidate.replaceWith(
        document.createTextNode(
          `[画像を表示できません: ${candidate.alt || path}${err ? ` (${err.message || err.name})` : ''}]`,
        ),
      );
    }
    releaseTabImage(tab, path, url);
  };
  img.addEventListener('error', () => fail(new Error('画像のデコードに失敗しました。')), { once: true });
  img.addEventListener(
    'load',
    () => {
      if (tab.disposed || tab.blobUrls.get(path) !== url || !tab.panelEl.contains(img)) return;
      const naturalPixels = img.naturalWidth * img.naturalHeight;
      const headerPixels = imagePixelReservations.get(tab)?.get(path) || 0;
      try {
        reserveImagePixels(tab, path, Math.max(headerPixels, naturalPixels));
      } catch (err) {
        fail(err);
      }
    },
    { once: true },
  );
  img.decoding = 'async';
  img.src = url;
}

function releaseTabImages(tab) {
  for (const [path, url] of [...tab.blobUrls]) releaseTabImage(tab, path, url);
  for (const [path] of imagePixelReservations.get(tab) || []) releaseImageReservation(tab, path);
  imagePixelReservations.delete(tab);
  imageByteReservations.delete(tab);
  tab.blobUrls.clear();
  tab.imageBytes = 0;
  if (tab.pendingImageLoads) tab.pendingImageLoads.length = 0;
}

async function hydrateDeferredImages(tab) {
  const pending = tab.pendingImageLoads || [];
  tab.pendingImageLoads = [];
  tab.deferImageLoading = false;
  const originalImages = [...tab.panelEl.querySelectorAll('img:not([src])')];
  const signal = tab.renderController?.signal;
  try {
    for (const load of pending) {
      if (tab.disposed || tab.epoch !== workspaceEpoch || signal?.aborted) break;
      await load();
    }
  } finally {
    if (signal?.aborted && !tab.disposed) {
      for (const img of originalImages) {
        if (tab.panelEl.contains(img) && !img.hasAttribute('src'))
          img.replaceWith(document.createTextNode(`[画像の読み込みを中止: ${img.alt || '画像'}]`));
      }
    }
  }
}

// Reserve the larger body size until a replacement write has completed or failed.
const replacementSaveBytes = new WeakMap();

function tabRetainedBytes(tab) {
  const body = tab.editable ? updateTabByteLength(tab) : tab.currentByteLength;
  return Math.max(body, replacementSaveBytes.get(tab) || 0) + (tab.imageBytes || 0);
}

function retainedTabBytes() {
  return openTabs.reduce((sum, tab) => sum + tabRetainedBytes(tab), 0);
}

function editExceedsTabBudget() {
  // UTF-8 uses at most three bytes per UTF-16 code unit; CRLF adds at most one.
  // Skip exact encoding while the conservative total is safely below the limit.
  const upper = openTabs.reduce((sum, tab) => {
    const bytes =
      tab.editable && tab.byteLengthText !== tab.draftText
        ? tab.draftText.length * (tab.eol === '\r\n' ? 4 : 3) + (tab.hadBom ? 3 : 0)
        : tab.currentByteLength;
    return sum + bytes + (tab.imageBytes || 0);
  }, 0);
  return upper > MAX_TAB_BYTES && retainedTabBytes() > MAX_TAB_BYTES;
}

function revokeTabResources(tab) {
  if (!tab) return;
  tab.disposed = true;
  if (syntaxSession?.tab === tab) {
    const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('syntax-dialog'));
    dialog.close();
    syntaxSession?.cleanup();
  }
  formatStates.delete(tab);
  syntaxRecords.delete(tab);
  syntaxSettings.delete(tab);
  lintRecords.delete(tab);
  lintSettings.delete(tab);
  if (lintSession?.tab === tab) lintSession.close();
  tab.renderController?.abort();
  tab.reloadController?.abort();
  tab.renderSeq = (tab.renderSeq || 0) + 1;
  tab.pendingImageLoads = [];
  tab.editableHeadingCache = null;
  clearTimeout(tab._savedBadgeTimer);
  if (tab.mirrorTimer) {
    clearTimeout(tab.mirrorTimer);
    tab.mirrorTimer = null;
  }
  releaseTabImages(tab);
  releasePreviewElements(tab);
  if (tab.panelEl && tab.panelEl.parentNode) {
    tab.panelEl.parentNode.removeChild(tab.panelEl);
  }
}

function closeAllTabsInternal() {
  clearToc();
  resolveInlineConfirm(false);
  for (const tab of openTabs) {
    revokeTabResources(tab);
  }
  openTabs = [];
  activeTabId = null;
  invalidatePendingOpens();
}

async function withLoadingBar(task) {
  if (++loadingCount === 1) {
    loadingTimer = setTimeout(() => loadingBarEl.classList.add('is-active'), 150);
  }
  try {
    return await task();
  } finally {
    if (--loadingCount === 0) {
      clearTimeout(loadingTimer);
      loadingBarEl.classList.remove('is-active');
    }
  }
}

function showNotice(msg, isInfo = false) {
  noticeTextEl.textContent = msg;
  noticeBannerEl.classList.toggle('is-info', Boolean(isInfo));
  noticeBannerEl.classList.remove('hidden');
}

function hideNotice() {
  noticeBannerEl.classList.add('hidden');
  noticeBannerEl.classList.remove('is-info');
}

const copyStatusEl = document.getElementById('copy-status');
const clipboardBusyMessage = 'コピー処理中です。完了後に再試行してください。';
let latestCopyRequest = 0;
let clipboardBusy = false;
let copyFeedbackButton = null;
let copyFeedbackTimer = 0;

function resetCopyFeedback() {
  clearTimeout(copyFeedbackTimer);
  if (copyFeedbackButton) {
    setActionIcon(copyFeedbackButton, 'copy', 'コピー');
    copyFeedbackButton.classList.remove('is-copied');
    copyFeedbackButton = null;
  }
  copyStatusEl.textContent = '';
}

async function copyText(text, btnEl, signal = undefined) {
  if (signal?.aborted) return false;
  if (clipboardBusy) {
    showNotice(clipboardBusyMessage);
    return false;
  }
  if (noticeTextEl.textContent === clipboardBusyMessage) hideNotice();
  clipboardBusy = true;
  try {
    return await performCopy(text, btnEl, signal);
  } finally {
    clipboardBusy = false;
  }
}

async function performCopy(text, btnEl, signal) {
  const request = ++latestCopyRequest;
  resetCopyFeedback();
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (_) {
      /* fallback */
    }
  }
  if (!copied && (request !== latestCopyRequest || signal?.aborted)) return false;
  if (!copied) {
    const previousFocus = document.activeElement;
    const ta = document.createElement('textarea');
    try {
      ta.value = text;
      ta.readOnly = true;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      (document.querySelector('dialog[open]') || document.body).appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
    } catch (_) {
      /* report failure */
    } finally {
      ta.remove();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
        previousFocus.focus({ preventScroll: true });
    }
  }
  if (request !== latestCopyRequest || signal?.aborted) return false;
  if (!copied) {
    showNotice('クリップボードへのコピーを実行できませんでした。');
    return false;
  }
  if (noticeTextEl.textContent === 'クリップボードへのコピーを実行できませんでした。') hideNotice();
  copyStatusEl.textContent = 'コピー済み';
  if (btnEl?.isConnected) {
    copyFeedbackButton = btnEl;
    setActionIcon(btnEl, 'copied', 'コピー', 'コピー済み');
    btnEl.classList.add('is-copied');
  }
  copyFeedbackTimer = window.setTimeout(() => {
    if (request === latestCopyRequest) resetCopyFeedback();
  }, 1600);
  return true;
}

function createFrontmatterElement(fields, baseFilePath) {
  const box = document.createElement('section');
  box.className = 'fm-box';
  box.setAttribute('aria-label', '文書メタデータ');

  const dl = document.createElement('dl');
  dl.className = 'fm-grid';

  for (const { key, value } of fields) {
    const dt = document.createElement('dt');
    dt.className = 'fm-key';
    dt.textContent = key;

    const dd = document.createElement('dd');
    dd.className = 'fm-val';

    if (Array.isArray(value)) {
      if (value.length === 0) {
        dd.textContent = '—';
      } else {
        const chips = document.createElement('div');
        chips.className = 'fm-chips';
        for (const item of value) {
          const resolved = resolveWorkspacePath(baseFilePath, item);
          if (resolved) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'fm-file-chip';
            btn.textContent = item;
            btn.addEventListener('click', () => openFile(resolved.path, resolved.hash));
            chips.appendChild(btn);
          } else {
            const span = document.createElement('span');
            span.className = 'fm-chip';
            span.textContent = item;
            chips.appendChild(span);
          }
        }
        dd.appendChild(chips);
      }
    } else {
      const resolved = resolveWorkspacePath(baseFilePath, value);
      if (resolved) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fm-file-chip';
        btn.textContent = value;
        btn.addEventListener('click', () => openFile(resolved.path, resolved.hash));
        dd.appendChild(btn);
      } else {
        dd.textContent = value;
      }
    }

    dl.appendChild(dt);
    dl.appendChild(dd);
  }

  box.appendChild(dl);
  return box;
}

/**
 * =========================================================================
 * 4. Workspace Registration & Tree Construction
 * =========================================================================
 */
// A slow folder or single-tab load can finish after a review has claimed the current files.
function reviewBlocksSwitch() {
  if (!document.querySelector('dialog[open]')) return false;
  showNotice('確認画面を開いたため切り替えを中止しました。閉じてからもう一度開いてください。', true);
  return true;
}

/** @param {{preferredRelPath?: string | null, dirHandle?: FolderHandle | null, writable?: boolean, fromZip?: boolean, request?: number, contentController?: AbortController}} options */
async function applyWorkspaceEntries(rawEntries, fallbackTitle, options = {}) {
  const {
    preferredRelPath = null,
    dirHandle = null,
    writable = false,
    fromZip = false,
    request = nextWorkspaceRequest(),
    contentController = new AbortController(),
  } = options;
  if (request !== workspaceRequest || reviewBlocksSwitch()) return false;
  const includeDeveloperFiles = developerFilesEl.checked;
  hideNotice();

  const previousTabs = [...openTabs];
  if (
    !(await confirmDiscard(
      previousTabs,
      '未保存の編集内容があります。破棄して新しいフォルダを開きますか？',
      '破棄して開く',
      () =>
        request === workspaceRequest &&
        previousTabs.length === openTabs.length &&
        previousTabs.every((tab, i) => tab === openTabs[i]),
    ))
  )
    return false;
  if (request !== workspaceRequest || hasSavingTabs()) return false;
  if (rawEntries.length > MAX_FILES) {
    showNotice(`ファイル数が上限（${MAX_FILES}件）を超えています。`);
    return false;
  }

  const validItems = [];
  for (const item of rawEntries) {
    const segs = normalizePathSegments(item.rawPath);
    if (segs.length > MAX_PATH_DEPTH) {
      showNotice('フォルダの階層が深すぎるため読み込みを中止しました。');
      return false;
    }
    if (shouldSkipPathSegments(segs, includeDeveloperFiles)) continue;
    validItems.push({
      segs,
      loadBytes: item.loadBytes,
      metadataOnly: item.metadataOnly,
      size: item.size,
      fileHandle: item.fileHandle || null,
    });
  }

  if (validItems.length === 0 && !dirHandle) {
    showNotice('表示できるファイルが見つかりませんでした。');
    return false;
  }

  const normalizedPaths = new Set(validItems.map((item) => item.segs.join('/')));
  if (normalizedPaths.size !== validItems.length) {
    showNotice('重複するファイルパスがあるため読み込みを中止しました。');
    return false;
  }
  // Detect if all files share a single top-level directory (e.g. "W01/...")
  const firstSegs = new Set(validItems.map((it) => (it.segs.length >= 2 ? it.segs[0] : '')));
  const hasSingleRoot = firstSegs.size === 1 && !firstSegs.has('');

  const nextRootPrefix = hasSingleRoot ? [...firstSegs][0] : '';
  const nextTitle = nextRootPrefix || fallbackTitle || 'フォルダ';

  const nextMap = new Map();
  let anyWritableHandle = false;
  for (const it of validItems) {
    const relSegs = hasSingleRoot ? it.segs.slice(1) : it.segs;
    const relPath = relSegs.join('/');
    const name = relSegs[relSegs.length - 1];
    if (it.fileHandle) anyWritableHandle = true;
    nextMap.set(relPath, {
      path: relPath,
      name,
      ext: getExt(name),
      loadBytes: it.loadBytes,
      metadataOnly: it.metadataOnly,
      size: it.size,
      fileHandle: it.fileHandle || null,
    });
  }

  let tree;
  try {
    tree = buildTreeModel([...nextMap.keys()], nextMap);
  } catch (err) {
    showNotice(err.message);
    return false;
  }

  workspaceEpoch++;
  workspaceContentController.abort();
  workspaceContentController = contentController;
  closeAllTabsInternal();
  strippedRootPrefix = nextRootPrefix;
  workspaceTitle = nextTitle;
  workspaceDirHandle = dirHandle;
  workspaceRefreshUnavailable = fromZip
    ? 'ZIPは再選択してください。'
    : 'フォルダまたはファイルの再選択が必要です。';
  syncWorkspaceRefreshButton();
  workspaceWritable = Boolean(writable && anyWritableHandle);
  workspaceFiles = nextMap;
  workspaceSearchPaths = [...nextMap.keys()].map((path) => ({ path, lower: path.toLowerCase() }));
  expandedDirs = new Set();
  treeRevision++;
  filterQuery = '';
  filterInputEl.value = '';
  filterBoxEl.classList.remove('hidden');
  workspaceRootNameEl.textContent = workspaceTitle;
  workspaceRootBarEl.title = workspaceTitle;
  workspaceAccessBadgeEl.classList.toggle('hidden', workspaceWritable);
  workspaceRootBarEl.classList.remove('hidden');

  // Expand top-level directories by default
  workspaceTree = tree;
  for (const dir of tree.dirs.values()) {
    expandedDirs.add(dir.key);
  }

  const ordered = flattenTree(tree);
  let initialPath = preferredRelPath && workspaceFiles.has(preferredRelPath) ? preferredRelPath : null;
  if (!initialPath) {
    const rootReadme = tree.files.find((f) => f.name.toLowerCase() === 'readme.md');
    const anyReadme = ordered.find((f) => f.name.toLowerCase() === 'readme.md');
    const firstMd = ordered.find((f) => MARKDOWN_EXTS.has(f.ext));
    initialPath = (rootReadme || anyReadme || firstMd || ordered[0])?.path || null;
  }

  const committedEpoch = workspaceEpoch;
  const initialSelection = selectionGeneration;
  syncWorkspaceChrome();
  await renderTree();
  if (committedEpoch !== workspaceEpoch) return false;
  if (initialSelection !== selectionGeneration) return true;
  if (initialPath) await openFile(initialPath);
  else showNotice('表示できるファイルがありません。', true);
  return true;
}

function buildTreeModel(paths, files = workspaceFiles) {
  const root = { dirs: new Map(), files: [] };
  let entries = paths.length;
  for (const p of paths) {
    const parts = p.split('/');
    let curr = root;
    let dirKey = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const dirName = parts[i];
      dirKey = dirKey ? `${dirKey}/${dirName}` : dirName;
      if (!curr.dirs.has(dirName)) {
        if (++entries > MAX_TREE_ENTRIES) throw new Error('ファイルツリーの項目数が上限を超えています。');
        curr.dirs.set(dirName, { name: dirName, key: dirKey, dirs: new Map(), files: [] });
      }
      curr = curr.dirs.get(dirName);
    }
    curr.files.push(files.get(p));
  }
  const sortNode = (node) => {
    node.dirs = new Map([...node.dirs].sort(([, a], [, b]) => jaCollator.compare(a.name, b.name)));
    node.files.sort((a, b) => jaCollator.compare(a.name, b.name));
    for (const dir of node.dirs.values()) sortNode(dir);
  };
  sortNode(root);
  return root;
}

function countVisibleTreeEntries(node, forceExpand, limit = 1000) {
  let count = 0;
  const pending = [node];
  while (pending.length && count <= limit) {
    const current = pending.pop();
    count += current.files.length + current.dirs.size;
    if (count > limit) break;
    for (const dir of current.dirs.values()) {
      if (forceExpand || expandedDirs.has(dir.key)) pending.push(dir);
    }
  }
  return count;
}

function flattenTree(node, out = []) {
  for (const d of node.dirs.values()) flattenTree(d, out);
  for (const f of node.files) out.push(f);
  return out;
}

function expandParentDirs(relPath) {
  const parts = relPath.split('/');
  for (let i = 1; i < parts.length; i++) {
    const key = parts.slice(0, i).join('/');
    if (expandedDirs.has(key)) continue;
    expandedDirs.add(key);
    treeRevision++;
    const button = treeDirButtons.get(key);
    if (button && !filterQuery.trim()) updateTreeDirectory(button);
  }
}

const ICON_CHEVRON_R =
  '<svg class="tree-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 4l4 4-4 4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_CHEVRON_D =
  '<svg class="tree-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function getFileIconSvg(ext) {
  let icon = 'file';
  if (MARKDOWN_EXTS.has(ext) || WORD_EXTS.has(ext) || ext === 'txt') icon = 'text';
  else if (TABULAR_EXTS.has(ext) || SPREADSHEET_EXTS.has(ext)) icon = 'table';
  else if (Object.hasOwn(IMAGE_MIMES, ext)) icon = 'image';
  else if (ext === 'pdf') icon = 'pdf';
  else if (ARCHIVE_EXTS.has(ext)) icon = 'zip';
  else if (PRESENTATION_EXTS.has(ext)) icon = 'slides';
  else if (AUDIO_EXTS.has(ext)) icon = 'audio';
  else if (VIDEO_EXTS.has(ext)) icon = 'video';
  else if (Object.hasOwn(EXT_TO_HLJS, ext)) icon = 'code';
  return iconSvg(icon, 'tree-icon');
}

function updateTreeFileState(btn, activePath, openTabByPath) {
  const isActive = btn.dataset.filePath === activePath;
  const openTab = openTabByPath.get(btn.dataset.filePath);
  const isDirty = Boolean(openTab?.isDirty);
  const background = !isActive && tabMode === 'multi' && Boolean(openTab);
  if (isActive) btn.setAttribute('aria-current', 'page');
  else btn.removeAttribute('aria-current');
  const dotClass = isDirty ? 'tree-dirty-dot' : background ? 'tree-open-dot' : '';
  const existing = btn.querySelector('.tree-dirty-dot, .tree-open-dot');
  if (existing?.className === dotClass || (!existing && !dotClass)) return;
  existing?.remove();
  if (dotClass) {
    const dot = document.createElement('span');
    dot.className = dotClass;
    dot.title = isDirty ? '未保存の変更があります' : '別タブで開いています';
    dot.setAttribute('aria-hidden', 'true');
    btn.appendChild(dot);
  }
}

/** @type {Map<string, HTMLButtonElement>} */
const treeFileButtons = new Map();
/** @type {Map<string, HTMLButtonElement>} */
const treeDirButtons = new Map();
let previousTreePaths = new Set();

function makeTreeDirectory(dir, depth, isOpen) {
  const group = document.createElement('div');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-dir-btn';
  btn.dataset.dirKey = dir.key;
  btn.setAttribute('aria-expanded', String(isOpen));
  btn.style.paddingLeft = `${14 + depth * 14}px`;
  btn.innerHTML = `${isOpen ? ICON_CHEVRON_D : ICON_CHEVRON_R}${iconSvg(isOpen ? 'folder' : 'folderClosed', 'tree-icon')}<span class="tree-name"></span>`;
  btn.querySelector('.tree-name').textContent = dir.name;
  treeDirButtons.set(dir.key, btn);
  group.appendChild(btn);
  return group;
}

function makeTreeFile(file, depth, activePath, openTabByPath) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-file-btn';
  btn.dataset.filePath = file.path;
  btn.style.paddingLeft = `${14 + depth * 14 + 20}px`;
  btn.innerHTML = `${getFileIconSvg(file.ext)}<span class="tree-name"></span>`;
  btn.querySelector('.tree-name').textContent = file.name;
  updateTreeFileState(btn, activePath, openTabByPath);
  treeFileButtons.set(file.path, btn);
  return btn;
}

function buildTreeDom(
  node,
  depth,
  forceExpand,
  activePath = getActiveTab()?.path,
  openTabByPath = new Map(openTabs.map((t) => [t.path, t])),
) {
  const frag = document.createDocumentFragment();
  for (const dir of node.dirs.values()) {
    const isOpen = forceExpand || expandedDirs.has(dir.key);
    const group = makeTreeDirectory(dir, depth, isOpen);
    if (isOpen) group.appendChild(buildTreeDom(dir, depth + 1, forceExpand, activePath, openTabByPath));
    frag.appendChild(group);
  }
  for (const file of node.files) frag.appendChild(makeTreeFile(file, depth, activePath, openTabByPath));
  return frag;
}

async function buildTreeDomChunked(
  node,
  depth,
  forceExpand,
  activePath,
  openTabByPath,
  generation,
  destination = fileTreeEl,
) {
  const fragment = document.createDocumentFragment();
  const stack = [{ node, depth, parent: fragment }];
  let created = 0;
  let chunkStart = performance.now();
  while (stack.length) {
    if (generation !== treeRenderGeneration) return false;
    const task = stack.pop();
    const childTasks = [];
    for (const dir of task.node.dirs.values()) {
      const isOpen = forceExpand || expandedDirs.has(dir.key);
      const group = makeTreeDirectory(dir, task.depth, isOpen);
      task.parent.appendChild(group);
      if (isOpen) childTasks.push({ node: dir, depth: task.depth + 1, parent: group });
      created++;
      if (created % 512 === 0 || performance.now() - chunkStart >= 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (generation !== treeRenderGeneration) return false;
        chunkStart = performance.now();
      }
    }
    for (const file of task.node.files) {
      task.parent.appendChild(makeTreeFile(file, task.depth, activePath, openTabByPath));
      created++;
      if (created % 512 === 0 || performance.now() - chunkStart >= 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (generation !== treeRenderGeneration) return false;
        chunkStart = performance.now();
      }
    }
    for (let i = childTasks.length - 1; i >= 0; i--) stack.push(childTasks[i]);
  }
  if (generation !== treeRenderGeneration) return false;
  destination.appendChild(fragment);
  return true;
}

let renderedTreeWorkspace = null;
let renderedTreeKey = '';
let treeRenderGeneration = 0;
let treeRenderPending = false;
let pendingTreeWorkspace = null;
let pendingTreeKey = '';
let treeRenderPromise = Promise.resolve();

function renderTree() {
  const q = filterQuery.trim().toLowerCase();
  const key = JSON.stringify([q, q ? 0 : treeRevision]);
  if (treeRenderPending && pendingTreeWorkspace === workspaceFiles && pendingTreeKey === key)
    return treeRenderPromise;
  treeRenderPromise = renderTreeInternal(q, key);
  return treeRenderPromise;
}

async function renderTreeInternal(q, key) {
  const generation = ++treeRenderGeneration;
  treeRenderPending = true;
  pendingTreeWorkspace = workspaceFiles;
  pendingTreeKey = key;
  try {
    const activePath = getActiveTab()?.path;
    const byPath = new Map(openTabs.map((tab) => [tab.path, tab]));
    const nextPaths = new Set(byPath.keys());
    if (renderedTreeWorkspace === workspaceFiles && renderedTreeKey === key) {
      for (const path of new Set([...previousTreePaths, ...nextPaths])) {
        const btn = treeFileButtons.get(path);
        if (btn) updateTreeFileState(btn, activePath, byPath);
      }
      previousTreePaths = nextPaths;
      treeRenderPending = false;
      pendingTreeWorkspace = null;
      pendingTreeKey = '';
      return;
    }

    renderedTreeWorkspace = null;
    renderedTreeKey = '';
    treeFileButtons.clear();
    treeDirButtons.clear();
    const focused = document.activeElement;
    const focusedButton = focused instanceof HTMLElement && fileTreeEl.contains(focused) ? focused : null;
    const focusedPath = focusedButton?.dataset.filePath;
    const focusedDir = focusedButton?.dataset.dirKey;
    fileTreeEl.textContent = '';

    if (workspaceFiles.size === 0) {
      const p = document.createElement('p');
      p.className = 'tree-empty';
      p.textContent = 'フォルダを読み込むと、ファイル一覧がここに表示されます。';
      fileTreeEl.appendChild(p);
    } else {
      const matched = [];
      if (q) {
        for (const { path, lower } of workspaceSearchPaths) {
          if (lower.includes(q)) matched.push(path);
        }
      }
      if (q && matched.length === 0) {
        const p = document.createElement('p');
        p.className = 'tree-empty';
        p.textContent = '一致するファイルがありません。';
        fileTreeEl.appendChild(p);
      } else {
        const tree = q ? buildTreeModel(matched) : workspaceTree;
        const count = countVisibleTreeEntries(tree, Boolean(q));
        if (count > 1000) {
          if (!(await buildTreeDomChunked(tree, 0, q.length > 0, activePath, byPath, generation))) return;
        } else {
          fileTreeEl.appendChild(buildTreeDom(tree, 0, q.length > 0, activePath, byPath));
        }
      }
    }

    if (generation !== treeRenderGeneration) return;
    const currentActivePath = getActiveTab()?.path;
    const currentByPath = new Map(openTabs.map((tab) => [tab.path, tab]));
    for (const path of new Set([...nextPaths, ...currentByPath.keys()])) {
      const btn = treeFileButtons.get(path);
      if (btn) updateTreeFileState(btn, currentActivePath, currentByPath);
    }
    previousTreePaths = new Set(currentByPath.keys());
    renderedTreeWorkspace = workspaceFiles;
    renderedTreeKey = key;
    if ((focusedPath || focusedDir) && document.activeElement === document.body) {
      const replacement = focusedPath ? treeFileButtons.get(focusedPath) : treeDirButtons.get(focusedDir);
      replacement?.focus({ preventScroll: true });
    }
    treeRenderPending = false;
    pendingTreeWorkspace = null;
    pendingTreeKey = '';
  } catch (err) {
    if (generation === treeRenderGeneration) {
      treeRenderPending = false;
      pendingTreeWorkspace = null;
      pendingTreeKey = '';
      showNotice(`ファイル一覧を描画できません: ${err.message}`);
    }
  }
}

// An ordinary expand/collapse changes only that directory's descendants.
function updateTreeDirectory(btn) {
  if (treeRenderPending || filterQuery.trim() || renderedTreeWorkspace !== workspaceFiles || !workspaceTree) {
    renderTree();
    return;
  }
  const key = btn.dataset.dirKey;
  const parts = key.split('/');
  let node = workspaceTree;
  for (const part of parts) node = node?.dirs.get(part);
  if (!node) {
    renderTree();
    return;
  }
  const group = btn.parentElement;
  const isOpen = expandedDirs.has(key);
  for (const child of group.querySelectorAll('.tree-file-btn, .tree-dir-btn')) {
    if (child === btn) continue;
    if (child.hasAttribute('data-file-path')) treeFileButtons.delete(child.getAttribute('data-file-path'));
    else treeDirButtons.delete(child.getAttribute('data-dir-key'));
  }
  while (group.lastElementChild && group.lastElementChild !== btn) group.lastElementChild.remove();
  btn.setAttribute('aria-expanded', String(isOpen));
  btn.innerHTML = `${isOpen ? ICON_CHEVRON_D : ICON_CHEVRON_R}${iconSvg(isOpen ? 'folder' : 'folderClosed', 'tree-icon')}<span class="tree-name"></span>`;
  btn.querySelector('.tree-name').textContent = node.name;
  const keyAtStart = JSON.stringify(['', treeRevision]);
  if (isOpen && countVisibleTreeEntries(node, false) > 1000) {
    const generation = ++treeRenderGeneration;
    const workspace = workspaceFiles;
    const activePath = getActiveTab()?.path;
    const byPath = new Map(openTabs.map((tab) => [tab.path, tab]));
    treeRenderPending = true;
    pendingTreeWorkspace = workspace;
    pendingTreeKey = keyAtStart;
    // A superseding search/expansion invalidates the incomplete subtree.
    renderedTreeKey = '';
    treeRenderPromise = (async () => {
      try {
        if (!(await buildTreeDomChunked(node, parts.length, false, activePath, byPath, generation, group)))
          return;
        if (generation !== treeRenderGeneration) return;
        const currentByPath = new Map(openTabs.map((tab) => [tab.path, tab]));
        for (const path of new Set([...previousTreePaths, ...byPath.keys(), ...currentByPath.keys()])) {
          const button = treeFileButtons.get(path);
          if (button) updateTreeFileState(button, getActiveTab()?.path, currentByPath);
        }
        previousTreePaths = new Set(currentByPath.keys());
        renderedTreeKey = keyAtStart;
      } catch (err) {
        if (generation === treeRenderGeneration) showNotice(`ファイル一覧を描画できません: ${err.message}`);
      } finally {
        if (generation === treeRenderGeneration) {
          treeRenderPending = false;
          pendingTreeWorkspace = null;
          pendingTreeKey = '';
        }
      }
    })();
    return;
  }
  if (isOpen) group.appendChild(buildTreeDom(node, parts.length, false));
  renderedTreeKey = keyAtStart;
}

/**
 * =========================================================================
 * 5. Multi-Tab & Single-Tab Management + Gemini-Compatible DOM Retention
 * =========================================================================
 */
const FOCUSABLE_SELECTOR =
  'a[href], button, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, iframe, object, embed, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [tabindex], .csv-table-wrap, .table-wrap, .source-pre, .plain-fallback, .tab-lint pre, .tab-syntax pre, .md-body pre';

/**
 * Prevent keyboard Tab focus from entering visually-clipped inactive tabs
 * WITHOUT using display:none, visibility:hidden, inert, or aria-hidden="true",
 * retaining rendered text in document.body.innerText and the accessibility tree.
 */
function setElementKeyboardFocusEnabled(el, enabled) {
  if (!enabled) {
    if (!el.hasAttribute('data-saved-tabindex')) {
      const prev = el.getAttribute('tabindex');
      el.setAttribute('data-saved-tabindex', prev === null ? '__none__' : prev);
    }
    el.setAttribute('tabindex', '-1');
  } else if (el.hasAttribute('data-saved-tabindex')) {
    const prev = el.getAttribute('data-saved-tabindex');
    if (prev === '__none__') {
      el.removeAttribute('tabindex');
    } else {
      el.setAttribute('tabindex', prev);
    }
    el.removeAttribute('data-saved-tabindex');
  }
}

function setPanelKeyboardFocusEnabled(panelEl, enabled) {
  if (!panelEl) return;
  const selector = enabled ? '[data-saved-tabindex]' : FOCUSABLE_SELECTOR;
  for (const el of panelEl.querySelectorAll(selector)) setElementKeyboardFocusEnabled(el, enabled);
}

function setTabPreviewFocus(tab, enabled) {
  if (!tab.renderedWrapEl) return;
  if (tab.kind === 'markdown') {
    setPanelKeyboardFocusEnabled(tab.renderedWrapEl, enabled);
    return;
  }
  // CSV cells and source code spans contain text only.
  for (const child of tab.renderedWrapEl.children) {
    if (child.matches('.csv-table-wrap, .source-pre')) setElementKeyboardFocusEnabled(child, enabled);
    else if (child.classList.contains('csv-more-bar')) setPanelKeyboardFocusEnabled(child, enabled);
  }
}

function setTabPanelFocus(tab, enabled) {
  if (!tab.editable) {
    setPanelKeyboardFocusEnabled(tab.panelEl, enabled);
    return;
  }
  setPanelKeyboardFocusEnabled(tab.headerEl, enabled);
  setPanelKeyboardFocusEnabled(tab.bodyEl.querySelector('.tab-format'), enabled);
  setPanelKeyboardFocusEnabled(tab.bodyEl.querySelector('.tab-syntax'), enabled);
  setPanelKeyboardFocusEnabled(tab.bodyEl.querySelector('.tab-lint'), enabled);
  setPanelKeyboardFocusEnabled(tab.editorWrapEl, enabled);
  setTabPreviewFocus(tab, enabled && !tab.isEditing);
}

function updateTabSemanticBanner(tab, isActive) {
  if (!tab || !tab.semanticBannerEl) return;
  const fullPath = getFullDisplayPath(tab.path);
  const stateLabel = isActive ? '現在表示中' : '別タブで保持中';
  const dirtyLabel = tab.isDirty ? '・未保存の編集あり' : '';
  const text = `[タブファイル: ${fullPath} — ${stateLabel}${dirtyLabel}]`;
  if (tab.semanticBannerEl.textContent !== text) tab.semanticBannerEl.textContent = text;
}

function computeTabDisambiguations(tabs) {
  const byName = new Map();
  for (const tab of tabs) {
    if (!byName.has(tab.name)) byName.set(tab.name, []);
    byName.get(tab.name).push(tab);
  }

  const hints = new Map();
  for (const group of byName.values()) {
    if (group.length < 2) continue;

    const dirSplits = group.map((t) => {
      const parts = t.path.split('/');
      parts.pop();
      return parts;
    });

    for (let i = 0; i < group.length; i++) {
      const dirs = dirSplits[i];
      if (dirs.length === 0) {
        hints.set(group[i].id, strippedRootPrefix || '/');
        continue;
      }
      let depth = 1;
      let candidate = dirs.slice(-depth).join('/');
      while (
        depth < dirs.length &&
        dirSplits.some((other, j) => j !== i && other.slice(-depth).join('/') === candidate)
      ) {
        depth++;
        candidate = dirs.slice(-depth).join('/');
      }
      hints.set(group[i].id, candidate);
    }
  }
  return hints;
}

function renderModeSwitch() {
  const isMulti = tabMode === 'multi';
  modeMultiBtn.setAttribute('aria-pressed', String(isMulti));
  modeSingleBtn.setAttribute('aria-pressed', String(!isMulti));
}

let renderedTabBarKey = '';

function renderTabBar() {
  const showBar = tabMode === 'multi' && openTabs.length > 0;
  tabBarEl.classList.toggle('hidden', !showBar);
  if (!showBar) {
    tabStripEl.textContent = '';
    renderedTabBarKey = '';
    return;
  }

  tabDomStatusEl.textContent = `DOM保持: ${openTabs.length}件`;
  closeAllTabsBtn.classList.toggle('hidden', openTabs.length === 0);

  const key = JSON.stringify(openTabs.map((tab) => [tab.id, tab.path, tab.isDirty]));
  if (renderedTabBarKey === key) {
    for (const item of tabStripEl.querySelectorAll('.tab-item')) {
      const active = item.getAttribute('data-tab-id') === activeTabId;
      if (item.classList.contains('is-active') === active) continue;
      item.classList.toggle('is-active', active);
      const selectBtn = item.querySelector('.tab-select-btn');
      if (active) {
        selectBtn.setAttribute('aria-current', 'true');
        requestAnimationFrame(() => {
          if (item.classList.contains('is-active') && item.isConnected)
            item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
      } else selectBtn.removeAttribute('aria-current');
    }
    return;
  }
  renderedTabBarKey = key;
  const hints = computeTabDisambiguations(openTabs);
  const focused = document.activeElement;
  const focusedTab =
    focused instanceof HTMLElement && tabStripEl.contains(focused) ? focused.closest('.tab-item') : null;
  const focusedId = focusedTab?.getAttribute('data-tab-id');
  const focusedClose = focused?.classList.contains('tab-close-btn');
  tabStripEl.textContent = '';

  let activeTabItemEl = null;

  for (const tab of openTabs) {
    const isActive = tab.id === activeTabId;
    const item = document.createElement('div');
    item.className = `tab-item${isActive ? ' is-active' : ''}`;
    item.dataset.tabId = tab.id;
    item.title = getFullDisplayPath(tab.path);

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'tab-select-btn';
    if (isActive) {
      selectBtn.setAttribute('aria-current', 'true');
    }

    selectBtn.innerHTML = `${getFileIconSvg(tab.ext)}<span class="tab-title"></span>`;
    selectBtn.querySelector('.tab-title').textContent = tab.name;

    const hint = hints.get(tab.id);
    if (hint) {
      const hintSpan = document.createElement('span');
      hintSpan.className = 'tab-disambig';
      hintSpan.textContent = hint;
      selectBtn.appendChild(hintSpan);
    }

    if (tab.isDirty) {
      const dirtySpan = document.createElement('span');
      dirtySpan.className = 'tab-dirty-dot';
      dirtySpan.textContent = '●';
      dirtySpan.title = '未保存の変更があります';
      dirtySpan.setAttribute('aria-hidden', 'true');
      selectBtn.appendChild(dirtySpan);
    }

    selectBtn.addEventListener('click', () => {
      nextSelectionGeneration();
      activateTab(tab.id);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close-btn';
    closeBtn.setAttribute('aria-label', `${tab.name} のタブを閉じる`);
    closeBtn.dataset.tooltip = 'タブを閉じる';
    closeBtn.title = '';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    });

    // Middle-click (auxclick button 1) closes the tab just like VSCode
    item.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    });
    item.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
      }
    });

    item.appendChild(selectBtn);
    item.appendChild(closeBtn);
    tabStripEl.appendChild(item);

    if (isActive) {
      activeTabItemEl = item;
    }
  }

  if (focusedId) {
    const item = [...tabStripEl.querySelectorAll('.tab-item')].find(
      (el) => el.getAttribute('data-tab-id') === focusedId,
    );
    const target = (item || activeTabItemEl)?.querySelector(
      item && focusedClose ? '.tab-close-btn' : '.tab-select-btn',
    );
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }

  if (activeTabItemEl) {
    requestAnimationFrame(() => {
      activeTabItemEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
}

/** @type {WeakMap<HTMLElement, boolean>} */
const syncedPanelActivity = new WeakMap();

function syncPanelsAndEmptyState() {
  const hasTabs = openTabs.length > 0 && activeTabId !== null;
  emptyWrapEl.classList.toggle('hidden', hasTabs);

  for (const tab of openTabs) {
    const isActive = tab.id === activeTabId;
    updateTabSemanticBanner(tab, isActive);
    if (syncedPanelActivity.get(tab.panelEl) === isActive) continue;
    tab.panelEl.classList.toggle('is-inactive', !isActive);
    setTabPanelFocus(tab, isActive);
    syncedPanelActivity.set(tab.panelEl, isActive);
  }

  const activeTab = getActiveTab();
  mobileLabelEl.textContent = activeTab
    ? `${activeTab.name}${activeTab.isDirty ? ' ●' : ''}`
    : workspaceTitle;
}

function syncWorkspaceChrome() {
  renderModeSwitch();
  renderTabBar();
  syncPanelsAndEmptyState();
  renderTree();
}

async function setTabMode(nextMode) {
  if (!['multi', 'single'].includes(nextMode) || tabMode === nextMode) return;
  const epoch = workspaceEpoch;
  const previousMode = tabMode;
  const keep = getActiveTab();
  const previousTabs = [...openTabs];
  if (nextMode === 'single') {
    const discarded = previousTabs.filter((tab) => tab !== keep);
    if (
      !(await confirmDiscard(
        discarded,
        '別タブに未保存の変更があります。破棄してシングルモードに切り替えますか？',
        '破棄して切替',
        () =>
          epoch === workspaceEpoch &&
          tabMode === previousMode &&
          getActiveTab() === keep &&
          previousTabs.length === openTabs.length &&
          previousTabs.every((tab, i) => tab === openTabs[i]),
      ))
    )
      return;
    if (discarded.some((tab) => tab.isSaving)) return;
    for (const tab of discarded) revokeTabResources(tab);
    openTabs = keep ? [keep] : [];
    activeTabId = keep?.id || null;
  }
  invalidatePendingOpens();
  if (keep) keep.scrollTop = mainScrollEl.scrollTop;
  tabMode = nextMode;
  saveTabMode(tabMode);
  syncWorkspaceChrome();
  buildTocAndScrollSpy(getActiveTab());
}

/** @param {{targetHash?: string, preserveScroll?: boolean}} options */
function activateTab(tabId, options = {}) {
  const { targetHash = '', preserveScroll = true } = options;
  const nextTab = openTabs.find((t) => t.id === tabId);
  if (!nextTab) return;

  const prevTab = getActiveTab();
  if (prevTab && (prevTab.id !== nextTab.id || preserveScroll)) {
    prevTab.scrollTop = mainScrollEl.scrollTop;
  }

  activeTabId = nextTab.id;
  nextTab.lastActiveTick = ++mruCounter;
  expandParentDirs(nextTab.path);

  clearToc();
  hideNotice();
  syncWorkspaceChrome();
  buildTocAndScrollSpy(nextTab);
  if (nextTab.previewSuppressed && retainedTabBytes() <= MAX_TAB_BYTES) {
    renderEditableTabView(nextTab)
      .then((rendered) => {
        if (rendered && !nextTab.disposed && getActiveTab() === nextTab) {
          setTabPanelFocus(nextTab, true);
          buildTocAndScrollSpy(nextTab);
        }
      })
      .catch((err) => showNotice(`プレビューを更新できません: ${err.message}`));
  }

  if (targetHash) {
    const targetEl = findHeadingByHash(nextTab, targetHash);
    if (targetEl && !nextTab.isEditing) {
      scrollMainToElement(targetEl, false);
      return;
    }
  }

  if (preserveScroll) {
    mainScrollEl.scrollTop = nextTab.scrollTop || 0;
  } else {
    nextTab.scrollTop = 0;
    mainScrollEl.scrollTop = 0;
  }
}

async function closeTab(tabId) {
  const idx = openTabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;

  const closingTab = openTabs[idx];
  if (
    !(await confirmDiscard(
      [closingTab],
      `「${closingTab.name}」には未保存の変更があります。保存せずに閉じますか？`,
      '保存せず閉じる',
      () => !closingTab.disposed,
    ))
  )
    return;
  if (closingTab.isSaving || closingTab.disposed) return;

  const currentIdx = openTabs.findIndex((t) => t.id === tabId);
  if (currentIdx === -1) return;

  const wasActive = closingTab.id === activeTabId;

  if (!wasActive) {
    const currentActive = getActiveTab();
    if (currentActive) {
      currentActive.scrollTop = mainScrollEl.scrollTop;
    }
  }

  openTabs.splice(currentIdx, 1);
  revokeTabResources(closingTab);

  if (openTabs.length === 0) {
    activeTabId = null;
    clearToc();
    syncWorkspaceChrome();
    mainScrollEl.scrollTop = 0;
    return;
  }

  if (wasActive) {
    let bestTab = openTabs[Math.min(currentIdx, openTabs.length - 1)];
    for (const candidate of openTabs) {
      if ((candidate.lastActiveTick || 0) > (bestTab.lastActiveTick || 0)) {
        bestTab = candidate;
      }
    }
    activeTabId = bestTab.id;
    bestTab.lastActiveTick = ++mruCounter;
    expandParentDirs(bestTab.path);
    clearToc();
    syncWorkspaceChrome();
    buildTocAndScrollSpy(bestTab);
    mainScrollEl.scrollTop = bestTab.scrollTop || 0;
  } else {
    syncWorkspaceChrome();
  }
}

async function closeAllTabs() {
  const previousTabs = [...openTabs];
  const generation = openGeneration;
  if (
    !(await confirmDiscard(
      previousTabs,
      '未保存の変更があるタブが含まれています。すべてのタブを閉じますか？',
      'すべて閉じる',
      () =>
        generation === openGeneration &&
        previousTabs.length === openTabs.length &&
        previousTabs.every((tab, i) => tab === openTabs[i]),
    ))
  )
    return;
  if (hasSavingTabs()) return;
  closeAllTabsInternal();
  hideNotice();
  syncWorkspaceChrome();
  mainScrollEl.scrollTop = 0;
}

function clearToc() {
  tocGeneration++;
  if (cleanupScrollSpy) {
    cleanupScrollSpy();
    cleanupScrollSpy = null;
  }
  tocRailEl.classList.remove('has-toc');
  tocStickyEl.textContent = '';
}

function scrollMainToElement(el, smooth = true) {
  if (!el) return;
  const scrollerTop = mainScrollEl.getBoundingClientRect().top;
  const targetTop = el.getBoundingClientRect().top;
  const dest = mainScrollEl.scrollTop + (targetTop - scrollerTop) - 24;
  mainScrollEl.scrollTo({
    top: Math.max(0, dest),
    behavior: smooth ? 'smooth' : 'auto',
  });
}

function findHeadingByHash(tab, rawHash) {
  if (!tab || !tab.renderedWrapEl || !rawHash) return null;
  let decoded = rawHash;
  try {
    decoded = decodeURIComponent(rawHash);
  } catch (_) {}

  const container = tab.renderedWrapEl;
  let target =
    container.querySelector(`#${cssEscape(`${tab.id}-${decoded}`)}`) ||
    container.querySelector(`#${cssEscape(decoded)}`);
  if (!target) {
    const slug = slugifyBase(decoded, 0);
    target =
      container.querySelector(`#${cssEscape(`${tab.id}-${slug}`)}`) ||
      container.querySelector(`[data-heading-slug="${cssEscape(slug)}"]`);
  }
  return target;
}

/** Use marked's own top-level heading tokens to locate source offsets. */
function getEditableHeadings(tab, text) {
  if (tab.editableHeadingCache?.text === text) return tab.editableHeadingCache.headings;
  const { body } = parseFrontmatter(text);
  const headings = [];
  let offset = 0;
  for (const token of window.marked?.lexer(body, { gfm: true }) || []) {
    const index = body.indexOf(token.raw, offset);
    if (index < 0) break;
    if (token.type === 'heading' && token.depth <= 4) {
      headings.push({ text: token.text, level: token.depth, offset: text.length - body.length + index });
      if (headings.length > MAX_TOC_HEADINGS) break;
    }
    offset = index + token.raw.length;
  }
  tab.editableHeadingCache = { text, headings };
  return headings;
}

function jumpTextareaToOffset(tab, offset) {
  const ta = tab.textareaEl;
  if (!ta) return;
  ta.focus();
  ta.setSelectionRange(offset, offset);
  const beforeLines = ta.value.slice(0, offset).split('\n').length - 1;
  ta.scrollTop = Math.max(0, beforeLines * 23.2 - 48);
}

async function buildTocAndScrollSpy(tab) {
  clearToc();
  if (!tab || tab.previewSuppressed || (!tab.isEditing && tab.previewText === undefined)) return;
  const generation = tocGeneration;
  const isCurrent = () => generation === tocGeneration && !tab.disposed && tab.id === activeTabId;

  if (tab.isEditing && tab.kind === 'markdown') {
    if (!tab.headings?.length) return;
    let sourceHeadings;
    try {
      sourceHeadings = getEditableHeadings(tab, tab.draftText);
    } catch (_) {
      return;
    }
    if (!sourceHeadings.length) return;
    const label = document.createElement('p');
    label.className = 'toc-heading';
    label.textContent =
      sourceHeadings.length > MAX_TOC_HEADINGS ? '目次（本文・先頭1,000件）' : '目次（本文の見出し）';
    const list = document.createElement('ul');
    list.className = 'toc-list';
    const visibleHeadings = sourceHeadings.slice(0, MAX_TOC_HEADINGS);
    for (let i = 0; i < visibleHeadings.length; i++) {
      const heading = visibleHeadings[i];
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `toc-btn level-${heading.level}`;
      btn.textContent = heading.text;
      btn.addEventListener('click', () => jumpTextareaToOffset(tab, heading.offset));
      li.appendChild(btn);
      list.appendChild(li);
      if ((i + 1) % 128 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
      }
    }
    if (!isCurrent()) return;
    tocStickyEl.append(label, list);
    tocRailEl.classList.add('has-toc');
    return;
  }

  const headings = (tab.headings || []).slice(0, MAX_TOC_HEADINGS);
  if (headings.length === 0) return;

  const headingLabel = document.createElement('p');
  headingLabel.className = 'toc-heading';
  headingLabel.textContent = tab.headings.length > MAX_TOC_HEADINGS ? '目次（先頭1,000件）' : '目次';

  const ul = document.createElement('ul');
  ul.className = 'toc-list';
  const buttons = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    const level = Number(h.tagName.slice(1));
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `toc-btn level-${level}`;
    btn.dataset.targetId = h.id;
    btn.textContent = (h.textContent || '').trim();
    btn.addEventListener('click', () => {
      scrollMainToElement(h, true);
      setActiveId(h.id);
    });
    li.appendChild(btn);
    ul.appendChild(li);
    buttons.push(btn);
    if ((i + 1) % 128 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return;
    }
  }
  if (!isCurrent()) return;
  tocStickyEl.append(headingLabel, ul);
  tocRailEl.classList.add('has-toc');

  const buttonsById = new Map(buttons.map((btn) => [btn.dataset.targetId, btn]));
  let activeButton = null;
  const setActiveId = (activeId) => {
    const next = buttonsById.get(activeId);
    if (activeButton === next) return;
    activeButton?.classList.remove('is-active');
    next?.classList.add('is-active');
    activeButton = next;
  };

  let scrollFrame = 0;
  let positions = null;
  let positionsBuilding = false;
  let positionsVersion = 0;
  const buildPositions = async () => {
    if (positionsBuilding || !isCurrent()) return;
    positionsBuilding = true;
    const version = positionsVersion;
    const next = [];
    const scrollerTop = mainScrollEl.getBoundingClientRect().top;
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      const rect = h.getBoundingClientRect();
      if (rect.width || rect.height) {
        next.push({ id: h.id, top: rect.top - scrollerTop + mainScrollEl.scrollTop });
      }
      if ((i + 1) % 128 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent() || version !== positionsVersion) {
          positionsBuilding = false;
          if (isCurrent()) onScroll();
          return;
        }
      }
    }
    if (!isCurrent() || version !== positionsVersion) {
      positionsBuilding = false;
      if (isCurrent()) onScroll();
      return;
    }
    next.sort((a, b) => a.top - b.top);
    positions = next;
    positionsBuilding = false;
    onScroll();
  };
  const onScroll = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!isCurrent()) return;
      const scrollTop = mainScrollEl.scrollTop;
      if (!positions) {
        if (!positionsBuilding) void buildPositions();
        return;
      }
      if (scrollTop < 24 || !positions.length) {
        setActiveId(positions[0]?.id || headings[0].id);
        return;
      }
      let low = 0;
      let high = positions.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (positions[mid].top <= scrollTop + 96) low = mid + 1;
        else high = mid;
      }
      setActiveId(positions[Math.max(0, low - 1)].id);
    });
  };
  const invalidate = () => {
    positionsVersion++;
    positions = null;
    onScroll();
  };
  const resizeObserver = new ResizeObserver(invalidate);
  resizeObserver.observe(mainScrollEl);
  resizeObserver.observe(tab.panelEl);
  tab.panelEl.addEventListener('load', invalidate, true);
  tab.panelEl.addEventListener('toggle', invalidate, true);
  mainScrollEl.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  cleanupScrollSpy = () => {
    positionsVersion++;
    positionsBuilding = false;
    resizeObserver.disconnect();
    tab.panelEl.removeEventListener('load', invalidate, true);
    tab.panelEl.removeEventListener('toggle', invalidate, true);
    mainScrollEl.removeEventListener('scroll', onScroll);
    cancelAnimationFrame(scrollFrame);
  };
}
async function attachMarkdownImage(tab, entry, img, src, isCurrent) {
  if (!isCurrent()) return;
  if (!src || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) {
    img.replaceWith(document.createTextNode(`[外部画像は読み込みません: ${img.alt || '画像'}]`));
    return;
  }
  const resolved = resolveWorkspacePath(entry.path, src);
  if (!resolved) {
    img.replaceWith(document.createTextNode(`[画像が見つかりません: ${img.alt || src}]`));
    return;
  }
  const imgEntry = workspaceFiles.get(resolved.path);
  const mime = imgEntry && IMAGE_MIMES[imgEntry.ext];
  if (!imgEntry || !mime) {
    img.replaceWith(document.createTextNode(`[非対応の画像: ${img.alt || src}]`));
    return;
  }
  let hasLoadSlot = false;
  try {
    if (imgEntry.size != null) assertSize(imgEntry.size, MAX_FILE_BYTES, '画像サイズ');
    if (tab.blobUrls.has(imgEntry.path)) {
      const url = tab.blobUrls.get(imgEntry.path);
      const retained = openTabs.filter((t) => t !== tab).reduce((sum, t) => sum + tabRetainedBytes(t), 0);
      if (retained + tabRetainedBytes(tab) > MAX_TAB_BYTES) {
        // All occurrences share the same URL and reservation.
        for (const candidate of tab.panelEl.querySelectorAll('img')) {
          if (candidate.getAttribute('src') === url)
            candidate.replaceWith(
              document.createTextNode(
                `[画像を表示できません: ${candidate.alt || imgEntry.path} (タブ合計サイズ上限)]`,
              ),
            );
        }
        releaseTabImage(tab, imgEntry.path, url);
        throw new Error('タブ合計サイズが上限を超えています。');
      }
      attachTabImage(tab, img, imgEntry.path, url);
      return;
    }
    const imageSignal = tab.pendingOpen ? tab.workspaceSignal : tab.renderController?.signal;
    // Deferred images share the same concurrency limit as tab creation.
    while (activeLoads >= MAX_PENDING_LOADS) {
      await waitForLoadCapacity(() => activeLoads < MAX_PENDING_LOADS, imageSignal);
      if (!isCurrent()) return;
    }
    if (!isCurrent()) return;
    activeLoads++;
    hasLoadSlot = true;
    const file = imgEntry.fileHandle ? await imgEntry.fileHandle.getFile() : null;
    if (!isCurrent()) return;
    const reservation = file?.size ?? imgEntry.size ?? MAX_FILE_BYTES;
    assertSize(reservation, MAX_FILE_BYTES, '画像サイズ');
    // Markdown images are hydrated only after the initial file reservation has been returned.
    while (pendingReadBytes + reservation > MAX_TAB_BYTES) {
      await waitForLoadCapacity(() => pendingReadBytes + reservation <= MAX_TAB_BYTES, imageSignal);
      if (!isCurrent()) return;
    }
    if (!isCurrent()) return;
    assertSize(pendingReadBytes + reservation, MAX_TAB_BYTES, '同時読み込みサイズ');
    pendingReadBytes += reservation;
    let imgBytes;
    try {
      imgBytes = file ? await readFileBytes(file, imageSignal) : await imgEntry.loadBytes(imageSignal);
    } finally {
      pendingReadBytes -= reservation;
      notifyLoadCapacity();
    }
    if (!isCurrent()) return;
    assertSize(imgBytes.byteLength, MAX_FILE_BYTES, '画像サイズ');
    const previous = tab.imageBytes || 0;
    assertSize(previous + imgBytes.byteLength, MAX_FILE_BYTES, 'タブ内画像合計');
    const retained = openTabs.filter((t) => t !== tab).reduce((sum, t) => sum + tabRetainedBytes(t), 0);
    assertSize(retained + tabRetainedBytes(tab) + imgBytes.byteLength, MAX_TAB_BYTES, 'タブ合計サイズ');
    const url = getTabBlobUrl(tab, imgEntry.path, imgBytes, mime, imgEntry.ext);
    tab.imageBytes = previous + imgBytes.byteLength;
    if (!imageByteReservations.has(tab)) imageByteReservations.set(tab, new Map());
    imageByteReservations.get(tab).set(imgEntry.path, imgBytes.byteLength);
    attachTabImage(tab, img, imgEntry.path, url);
  } catch (err) {
    if (isCurrent() && img.parentNode)
      img.replaceWith(document.createTextNode(`[画像を表示できません: ${img.alt || src} (${err.message})]`));
  } finally {
    if (hasLoadSlot) {
      activeLoads--;
      notifyLoadCapacity();
    }
  }
}

async function renderMarkdownBodyInto(tab, entry, text, container, isCurrent, previousText = undefined) {
  // Retain the previous preview while preparing its replacement, subject to the same DOM budget.
  const reservation = { disposed: false };
  const reserve = (count) => {
    if (reservePreviewElements(reservation, count)) return true;
    if (container.childNodes.length) {
      // The old detailed DOM can be released without leaving the document empty.
      const source = previousText ?? text;
      const note = document.createElement('p');
      note.className = 'subtle-note';
      note.textContent = 'プレビュー更新中のためソースを表示しています。';
      container.replaceChildren(note, buildSourceCodeBlock(source, source.length, '').frag);
      releaseTabImages(tab);
      tab.headings = [];
      releasePreviewElements(tab);
      if (tab.id === activeTabId) clearToc();
      return reservePreviewElements(reservation, count);
    }
    return false;
  };
  let mountedImages = [];
  try {
    if (text.length >= 65536) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return;
    }
    const frag = document.createDocumentFragment();

    const { fields, body, error } = parseFrontmatter(text);
    if (error) {
      const note = document.createElement('p');
      note.className = 'subtle-note';
      note.textContent = 'YAMLメタデータを解析できないため原文を表示します。';
      const pre = document.createElement('pre');
      pre.className = 'plain-fallback';
      pre.textContent = error;
      frag.append(note, pre);
    }
    if (fields) {
      const fieldElements =
        2 + fields.reduce((sum, { value }) => sum + 2 + (Array.isArray(value) ? value.length + 1 : 1), 0);
      if (!reserve(fieldElements + frag.querySelectorAll('*').length)) {
        renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
        return;
      }
      frag.appendChild(createFrontmatterElement(fields, entry.path));
    }

    const canSanitizeAndParse =
      typeof window.marked?.parse === 'function' && typeof window.DOMPurify?.sanitize === 'function';

    if (!canSanitizeAndParse) {
      const note = document.createElement('p');
      note.className = 'subtle-note';
      note.textContent = 'Markdownパーサーを読み込めないため、プレーンテキストとして表示しています。';
      const pre = document.createElement('pre');
      pre.className = 'plain-fallback';
      // A plain fallback must not retain a potentially large frontmatter DOM.
      pre.textContent = text;
      releasePreviewElements(tab);
      container.replaceChildren(note, pre);
      tab.headings = [];
      return;
    }

    const rawHtml = window.marked.parse(body, { gfm: true, breaks: true });
    if (text.length >= 65536) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return;
    }
    let tagCount = 0;
    let openingTags = 0;
    let tagScanStart = performance.now();
    for (let pos = rawHtml.indexOf('<'); pos >= 0; pos = rawHtml.indexOf('<', pos + 1)) {
      if (++tagCount > MAX_MARKDOWN_NODES * 2) break;
      if (/[a-zA-Z]/.test(rawHtml[pos + 1] || '')) openingTags++;
      if (tagCount % 4096 === 0 && performance.now() - tagScanStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        tagScanStart = performance.now();
      }
    }
    if (tagCount > MAX_MARKDOWN_NODES * 2 || rawHtml.length > MAX_TEXT_BYTES) {
      const note = document.createElement('p');
      note.textContent = 'Markdownの解析結果が上限を超えたため、ソースを表示します。';
      releasePreviewElements(tab);
      container.replaceChildren(
        note,
        buildSourceCodeBlock(text, new TextEncoder().encode(text).length, '').frag,
      );
      tab.headings = [];
      return;
    }
    // Reserve the estimated DOM before calling the synchronous sanitizer.
    // Reconcile the estimate with the actual number after sanitization.
    if (!reserve(openingTags + frag.querySelectorAll('*').length + 1)) {
      releasePreviewElements(reservation);
      renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
      return;
    }
    let cleanHtml;
    try {
      cleanHtml = window.DOMPurify.sanitize(rawHtml, {
        ALLOWED_TAGS: [
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'p',
          'a',
          'img',
          'ul',
          'ol',
          'li',
          'blockquote',
          'pre',
          'code',
          'em',
          'strong',
          'del',
          's',
          'hr',
          'br',
          'table',
          'thead',
          'tbody',
          'tr',
          'th',
          'td',
          'input',
          'details',
          'summary',
          'div',
          'span',
          'sup',
          'sub',
          'kbd',
        ],
        ALLOWED_ATTR: [
          'href',
          'src',
          'alt',
          'title',
          'class',
          'type',
          'checked',
          'disabled',
          'start',
          'colspan',
          'rowspan',
          'align',
          'open',
        ],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        SANITIZE_NAMED_PROPS: true,
        RETURN_DOM_FRAGMENT: true,
      });
    } finally {
      // The diagnostic list can retain the entire inert parsing document.
      // Sanitization has finished; we do not consume these diagnostics.
      if (Array.isArray(window.DOMPurify.removed)) window.DOMPurify.removed.length = 0;
    }

    const article = document.createElement('div');
    article.className = 'md-body';
    const sanitizedElements = cleanHtml.querySelectorAll('*');
    if (sanitizedElements.length > MAX_MARKDOWN_NODES) {
      const note = document.createElement('p');
      note.textContent = 'Markdownの要素数が上限を超えたため、ソースを表示します。';
      releasePreviewElements(tab);
      container.replaceChildren(
        note,
        buildSourceCodeBlock(text, new TextEncoder().encode(text).length, '').frag,
      );
      tab.headings = [];
      return;
    }
    const sanitizedCount = sanitizedElements.length + frag.querySelectorAll('*').length;
    if (!reserve(sanitizedCount + 1)) {
      releasePreviewElements(reservation);
      renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
      return;
    }
    if (text.length >= 65536) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return;
    }
    const imageSources = new Map();
    let sanitizeWorkStart = performance.now();
    let sanitizedIndex = 0;
    for (const el of sanitizedElements) {
      const language =
        el.localName === 'code'
          ? (el.getAttribute('class') || '').match(/(?:^|\s)language-[\w+-]+(?=\s|$)/)?.[0].trim()
          : null;
      el.removeAttribute('class');
      if (language) el.className = language;
      if (el.localName === 'img') {
        imageSources.set(el, el.getAttribute('src') || '');
        el.removeAttribute('src');
      }
      if (++sanitizedIndex % 256 === 0 && performance.now() - sanitizeWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        sanitizeWorkStart = performance.now();
      }
    }
    article.appendChild(cleanHtml);
    frag.appendChild(article);

    // Reserve the wrapper elements before adding them.
    const tableCount = article.querySelectorAll('table').length;
    let reservedCount = sanitizedCount + 1 + tableCount;
    if (!reserve(reservedCount)) {
      renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
      return;
    }
    // 1. Wrap every <table> in <div class="table-wrap">
    let tableWorkStart = performance.now();
    let tableIndex = 0;
    for (const table of article.querySelectorAll('table')) {
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
      if (++tableIndex % 64 === 0 && performance.now() - tableWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        tableWorkStart = performance.now();
      }
    }

    // 2. Ensure only disabled checkboxes remain among <input> elements
    let inputWorkStart = performance.now();
    let inputIndex = 0;
    for (const input of article.querySelectorAll('input')) {
      if ((input.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
        input.remove();
      } else {
        input.disabled = true;
        input.setAttribute('disabled', '');
      }
      if (++inputIndex % 128 === 0 && performance.now() - inputWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        inputWorkStart = performance.now();
      }
    }

    // 3. Assign tab-scoped duplicate-safe IDs to H1–H4 so open tabs never collide
    const headings = Array.from(
      /** @type {NodeListOf<HTMLElement>} */ (article.querySelectorAll('h1, h2, h3, h4')),
    );
    const usedIds = new Set();
    const nextSuffix = new Map();
    let headingWorkStart = performance.now();
    for (let idx = 0; idx < headings.length; idx++) {
      const h = headings[idx];
      const { id, rawSlug } = slugifyScopedHeading(tab.id, h.textContent, idx, usedIds, nextSuffix);
      h.id = id;
      h.dataset.headingSlug = rawSlug;
      if ((idx + 1) % 256 === 0 && performance.now() - headingWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        headingWorkStart = performance.now();
      }
    }

    // 4. Highlight fenced code blocks & wrap with quiet copy bar
    // Reserve wrappers and highlighting before generating their additional DOM.
    // Include the copy button's SVG icon in the conservative reservation.
    reservedCount += article.querySelectorAll('pre > code').length * 8;
    if (!reserve(reservedCount)) {
      releasePreviewElements(reservation);
      renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
      return;
    }
    let remainingHighlightElements = Math.max(0, availablePreviewElements(reservation) - reservedCount);
    let remainingHighlightChars = MD_CODE_HIGHLIGHT_LIMIT;
    let codeWorkStart = performance.now();
    let codeBlockIndex = 0;
    for (const codeEl of article.querySelectorAll('pre > code')) {
      const preEl = codeEl.parentElement;
      const rawCode = codeEl.textContent || '';
      const match = (codeEl.className || '').match(/language-([\w+-]+)/);
      const rawLang = match ? match[1].toLowerCase() : '';
      const mappedLang = EXT_TO_HLJS[rawLang] || rawLang;

      if (
        window.hljs &&
        mappedLang &&
        window.hljs.getLanguage(mappedLang) &&
        rawCode.length < MD_CODE_HIGHLIGHT_LIMIT &&
        rawCode.length <= remainingHighlightChars &&
        remainingHighlightElements > 0
      ) {
        remainingHighlightChars -= rawCode.length;
        try {
          const html = window.hljs.highlight(rawCode, {
            language: mappedLang,
            ignoreIllegals: true,
          }).value;
          const spans = (html.match(/<span\b/g) || []).length;
          if (spans <= remainingHighlightElements && reserve(reservedCount + spans)) {
            remainingHighlightElements -= spans;
            reservedCount += spans;
            codeEl.innerHTML = html;
          }
        } catch (_) {}
      }
      codeEl.classList.add('hljs');

      const wrap = document.createElement('div');
      wrap.className = 'md-pre-wrap';

      const bar = document.createElement('div');
      bar.className = 'md-pre-bar';

      const langLabel = document.createElement('span');
      langLabel.className = 'md-pre-lang';
      langLabel.textContent = rawLang || 'code';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'md-pre-copy';
      setActionIcon(copyBtn, 'copy', 'コピー');
      copyBtn.addEventListener('click', () => copyText(rawCode, copyBtn));

      bar.appendChild(langLabel);
      bar.appendChild(copyBtn);

      preEl.parentNode.insertBefore(wrap, preEl);
      wrap.appendChild(bar);
      wrap.appendChild(preEl);
      if (++codeBlockIndex % 32 === 0 && performance.now() - codeWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        codeWorkStart = performance.now();
      }
    }

    // 5. Intercept links (external -> _blank, #hash -> scoped smooth scroll, relative -> openFile)
    let linkWorkStart = performance.now();
    let linkIndex = 0;
    for (const a of /** @type {NodeListOf<HTMLAnchorElement>} */ (article.querySelectorAll('a[href]'))) {
      const href = a.getAttribute('href');
      if (++linkIndex % 256 === 0 && performance.now() - linkWorkStart >= 8) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isCurrent()) return;
        linkWorkStart = performance.now();
      }
      if (!href) continue;
      a.removeAttribute('href');
      a.setAttribute('role', 'link');
      a.tabIndex = 0;
      a.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !a.hasAttribute('href')) {
          e.preventDefault();
          a.click();
        }
      });

      if (href.startsWith('#')) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          const target = findHeadingByHash(tab, href.slice(1));
          if (target) scrollMainToElement(target, true);
        });
        continue;
      }

      if (/^(https?:|mailto:|tel:)/i.test(href)) {
        a.href = href;
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.title = href;
        continue;
      }

      const resolved = resolveWorkspacePath(entry.path, href);
      if (resolved) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          openFile(resolved.path, resolved.hash);
        });
      } else {
        a.addEventListener('click', () => showNotice('ワークスペース内でリンク先を解決できません。'));
      }
    }

    if (!reserve(frag.querySelectorAll('*').length)) {
      releasePreviewElements(reservation);
      renderPreviewBudgetFallback(tab, text, computeByteLength(text, tab.eol, tab.hadBom), container);
      return;
    }
    transferPreviewElements(reservation, tab);
    container.replaceChildren(frag);
    mountedImages = [...imageSources.keys()];
    if (tab.id === activeTabId) clearToc();
    if (tab.id !== activeTabId || tab.isEditing) setPanelKeyboardFocusEnabled(container, false);
    tab.headings = headings;

    // Keep existing URLs only for references that still exist in this rendering.
    const referencedPaths = new Set();
    for (const src of imageSources.values()) {
      const resolved = resolveWorkspacePath(entry.path, src);
      if (resolved) referencedPaths.add(resolved.path);
    }
    for (const [path, url] of tab.blobUrls) {
      if (!referencedPaths.has(path)) releaseTabImage(tab, path, url);
    }
    // 6. Resolve local images after the sanitized DOM has been mounted.
    for (const [img, src] of imageSources) {
      if (!isCurrent()) return;
      if (tab.deferImageLoading) {
        const renderSeq = tab.renderSeq;
        tab.pendingImageLoads.push(() =>
          attachMarkdownImage(
            tab,
            entry,
            img,
            src,
            () =>
              !tab.disposed &&
              renderSeq === tab.renderSeq &&
              text === tab.draftText &&
              !tab.renderController?.signal.aborted &&
              tab.epoch === workspaceEpoch &&
              (!tab.pendingOpen || !tab.workspaceSignal?.aborted),
          ),
        );
      } else {
        await attachMarkdownImage(tab, entry, img, src, isCurrent);
      }
    }
  } finally {
    if (!isCurrent()) {
      for (const img of mountedImages) {
        if (container.contains(img) && !img.hasAttribute('src'))
          img.replaceWith(document.createTextNode(`[画像の読み込みを中止: ${img.alt || '画像'}]`));
      }
    }
    releasePreviewElements(reservation);
  }
}

function updateTabByteLength(tab) {
  if (tab.byteLengthText !== tab.draftText) {
    tab.currentByteLength = computeByteLength(tab.draftText, tab.eol, tab.hadBom);
    tab.byteLengthText = tab.draftText;
  }
  return tab.currentByteLength;
}

async function renderEditableTabView(tab) {
  const entry = workspaceFiles.get(tab.path);
  if (!entry || !tab.renderedWrapEl || tab.disposed) return false;
  tab.renderController?.abort();
  tab.renderController = new AbortController();
  tab.pendingImageLoads = [];
  if (!tab.pendingOpen) tab.deferImageLoading = false;
  const seq = ++tab.renderSeq;
  const text = tab.draftText;
  const isCurrent = () =>
    !tab.disposed &&
    seq === tab.renderSeq &&
    !tab.renderController.signal.aborted &&
    text === tab.draftText &&
    tab.epoch === workspaceEpoch &&
    (!tab.pendingOpen ||
      (!tab.workspaceSignal?.aborted &&
        tab.openGeneration === openGeneration &&
        (tab.openMode !== 'single' || tab.selectionGeneration === selectionGeneration)));
  const previousText = tab.previewText;
  tab.previewText = undefined;
  if (tab.id === activeTabId) clearToc();
  if (tab.kind !== 'markdown') {
    tab.headings = [];
    tab.renderedWrapEl.replaceChildren();
    releasePreviewElements(tab);
  }
  tab.previewBudgetFallback = false;
  const byteLen = updateTabByteLength(tab);
  const limit = textSizeLimit(tab.kind);
  const retainedWithoutOwnImages = openTabs.includes(tab) ? retainedTabBytes() - (tab.imageBytes || 0) : 0;
  if (byteLen > limit || retainedWithoutOwnImages > MAX_TAB_BYTES) {
    tab.previewSuppressed = true;
    tab.tabularStats = null;
    releaseTabImages(tab);
    releasePreviewElements(tab);
    tab.renderedWrapEl.textContent = '表示上限を超えています。編集内容は保持されています。';
    tab.headings = [];
    return true;
  }

  tab.previewSuppressed = false;
  try {
    if (tab.kind === 'markdown') {
      await renderMarkdownBodyInto(tab, entry, text, tab.renderedWrapEl, isCurrent, previousText);
    } else if (tab.kind === 'tabular') {
      await renderTabularBodyInto(
        tab,
        entry,
        text,
        byteLen,
        tab.renderedWrapEl,
        () => {
          setTabPreviewFocus(tab, tab.id === activeTabId && !tab.isEditing);
          renderEditableTabHeader(tab);
        },
        isCurrent,
      );
    } else {
      renderSourceBodyInto(tab, entry, text, byteLen, tab.renderedWrapEl);
    }
  } catch (err) {
    if (!isCurrent()) return false;
    releaseTabImages(tab);
    releasePreviewElements(tab);
    tab.headings = [];
    tab.previewBudgetFallback = true;
    const note = document.createElement('p');
    note.className = 'subtle-note';
    note.textContent = `プレビューを更新できません: ${err.message || err.name}。全文ソースを表示します。`;
    tab.renderedWrapEl.replaceChildren(note, buildSourceCodeBlock(text, byteLen, '').frag);
    if (tab.id === activeTabId) showNotice(note.textContent);
  }
  if (!isCurrent()) {
    // Do not release resources belonging to a newer rendering.
    if (!tab.disposed && seq === tab.renderSeq && tab.kind !== 'markdown') {
      releasePreviewElements(tab);
      tab.renderedWrapEl.replaceChildren();
      tab.headings = [];
    }
    return false;
  }
  if (tab.kind === 'markdown' && !tab.renderedWrapEl.querySelector('.md-body')) releaseTabImages(tab);
  tab.previewText = text;
  setTabPreviewFocus(tab, tab.id === activeTabId && !tab.isEditing);
  return true;
}

function syncPanelWidthClasses(tab) {
  if (!tab || !tab.panelEl) return;
  tab.panelEl.classList.toggle('is-editing', Boolean(tab.isEditing));
  tab.panelEl.classList.toggle('is-code', !tab.isEditing && (tab.kind === 'source' || tab.kind === 'image'));
  tab.panelEl.classList.toggle('is-table', !tab.isEditing && tab.kind === 'tabular');
}

function downloadDraft(tab) {
  if (!tab?.editable || tab.disposed) return;
  const bytes = tab.canSave
    ? encodeTextForDisk(tab.draftText, tab.eol, tab.hadBom)
    : new TextEncoder().encode(tab.draftText);
  if (
    new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(tab.draftText)) !==
    tab.draftText
  ) {
    showNotice('UTF-8に正確に変換できない文字があるためダウンロードを中止しました。');
    return;
  }
  downloadBytes(bytes, tab.canSave ? tab.name : `${tab.name}.utf8.txt`);
}

// One bounded result per live tab; no source copy, storage or workspace-wide cache.
const syntaxRecords = new WeakMap();
let syntaxSession = null;
let syntaxCopyPending = false;
const syntaxSettings = new WeakMap();

function getSyntaxSettings(tab) {
  return syntaxSettings.get(tab) || { requested: 'auto', grammar: 'latest' };
}

function syntaxMetadata(tab) {
  return {
    file: getFullDisplayPath(tab.path),
    snapshot: tab.isDirty ? '未保存の下書き' : '読み込み済みの本文',
    encoding: tab.encoding || '不明',
    newline: 'LFに正規化',
    originalBytes: tab.canSave
      ? '読込時の元形式は往復変換可（外部変更未確認）'
      : '元バイト列との一致は未保証',
  };
}

function syntaxReportText(record) {
  const meta = record.metadata;
  return [
    '対象: ' + meta.file,
    '内容: ' + meta.snapshot,
    '文字コード: ' + meta.encoding + ' / ' + meta.newline,
    meta.originalBytes,
    '現在の状態: ' + (record.stale ? 'STALE / 現在の本文は未検証' : record.result.status),
    record.stale ? '以下は過去の検証結果（現在の判定ではありません）:' : '対象は開始時のスナップショット。',
    formatSyntaxEvidence(record.result),
  ].join('\n');
}

function renderTabSyntax(tab) {
  const host = tab.bodyEl.querySelector('.tab-syntax');
  if (!host) return;
  const record = syntaxRecords.get(tab);
  const running =
    syntaxSession?.tab === tab && document.getElementById('syntax-state').dataset.status === 'RUNNING';
  host.hidden = !record && !running;
  if (!record && !running) {
    host.querySelector('summary').textContent = '';
    host.querySelector('pre').textContent = '';
    delete host.dataset.status;
    return;
  }
  const busy = tab.isSaving || tab.isReloading || running;
  const recheck = /** @type {HTMLButtonElement} */ (host.querySelector('.syntax-recheck'));
  const copy = /** @type {HTMLButtonElement} */ (host.querySelector('.syntax-inline-copy'));
  recheck.disabled = Boolean(busy || !supportsSyntax(tab.ext));
  copy.disabled = Boolean(busy || !record);
  host.dataset.status = running ? 'RUNNING' : record.stale ? 'STALE' : record.result.status;
  host.querySelector('summary').textContent =
    '構文検査: ' +
    (running
      ? 'RUNNING — 検査中（現在の判定は未確定）'
      : record.stale
        ? 'STALE — 再検査が必要'
        : record.result.status + (record.result.line ? ' — ' + record.result.line + '行目' : ''));
  host.querySelector('pre').textContent = running
    ? '検査中。完了まで現在の判定は未確定です。'
    : syntaxReportText(record);
  const jump = /** @type {HTMLButtonElement} */ (host.querySelector('.syntax-jump'));
  jump.disabled = Boolean(busy || !record || record.stale || !record.result.line);
  setPanelKeyboardFocusEnabled(host, tab.id === activeTabId);
}

function invalidateTabSyntax(tab) {
  invalidateFormat(tab);
  const lint = lintRecords.get(tab);
  if (lint) lint.stale = true;
  if (lintSession?.tab === tab) lintSession.abort();
  renderTabLint(tab);
  const record = syntaxRecords.get(tab);
  if (record && !record.stale) {
    record.stale = true;
    record.autoResult = null;
    renderTabSyntax(tab);
  }
  if (syntaxSession?.tab === tab) syntaxSession.abort();
}

function jumpToSyntax(tab, record) {
  if (tab.disposed || record.stale || tab.isSaving || tab.isReloading || tab.id !== activeTabId) return;
  const offset = syntaxOffset(
    tab.draftText,
    record.result.line,
    record.result.column,
    record.result.check === 'JavaScript構文',
  );
  if (offset === null) return;
  enterEditMode(tab);
  tab.textareaEl.focus();
  tab.textareaEl.setSelectionRange(offset, Math.min(offset + 1, tab.draftText.length));
  tab.textareaEl.scrollIntoView({ block: 'nearest' });
  const lineHeight = parseFloat(getComputedStyle(tab.textareaEl).lineHeight);
  if (Number.isFinite(lineHeight))
    tab.textareaEl.scrollTop = Math.max(0, (record.result.line - 3) * lineHeight);
  const prefix = tab.draftText
    .slice(0, offset)
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .at(-1);
  const context = document.createElement('canvas').getContext('2d');
  if (context) {
    const style = getComputedStyle(tab.textareaEl);
    context.font = style.fontSize + ' ' + style.fontFamily;
    const tabWidth = context.measureText(' ').width * 2;
    let width = 0;
    for (const [index, part] of prefix.split('\t').entries()) {
      if (index && tabWidth > 0) width = (Math.floor(width / tabWidth) + 1) * tabWidth;
      width += context.measureText(part).width;
    }
    tab.textareaEl.scrollLeft = Math.max(0, width - tab.textareaEl.clientWidth / 2);
  }
}

function resetQualityView(dialog) {
  dialog.querySelector('.quality-body').scrollTop = 0;
  dialog.querySelector('.quality-feedback').textContent = '';
}

// The shared icon feedback is for toolbar buttons, not labelled dialog actions.
function bindQualityCopy(dialog, button, evidence, signal) {
  const feedback = dialog.querySelector('.quality-feedback');
  const current = () => dialog.open && !signal.aborted && button.onclick === write;
  let pending = false;
  const write = async () => {
    if (pending || !current() || button.disabled) return;
    pending = true;
    feedback.textContent = 'コピー中…';
    try {
      const copied = await copyText(JSON.stringify(evidence, null, 2), null, signal);
      if (current()) feedback.textContent = copied ? 'コピーしました。' : 'コピーできませんでした。';
    } finally {
      pending = false;
    }
  };
  button.onclick = write;
  button.disabled = false;
}

function showSyntaxReview(tab, force = false) {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('syntax-dialog'));
  if (
    document.querySelector('dialog[open]') ||
    tab.disposed ||
    tab.isSaving ||
    tab.isReloading ||
    !supportsSyntax(tab.ext)
  )
    return;
  syntaxSession?.cleanup();
  const output = document.getElementById('syntax-report');
  const state = document.getElementById('syntax-state');
  const feedback = document.getElementById('syntax-feedback');
  const copy = /** @type {HTMLButtonElement} */ (document.getElementById('syntax-copy'));
  const json = /** @type {HTMLButtonElement} */ (document.getElementById('syntax-json'));
  const jump = /** @type {HTMLButtonElement} */ (document.getElementById('syntax-jump'));
  const mode = /** @type {HTMLSelectElement} */ (document.getElementById('syntax-mode'));
  const edition = /** @type {HTMLSelectElement} */ (document.getElementById('syntax-edition'));
  const close = document.getElementById('syntax-close');
  const text = tab.draftText;
  const metadata = syntaxMetadata(tab);
  const trigger = /** @type {HTMLElement | null} */ (document.activeElement);
  let runController = new AbortController();
  let invalidated = false;
  let record = syntaxRecords.get(tab);
  const session = {
    tab,
    abort: () => {
      invalidated = true;
      runController.abort();
      mode.disabled = edition.disabled = true;
      state.textContent = 'STALE — 再検査してください。';
      state.dataset.status = 'STALE';
      copy.onclick = json.onclick = jump.onclick = null;
      copy.disabled = json.disabled = jump.disabled = true;
      renderTabSyntax(tab);
    },
    cleanup: () => {
      runController.abort();
      if (syntaxSession !== session) return;
      syntaxSession = null;
      const retained = syntaxRecords.get(tab);
      const selected = getSyntaxSettings(tab);
      if (retained && (retained.grammar !== selected.grammar || retained.requested !== selected.requested)) {
        retained.stale = true;
        retained.autoResult = null;
      }
      output.textContent = state.textContent = feedback.textContent = '';
      copy.onclick = json.onclick = jump.onclick = null;
      copy.disabled = json.disabled = jump.disabled = true;
      mode.onchange = edition.onchange = close.onclick = null;
      mode.disabled = edition.disabled = false;
      renderTabSyntax(tab);
      dialog.onclose = dialog.oncancel = null;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    },
  };
  syntaxSession = session;
  const settings = getSyntaxSettings(tab);
  mode.value = settings.requested;
  edition.value = String(settings.grammar);
  document.getElementById('syntax-mode-label').hidden = tab.ext !== 'js';
  document.getElementById('syntax-edition-label').hidden = !['js', 'mjs', 'cjs', 'gs'].includes(tab.ext);
  const run = async () => {
    if (invalidated) return;
    const bypassCache = force;
    force = false;
    runController.abort();
    const controller = new AbortController();
    runController = controller;
    const current = () => syntaxSession === session && dialog.open && !controller.signal.aborted;
    const requested = mode.value;
    const grammar = edition.value === '2022' ? 2022 : 'latest';
    if (getSyntaxSettings(tab).requested !== requested || getSyntaxSettings(tab).grammar !== grammar)
      invalidateFormat(tab);
    syntaxSettings.set(tab, { requested, grammar });
    copy.disabled = json.disabled = jump.disabled = true;
    copy.onclick = json.onclick = jump.onclick = null;
    resetQualityView(dialog);
    output.textContent = '';
    state.textContent = 'RUNNING — 構文検査中…';
    state.dataset.status = 'RUNNING';
    renderTabSyntax(tab);
    try {
      const cached =
        !bypassCache &&
        record &&
        !record.stale &&
        record.grammar === grammar &&
        record.result.status !== 'ERROR'
          ? record
          : null;
      const automatic = cached?.autoResult?.status !== 'ERROR' ? cached?.autoResult : null;
      let result;
      try {
        result =
          (cached?.requested === requested ? cached.result : null) ||
          (automatic && requested !== 'auto' ? reuseSyntaxMode(automatic, requested) : null) ||
          (automatic && requested === 'auto' ? automatic : null) ||
          (await inspectSyntax(text, tab.ext, requested, controller.signal, grammar));
      } catch (_) {
        if (!current()) return;
        result = {
          status: 'ERROR',
          check: '構文検査',
          code: 'INSPECTION_ERROR',
          message: '検査を完了できませんでした。再試行してください。',
          ...(['js', 'mjs', 'cjs', 'gs'].includes(tab.ext)
            ? {
                mode:
                  tab.ext === 'js'
                    ? requested
                    : tab.ext === 'mjs'
                      ? 'module'
                      : tab.ext === 'cjs'
                        ? 'commonjs'
                        : 'script',
                edition: grammar,
              }
            : {}),
          contentHash: null,
          durationMs: null,
          checkedAt: new Date().toISOString(),
        };
      }
      if (!current()) return;
      const stale = tab.disposed || tab.draftText !== text;
      // The table header is used by replacement checks only; never retain it per tab.
      delete result.table;
      record = {
        metadata,
        result,
        grammar,
        requested,
        stale,
        autoResult: requested === 'auto' && result.status !== 'ERROR' ? result : automatic || null,
      };
      if (!tab.disposed) {
        syntaxRecords.set(tab, record);
      }
      const report = syntaxReportText(record);
      state.textContent = stale ? 'STALE — 再検査してください。' : result.status;
      state.dataset.status = stale ? 'STALE' : result.status;
      renderTabSyntax(tab);
      output.textContent = report;
      const copyReport = async (value) => {
        if (syntaxCopyPending || !current()) return;
        syntaxCopyPending = true;
        const focused = [copy, json].find((button) => button === document.activeElement);
        copy.disabled = json.disabled = true;
        try {
          const copied = await copyText(value, null, controller.signal);
          if (current()) feedback.textContent = copied ? 'コピーしました。' : 'コピーできませんでした。';
        } finally {
          syntaxCopyPending = false;
          if (
            syntaxSession &&
            dialog.open &&
            copy.onclick &&
            !['RUNNING', 'STALE'].includes(state.dataset.status)
          ) {
            copy.disabled = json.disabled = false;
            if (current() && document.activeElement === document.body)
              focused?.focus({ preventScroll: true });
          }
        }
      };
      copy.disabled = json.disabled = syntaxCopyPending || stale;
      copy.onclick = () => copyReport(report);
      json.onclick = () =>
        copyReport(
          JSON.stringify(
            {
              ...metadata,
              freshness: stale ? 'STALE' : 'CURRENT',
              currentStatus: stale ? 'NOT RUN' : result.status,
              result: syntaxEvidence(result),
            },
            null,
            2,
          ),
        );
      jump.disabled = stale || !result.line;
      jump.onclick = () => {
        dialog.close();
        session.cleanup();
        jumpToSyntax(tab, record);
      };
    } catch (_) {
      if (!current()) return;
      state.textContent = 'ERROR — 検査を完了できませんでした。';
      state.dataset.status = 'ERROR';
      copy.onclick = json.onclick = jump.onclick = null;
      copy.disabled = json.disabled = jump.disabled = true;
      syntaxRecords.delete(tab);
      record = null;
      renderTabSyntax(tab);
    }
  };
  mode.onchange = edition.onchange = run;
  close.onclick = () => {
    dialog.close();
    session.cleanup();
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    dialog.close();
    session.cleanup();
  };
  dialog.onclose = () => {
    if (!dialog.open) session.cleanup();
  };
  dialog.showModal();
  void run();
}

// One bounded diagnostic result per live tab; no additional source snapshot is retained.
const lintRecords = new WeakMap();
const lintSettings = new WeakMap();
let lintSession = null;

// Native close events are queued: a reopened dialog must keep its own cleanup listener.
function bindQualityClose(dialog, close, controller, reset) {
  const { signal } = controller;
  const finish = () => {
    controller.abort();
    if (close.onclick !== dismiss) return;
    close.onclick = null;
    reset();
  };
  const dismiss = () => {
    finish();
    dialog.close();
  };
  close.onclick = dismiss;
  dialog.addEventListener('cancel', finish, { signal });
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open || close.onclick !== dismiss) finish();
    },
    { signal },
  );
}

let referenceRun = 0;
function showReferenceReview(tab) {
  if (tab.disposed || tab.isSaving || tab.isReloading || tab.id !== activeTabId) return;
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('reference-dialog'));
  const state = document.getElementById('reference-state');
  const output = document.getElementById('reference-report');
  const copy = /** @type {HTMLButtonElement} */ (document.getElementById('reference-copy'));
  if (dialog.open) return;
  const run = ++referenceRun;
  const controller = new AbortController();
  const paths = workspaceFiles;
  const text = tab.draftText;
  const source = tab.isDirty ? '下書き' : '読み込み済み本文';
  state.textContent = '検査中…';
  output.textContent = '';
  copy.disabled = true;
  copy.onclick = null;
  bindQualityClose(dialog, document.getElementById('reference-close'), controller, () => {
    copy.onclick = null;
    copy.disabled = true;
    output.textContent = '';
  });
  dialog.showModal();
  resetQualityView(dialog);
  void (async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (run !== referenceRun || !dialog.open) return;
    const checkedAt = new Date().toISOString();
    const result = inspectReferences(text, tab.path, tab.ext, paths);
    const contentSha256 = text.length <= MAX_REFERENCE_CHARS ? await syntaxContentHash(text) : null;
    if (run !== referenceRun || !dialog.open) return;
    if (paths !== workspaceFiles || tab.disposed || text !== tab.draftText) {
      state.textContent = 'STALE：対象が変わりました。閉じて再検査してください。';
      return;
    }
    state.textContent = `${result.status}：${result.message}`;
    output.textContent = [
      `${tab.path}（${source}）`,
      result.scope,
      ...result.references.map(
        (item) => `${item.status} ${item.line ? item.line + '行: ' : ''}${item.reference} — ${item.message}`,
      ),
    ].join('\n');
    const evidence = { ...result, references: result.references.map(referenceEvidenceItem) };
    bindQualityCopy(
      dialog,
      copy,
      { path: tab.path, source, contentSha256, checkedAt, result: evidence },
      controller.signal,
    );
  })();
}

function showWorkspaceQualityReview() {
  if (!workspaceFiles.size || document.querySelector('dialog[open]')) return;
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('workspace-quality-dialog'));
  const profile = /** @type {HTMLSelectElement} */ (document.getElementById('workspace-quality-profile'));
  const start = /** @type {HTMLButtonElement} */ (document.getElementById('workspace-quality-start'));
  const copy = /** @type {HTMLButtonElement} */ (document.getElementById('workspace-quality-copy'));
  const close = document.getElementById('workspace-quality-close');
  const state = document.getElementById('workspace-quality-status');
  const output = document.getElementById('workspace-quality-report');
  const files = workspaceFiles;
  const session = new AbortController();
  const signal = AbortSignal.any([session.signal, workspaceContentController.signal]);
  profile.replaceChildren(...lintProfilesFor('js').map((key) => new Option(LINT_PROFILES[key].label, key)));
  profile.value = 'module';
  const reset = () => {
    resetQualityView(dialog);
    state.textContent = '未実行';
    output.textContent = '';
    copy.disabled = true;
    copy.onclick = null;
  };
  reset();
  start.disabled = false;
  profile.disabled = false;
  close.textContent = '閉じる';
  bindQualityClose(dialog, close, session, () => {
    reset();
    start.onclick = null;
    profile.onchange = null;
  });
  profile.onchange = reset;
  signal.addEventListener(
    'abort',
    () => {
      if (session.signal.aborted || !dialog.open) return;
      reset();
      state.textContent = '対象が変わりました。閉じて再検査してください。';
      start.disabled = true;
      profile.disabled = true;
    },
    { once: true },
  );
  start.onclick = async () => {
    if (start.disabled || signal.aborted) return;
    reset();
    start.disabled = true;
    profile.disabled = true;
    close.textContent = '中止して閉じる';
    close.focus({ preventScroll: true });
    try {
      const result = await inspectWorkspace(files, profile.value, signal, (done, total) => {
        if (!signal.aborted && dialog.open && (done % 5 === 0 || done === total))
          state.textContent = `検査中… ${done}/${total}`;
      });
      if (!dialog.open || signal.aborted) return;
      const issues = result.rows.filter((row) =>
        [row.read, row.syntax, row.lint, row.references].some((check) =>
          ['FAIL', 'WARNING', 'ERROR'].includes(check.status),
        ),
      ).length;
      const notRead = result.rows.filter((row) => row.read.status !== 'PASS').length;
      state.textContent = result.eligible
        ? `完了：${result.rows.length}/${result.eligible}件に判定を表示（警告・エラー等 ${issues}件、本文未検査 ${notRead}件、形式対象外 ${result.unsupported}件）`
        : `対応するファイルがありません（対象外 ${result.unsupported}件）`;
      output.textContent = [
        result.source,
        result.scope,
        ...(result.omittedByFileCount ? [`ファイル数上限で未実施：${result.omittedByFileCount}件`] : []),
        ...result.rows.map((row) =>
          row.read.status === 'PASS'
            ? `${row.path} ｜ 構文 ${row.syntax.status} / Lint ${row.lint.status} / 参照 ${row.references.status}`
            : `${row.path} ｜ ${row.read.status}：${row.read.message}`,
        ),
      ].join('\n');
      bindQualityCopy(dialog, copy, result, signal);
    } catch {
      if (!session.signal.aborted && dialog.open)
        state.textContent = signal.aborted
          ? '対象が変わったため中止しました。'
          : '一括検証を完了できませんでした。';
    } finally {
      if (!session.signal.aborted && dialog.open) {
        start.disabled = signal.aborted;
        profile.disabled = signal.aborted;
        close.textContent = '閉じる';
      }
    }
  };
  closeDrawer();
  dialog.showModal();
  resetQualityView(dialog);
}

function lintReportText(record) {
  const meta = record.metadata;
  return [
    '対象: ' + meta.file,
    '内容: ' + meta.snapshot,
    '文字コード: ' + meta.encoding + ' / ' + meta.newline,
    meta.originalBytes,
    '現在の状態: ' + (record.stale ? 'STALE / 現在の本文は未検証' : record.result.status),
    record.stale ? '以下は過去の検証結果（現在の判定ではありません）:' : '対象は開始時のスナップショット。',
    formatLintEvidence(record.result),
  ].join('\n');
}

function tabQualityEvidence(tab) {
  const format = formatStates.get(tab)?.record;
  const syntax = syntaxRecords.get(tab);
  const lint = lintRecords.get(tab);
  return {
    file: getFullDisplayPath(tab.path),
    format: format
      ? {
          ...format.metadata,
          freshness: format.stale ? 'STALE' : 'CURRENT',
          currentStatus: format.stale ? 'NOT RUN' : format.result.status,
          result: format.result,
        }
      : { freshness: 'NOT RUN', currentStatus: 'NOT RUN' },
    syntax: syntax
      ? {
          ...syntax.metadata,
          freshness: syntax.stale ? 'STALE' : 'CURRENT',
          currentStatus: syntax.stale ? 'NOT RUN' : syntax.result.status,
          result: syntaxEvidence(syntax.result),
        }
      : { freshness: 'NOT RUN', currentStatus: 'NOT RUN' },
    lint: lint
      ? {
          ...lint.metadata,
          freshness: lint.stale ? 'STALE' : 'CURRENT',
          currentStatus: lint.stale ? 'NOT RUN' : lint.result.status,
          result: lint.result,
        }
      : { freshness: 'NOT RUN', currentStatus: 'NOT RUN' },
  };
}

function renderTabLint(tab) {
  const host = tab.bodyEl.querySelector('.tab-lint');
  if (!host) return;
  const record = lintRecords.get(tab);
  const running =
    lintSession?.tab === tab && document.getElementById('lint-state').dataset.status === 'RUNNING';
  host.hidden = !record && !running;
  const busy = tab.isSaving || tab.isReloading || running;
  const recheck = /** @type {HTMLButtonElement} */ (host.querySelector('.lint-recheck'));
  const copy = /** @type {HTMLButtonElement} */ (host.querySelector('.lint-inline-copy'));
  recheck.disabled = Boolean(busy || !supportsLint(tab.ext));
  copy.disabled = Boolean(busy || !record);
  if (!record && !running) {
    host.querySelector('summary').textContent = '';
    host.querySelector('pre').textContent = '';
    delete host.dataset.status;
    return;
  }
  host.dataset.status = running ? 'RUNNING' : record.stale ? 'STALE' : record.result.status;
  host.querySelector('summary').textContent =
    'Lint: ' +
    (running
      ? 'RUNNING — 検査中（現在の判定は未確定）'
      : record.stale
        ? 'STALE — 再検査が必要'
        : record.result.status + ' / ' + LINT_PROFILES[record.result.profile].label);
  host.querySelector('pre').textContent = running
    ? '検査中。完了まで現在の判定は未確定です。'
    : lintReportText(record);
  setPanelKeyboardFocusEnabled(host, tab.id === activeTabId);
}

/** @param {TabRecord} tab */
function showLintReview(tab) {
  if (
    tab.disposed ||
    tab.isSaving ||
    tab.isReloading ||
    !supportsLint(tab.ext) ||
    document.querySelector('dialog[open]')
  )
    return;
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('lint-dialog'));
  const profile = /** @type {HTMLSelectElement} */ (document.getElementById('lint-profile'));
  const state = document.getElementById('lint-state');
  const output = document.getElementById('lint-report');
  const copy = /** @type {HTMLButtonElement} */ (document.getElementById('lint-copy'));
  const close = document.getElementById('lint-close');
  const fix = /** @type {HTMLButtonElement} */ (document.getElementById('lint-fix'));
  const trigger = /** @type {HTMLElement | null} */ (document.activeElement);
  const text = tab.draftText;
  const metadata = syntaxMetadata(tab);
  let controller = new AbortController();
  let stale = false;
  document.getElementById('lint-profile-help').hidden = tab.ext !== 'js';
  profile.replaceChildren();
  for (const key of lintProfilesFor(tab.ext)) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = LINT_PROFILES[key].label;
    profile.append(option);
  }
  profile.value = lintSettings.get(tab) || profile.value;
  const session = {
    tab,
    abort() {
      stale = true;
      controller.abort();
      state.textContent = 'STALE — 再検査してください。';
      state.dataset.status = 'STALE';
      output.textContent = '';
      profile.disabled = copy.disabled = fix.disabled = true;
      copy.onclick = fix.onclick = null;
    },
    close() {
      controller.abort();
      if (lintSession !== session) return;
      lintSession = null;
      if (dialog.open) dialog.close();
      profile.onchange = copy.onclick = fix.onclick = close.onclick = dialog.onclose = dialog.oncancel = null;
      profile.disabled = false;
      copy.disabled = fix.disabled = true;
      profile.replaceChildren();
      state.textContent = output.textContent = '';
      delete state.dataset.status;
      renderTabLint(tab);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    },
  };
  lintSession = session;
  const run = async () => {
    if (stale) return;
    controller.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const selected = profile.value;
    const previous = lintRecords.get(tab);
    if (previous && previous.result.profile !== selected) previous.stale = true;
    lintSettings.set(tab, selected);
    const current = () => lintSession === session && dialog.open && !signal.aborted && tab.draftText === text;
    resetQualityView(dialog);
    state.textContent = 'RUNNING — Lint中…';
    state.dataset.status = 'RUNNING';
    output.textContent = '';
    copy.disabled = fix.disabled = true;
    copy.onclick = fix.onclick = null;
    renderTabLint(tab);
    try {
      const result = await inspectLint(text, tab.ext, selected, signal);
      if (!current()) return;
      state.textContent = result.status;
      state.dataset.status = result.status;
      const record = { metadata, result, stale: false };
      lintRecords.set(tab, record);
      output.textContent = lintReportText(record);
      renderTabLint(tab);
      fix.disabled = Boolean(tab.isDirty || !result.candidateFixCount);
      fix.onclick = () => {
        if (!current() || fix.disabled || tab.isDirty) return;
        session.close();
        void fixSavedTab(tab, selected);
      };
      bindQualityCopy(
        dialog,
        copy,
        { ...metadata, freshness: 'CURRENT', currentStatus: result.status, result },
        signal,
      );
    } catch (_) {
      if (current()) {
        state.textContent = 'ERROR — Lintを完了できませんでした。';
        state.dataset.status = 'ERROR';
        lintRecords.delete(tab);
        renderTabLint(tab);
      }
    }
  };
  profile.onchange = run;
  close.onclick = session.close;
  dialog.onclose = () => {
    if (!dialog.open) session.close();
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    session.close();
  };
  dialog.showModal();
  void run();
}

function renderEditableTabHeader(tab) {
  if (!tab || !tab.headerEl) return;
  renderTabSyntax(tab);
  renderTabLint(tab);
  const formatState = formatStates.get(tab);
  if (formatState) formatState.copy.disabled = Boolean(tab.isSaving || tab.isReloading);
  const entry = workspaceFiles.get(tab.path);
  const hasHandle = Boolean(entry && entry.fileHandle && tab.canSave);

  tab.headerEl.textContent = '';

  const leftEl = document.createElement('div');
  leftEl.className = 'file-header-left';

  const pathEl = document.createElement('div');
  pathEl.className = 'file-path';
  pathEl.innerHTML = formatBreadcrumbHtml(tab.path);
  leftEl.appendChild(pathEl);

  if (tab.isDirty) {
    const pill = document.createElement('span');
    pill.className = 'dirty-pill';
    pill.textContent = '未保存';
    leftEl.appendChild(pill);
  }

  const metaEl = document.createElement('div');
  metaEl.className = 'file-header-meta';
  const encodingToken = document.createElement('span');
  encodingToken.className = 'meta-token';
  encodingToken.textContent = `${tab.encoding || 'UTF-8'}${tab.mixedEol ? ' / 混在改行' : ''}${tab.canSave === false ? ' / 上書き不可' : ''}`;
  metaEl.appendChild(encodingToken);
  appendReloadButton(metaEl, tab, entry);
  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'btn-action';
  setActionIcon(importBtn, 'upload', 'ファイルを取り込む', '修正後のファイルを差分確認して取り込む');
  importBtn.disabled = Boolean(tab.isDirty || tab.isSaving || tab.isReloading);
  importBtn.addEventListener('click', () => openReplacementReview(tab));
  metaEl.appendChild(importBtn);
  const validateBtn = document.createElement('button');
  validateBtn.type = 'button';
  validateBtn.className = 'btn-action';
  setActionIcon(validateBtn, 'code', '構文検査', '現在のファイルまたは下書きを実行せず検査する');
  validateBtn.disabled = Boolean(tab.isSaving || tab.isReloading || !supportsSyntax(tab.ext));
  if (!supportsSyntax(tab.ext)) setIconTooltip(validateBtn, 'この拡張子の構文検査には未対応です。');
  validateBtn.addEventListener('click', () => showSyntaxReview(tab));
  metaEl.appendChild(validateBtn);
  if (supportsLint(tab.ext)) {
    const lintBtn = document.createElement('button');
    lintBtn.type = 'button';
    lintBtn.className = 'btn-action';
    setActionIcon(lintBtn, 'lint', 'Lint', '固定ルールで現在の本文を検査する');
    lintBtn.disabled = Boolean(tab.isSaving || tab.isReloading);
    lintBtn.addEventListener('click', () => showLintReview(tab));
    metaEl.appendChild(lintBtn);
  }
  if (supportsReferences(tab.ext)) {
    const refBtn = document.createElement('button');
    refBtn.type = 'button';
    refBtn.className = 'btn-action';
    setActionIcon(refBtn, 'reference', '参照検査', '読み込み済み一覧で静的参照先を確認する');
    refBtn.disabled = Boolean(tab.isSaving || tab.isReloading);
    refBtn.addEventListener('click', () => showReferenceReview(tab));
    metaEl.appendChild(refBtn);
  }
  const formatBtn = document.createElement('button');
  formatBtn.type = 'button';
  formatBtn.className = 'btn-action';
  const formatReason = !supportsFormat(tab.ext)
    ? 'この拡張子の整形には未対応です。'
    : tab.isDirty
      ? '未保存編集を保存または破棄してから整形してください。'
      : tab.savedText.length > MAX_FORMAT_CHARS
        ? '整形入力の64 Ki文字上限を超えています。'
        : 'このタブの設定で整形し、変更候補の差分を確認する';
  setActionIcon(formatBtn, 'format', '整形', formatReason);
  formatBtn.disabled = Boolean(
    tab.isDirty ||
    tab.isSaving ||
    tab.isReloading ||
    !supportsFormat(tab.ext) ||
    tab.savedText.length > MAX_FORMAT_CHARS,
  );
  formatBtn.addEventListener('click', () => formatSavedTab(tab, formatBtn));
  metaEl.appendChild(formatBtn);
  if (!hasHandle || tab.isDirty) {
    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'btn-copy';
    const label = tab.canSave ? 'ダウンロード' : 'UTF-8でダウンロード';
    setActionIcon(downloadBtn, 'download', label, label, !tab.canSave);
    downloadBtn.addEventListener('click', () => downloadDraft(tab));
    metaEl.appendChild(downloadBtn);
  }

  if (!tab.isEditing) {
    if (tab.previewBudgetFallback && tab.kind !== 'tabular') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn-action';
      setActionIcon(retry, 'retry', 'プレビュー再試行');
      retry.addEventListener('click', async () => {
        try {
          const rendered = await renderEditableTabView(tab);
          if (!rendered || tab.disposed) return;
          renderEditableTabHeader(tab);
          if (tab.id === activeTabId) buildTocAndScrollSpy(tab);
        } catch (err) {
          showNotice(`プレビューを更新できません: ${err.message}`);
        }
      });
      metaEl.appendChild(retry);
    }
    // View Mode Header Controls
    if (tab.kind === 'tabular' && tab.tabularStats) {
      const token = document.createElement('span');
      token.className = 'meta-token';
      token.textContent = `${tab.tabularStats.rowCount.toLocaleString()} 行 · ${tab.tabularStats.colCount.toLocaleString()} 列 · ${formatBytes(tab.currentByteLength)}`;
      metaEl.appendChild(token);

      const toggleCsvBtn = document.createElement('button');
      toggleCsvBtn.type = 'button';
      toggleCsvBtn.className = 'btn-action';
      const showTable = tab.csvShowingSource || tab.previewBudgetFallback;
      setActionIcon(toggleCsvBtn, showTable ? 'table' : 'code', showTable ? 'テーブル表示' : 'ソース表示');
      toggleCsvBtn.addEventListener('click', async () => {
        tab.csvShowingSource = !(tab.csvShowingSource || tab.previewBudgetFallback);
        try {
          const rendered = await renderEditableTabView(tab);
          if (rendered && !tab.disposed) renderEditableTabHeader(tab);
        } catch (err) {
          showNotice(`プレビューを更新できません: ${err.message}`);
        }
      });
      metaEl.appendChild(toggleCsvBtn);
    } else if (tab.kind === 'source') {
      const token = document.createElement('span');
      token.className = 'meta-token';
      const lines = tab.sourceLineCount || countLines(tab.draftText);
      token.textContent = `${lines.toLocaleString()} 行 · ${formatBytes(tab.currentByteLength)}`;
      metaEl.appendChild(token);
    } else if (tab.justSaved) {
      const savedToken = document.createElement('span');
      savedToken.className = 'meta-token';
      savedToken.style.color = 'var(--accent)';
      savedToken.textContent = '保存済み';
      metaEl.appendChild(savedToken);
    }

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-action';
    setActionIcon(editBtn, 'edit', '編集', '編集モードに切り替え (Ctrl+E)');
    editBtn.addEventListener('click', () => enterEditMode(tab));
    metaEl.appendChild(editBtn);

    if (tab.isDirty) {
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn-save';
      saveBtn.disabled = Boolean(tab.isSaving || tab.isReloading || !tab.isDirty || !hasHandle);
      setActionIcon(saveBtn, 'save', tab.isSaving ? '保存中...' : '保存', '上書き保存 (Ctrl+S)', true);
      saveBtn.addEventListener('click', () => saveTabToDisk(tab));
      metaEl.appendChild(saveBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-copy';
    setActionIcon(copyBtn, 'copy', 'コピー');
    copyBtn.addEventListener('click', () => copyText(tab.draftText, copyBtn));
    metaEl.appendChild(copyBtn);
  } else {
    // Edit Mode Header Controls
    const statusSpan = document.createElement('span');
    statusSpan.className = 'meta-token';
    if (tab.justSaved) {
      statusSpan.style.color = 'var(--accent)';
      statusSpan.textContent = '保存済み';
    } else if (!hasHandle) {
      statusSpan.textContent = '直接保存不可（閲覧に戻るとプレビュー反映）';
    } else {
      statusSpan.textContent = 'Ctrl+S で上書き保存';
    }
    metaEl.appendChild(statusSpan);

    if (tab.isDirty) {
      const discardBtn = document.createElement('button');
      discardBtn.type = 'button';
      discardBtn.className = 'btn-action-danger';
      setActionIcon(discardBtn, 'discard', '破棄', '未保存の編集を破棄する', true);
      discardBtn.disabled = tab.isSaving;
      discardBtn.addEventListener('click', () => revertTabDraft(tab));
      metaEl.appendChild(discardBtn);
    }

    const copyDraftBtn = document.createElement('button');
    copyDraftBtn.type = 'button';
    copyDraftBtn.className = 'btn-copy';
    setActionIcon(copyDraftBtn, 'copy', 'コピー');
    copyDraftBtn.addEventListener('click', () => copyText(tab.draftText, copyDraftBtn));
    metaEl.appendChild(copyDraftBtn);

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn-action';
    setActionIcon(backBtn, 'eye', '閲覧に戻る', '閲覧表示に戻る (Ctrl+E)');
    backBtn.addEventListener('click', () => exitEditMode(tab));
    metaEl.appendChild(backBtn);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn-save';
    saveBtn.disabled = Boolean(tab.isSaving || tab.isReloading || !tab.isDirty || !hasHandle);
    setActionIcon(saveBtn, 'save', tab.isSaving ? '保存中...' : '保存', '上書き保存 (Ctrl+S)', true);
    saveBtn.addEventListener('click', () => saveTabToDisk(tab));
    metaEl.appendChild(saveBtn);
  }

  tab.headerEl.appendChild(leftEl);
  tab.headerEl.appendChild(metaEl);
  if (tab.id !== activeTabId) setPanelKeyboardFocusEnabled(tab.headerEl, false);
}

function attachTextareaEditorShortcuts(textarea, ext, onModified) {
  const indentUnit = ext === 'tsv' || ext === 'makefile' ? '\t' : '  ';

  let leaveOnTab = false;
  textarea.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      leaveOnTab = true;
      return;
    }
    if (leaveOnTab) {
      leaveOnTab = false;
      if (e.key === 'Tab') return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const val = textarea.value;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;

      if (start === end && !e.shiftKey) {
        textarea.setRangeText(indentUnit, start, end, 'end');
        onModified();
        return;
      }

      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const nextNewline = val.indexOf('\n', end);
      const lineEnd = nextNewline === -1 ? val.length : nextNewline;
      const block = val.slice(lineStart, lineEnd);
      const lines = block.split('\n');

      let deltaFirst = 0;
      let deltaTotal = 0;
      const transformed = lines.map((line, idx) => {
        if (!e.shiftKey) {
          if (idx === 0) deltaFirst = indentUnit.length;
          deltaTotal += indentUnit.length;
          return indentUnit + line;
        }
        if (line.startsWith(indentUnit)) {
          if (idx === 0) deltaFirst = -indentUnit.length;
          deltaTotal -= indentUnit.length;
          return line.slice(indentUnit.length);
        }
        if (line.startsWith('\t')) {
          if (idx === 0) deltaFirst = -1;
          deltaTotal -= 1;
          return line.slice(1);
        }
        if (line.startsWith(' ')) {
          if (idx === 0) deltaFirst = -1;
          deltaTotal -= 1;
          return line.slice(1);
        }
        return line;
      });

      textarea.setRangeText(transformed.join('\n'), lineStart, lineEnd, 'preserve');
      const nextStart = Math.max(lineStart, start + deltaFirst);
      const nextEnd = Math.max(nextStart, end + deltaTotal);
      textarea.setSelectionRange(nextStart, nextEnd);
      onModified();
      return;
    }

    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const val = textarea.value;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const currentLineBeforeCursor = val.slice(lineStart, start);
      const leadingMatch = currentLineBeforeCursor.match(/^[ \t]+/);
      if (leadingMatch) {
        e.preventDefault();
        const insertion = '\n' + leadingMatch[0];
        textarea.setRangeText(insertion, start, end, 'end');
        onModified();
      }
    }
  });
}

function scheduleLiveDomMirrorUpdate(tab) {
  if (tab.mirrorTimer) clearTimeout(tab.mirrorTimer);
  tab.mirrorTimer = setTimeout(async () => {
    tab.mirrorTimer = null;
    if (tab.disposed) return;
    let rendered = false;
    try {
      rendered = await renderEditableTabView(tab);
      if (!rendered || tab.disposed) return;
      setTabPanelFocus(tab, tab.id === activeTabId);
    } catch (err) {
      if (!tab.disposed) showNotice(`プレビューを更新できません: ${err.message}`);
    }
    if (rendered && !tab.disposed && tab.id === activeTabId && tab.kind === 'markdown')
      buildTocAndScrollSpy(tab);
  }, 400);
}

function ensureEditorTextareaMounted(tab) {
  if (tab.textareaEl) return;

  const ta = document.createElement('textarea');
  ta.className = 'editor-textarea';
  ta.spellcheck = false;
  if (supportsSyntax(tab.ext)) ta.wrap = 'off';
  ta.maxLength = MAX_TEXT_BYTES;
  ta.setAttribute('aria-label', `${tab.name} のエディタ（Escを押してからTabで移動）`);
  ta.value = tab.draftText;

  const handleEditChange = () => {
    if (tab.draftText === ta.value) return;
    tab.draftText = ta.value;
    invalidateTabSyntax(tab);
    tab.renderController?.abort();
    tab.editableHeadingCache = null;
    if (tab.id === activeTabId) clearToc();
    const nextDirty = tab.draftText !== tab.savedText;
    const dirtyChanged = nextDirty !== tab.isDirty;
    tab.isDirty = nextDirty;
    tab.justSaved = false;

    if (dirtyChanged) {
      updateTabSemanticBanner(tab, tab.id === activeTabId);
      renderEditableTabHeader(tab);
      renderTabBar();
      renderTree();
    }
    if (editExceedsTabBudget()) {
      showNotice('タブ合計サイズが上限を超えました。編集内容は保持され、プレビュー更新を制限します。');
    }
    scheduleLiveDomMirrorUpdate(tab);
  };

  ta.addEventListener('input', handleEditChange);
  attachTextareaEditorShortcuts(ta, tab.ext, handleEditChange);

  tab.textareaEl = ta;
  tab.editorWrapEl.appendChild(ta);
}

function enterEditMode(tab) {
  if (!tab || !tab.editable || tab.isEditing) return;
  ensureEditorTextareaMounted(tab);
  tab.textareaEl.value = tab.draftText;
  tab.isEditing = true;

  // Visually clip renderedWrapEl while aria-hiding it so Gemini/innerText keeps rendered context without a11y duplication
  tab.renderedWrapEl.classList.add('is-mirror');
  tab.renderedWrapEl.setAttribute('aria-hidden', 'true');
  setTabPreviewFocus(tab, false);
  tab.editorWrapEl.classList.remove('hidden');

  syncPanelWidthClasses(tab);
  renderEditableTabHeader(tab);
  if (tab.id === activeTabId) {
    buildTocAndScrollSpy(tab);
    requestAnimationFrame(() => {
      if (!tab.disposed && tab.id === activeTabId && tab.isEditing) tab.textareaEl.focus();
    });
  }
}

async function exitEditMode(tab) {
  if (!tab || !tab.editable || !tab.isEditing) return;
  if (tab.mirrorTimer) {
    clearTimeout(tab.mirrorTimer);
    tab.mirrorTimer = null;
  }
  if (tab.textareaEl) {
    if (tab.draftText !== tab.textareaEl.value) invalidateTabSyntax(tab);
    tab.draftText = tab.textareaEl.value;
    tab.editableHeadingCache = null;
  }
  tab.isEditing = false;
  tab.editorWrapEl.classList.add('hidden');
  tab.renderedWrapEl.classList.remove('is-mirror');
  tab.renderedWrapEl.removeAttribute('aria-hidden');
  setTabPreviewFocus(tab, tab.id === activeTabId);
  syncPanelWidthClasses(tab);
  renderEditableTabHeader(tab);
  setTabPanelFocus(tab, tab.id === activeTabId);

  let rendered = true;
  try {
    if (
      tab.previewText !== tab.draftText ||
      tab.renderController?.signal.aborted ||
      tab.previewSuppressed ||
      tab.previewBudgetFallback ||
      retainedTabBytes() > MAX_TAB_BYTES
    )
      rendered = await renderEditableTabView(tab);
  } catch (err) {
    rendered = false;
    showNotice(`プレビュー更新に失敗しました: ${err.message}`);
  }
  if (tab.disposed) return;
  syncPanelWidthClasses(tab);
  renderEditableTabHeader(tab);
  setTabPanelFocus(tab, tab.id === activeTabId);
  if (rendered && tab.id === activeTabId) {
    buildTocAndScrollSpy(tab);
  }
}

async function revertTabDraft(tab) {
  if (!tab || !tab.isDirty || tab.isSaving) return;
  const before = tab.draftText;
  const ok = await requestInlineConfirm(
    `「${tab.name}」の未保存の変更を破棄して元の内容に戻しますか？`,
    '変更を破棄',
  );
  if (!ok || tab.disposed || tab.isSaving || tab.draftText !== before) return;

  if (tab.mirrorTimer) {
    clearTimeout(tab.mirrorTimer);
    tab.mirrorTimer = null;
  }
  invalidateTabSyntax(tab);
  tab.draftText = tab.savedText;
  tab.editableHeadingCache = null;
  tab.isDirty = false;
  tab.justSaved = false;
  if (tab.textareaEl) {
    tab.textareaEl.value = tab.savedText;
  }
  updateTabSemanticBanner(tab, tab.id === activeTabId);
  renderEditableTabHeader(tab);
  renderTabBar();
  renderTree();

  let rendered = false;
  try {
    rendered = await renderEditableTabView(tab);
  } catch (err) {
    showNotice(`プレビュー更新に失敗しました: ${err.message}`);
  }
  if (!rendered || tab.disposed) return;
  setTabPanelFocus(tab, tab.id === activeTabId);
  updateTabSemanticBanner(tab, tab.id === activeTabId);
  renderEditableTabHeader(tab);
  renderTabBar();
  renderTree();
  if (tab.id === activeTabId) {
    buildTocAndScrollSpy(tab);
  }
}

// One check per tab. Keep settings and input evidence, never a duplicate source or candidate.
const formatStates = new WeakMap();
let formatPending = false;

function invalidateFormat(tab) {
  const state = formatStates.get(tab);
  if (!state) return;
  state.generation++;
  if (!state.record || state.record.stale) return;
  state.record.stale = true;
  state.summary.textContent = '整形設定・証跡：再検査が必要';
}

function mountFormatSettings(tab) {
  const host = document.createElement('details');
  host.className = 'tab-format';
  host.innerHTML = `
    <summary>整形設定・証跡</summary>
    <div class="replacement-controls">
      <label>インデント <select><option value="2">2スペース</option><option value="4">4スペース</option></select></label>
      <label>折り返しの目安 <select><option>80</option><option selected>110</option><option>120</option></select></label>
      <button type="button" class="btn-open-folder">検証証跡をJSONでコピー</button>
    </div>
    <p>このタブのみ。「整形」で読み込み済みの本文を検査します。要整形は構文エラーではありません。</p>`;
  const [indent, width] = host.querySelectorAll('select');
  const state = {
    summary: host.querySelector('summary'),
    copy: host.querySelector('button'),
    style: { tabWidth: Number(indent.value), printWidth: Number(width.value) },
    generation: 0,
    record: null,
  };
  formatStates.set(tab, state);
  host.addEventListener('change', () => {
    state.style = { tabWidth: Number(indent.value), printWidth: Number(width.value) };
    invalidateFormat(tab);
  });
  state.copy.addEventListener('click', () => {
    if (!state.copy.disabled && !tab.disposed && tab.id === activeTabId)
      void copyText(JSON.stringify(tabQualityEvidence(tab), null, 2), null);
  });
  tab.bodyEl.appendChild(host);
}

/** @param {TabRecord} tab @param {HTMLButtonElement} [control] */
async function formatSavedTab(tab, control) {
  if (
    !tab?.editable ||
    tab.disposed ||
    tab.isDirty ||
    tab.isSaving ||
    tab.isReloading ||
    tab.id !== activeTabId ||
    !supportsFormat(tab.ext) ||
    document.querySelector('dialog[open]')
  )
    return;
  if (formatPending) {
    showNotice('整形処理中です。完了後に再試行してください。');
    return;
  }
  const epoch = workspaceEpoch;
  const text = tab.savedText;
  const bytes = tab.savedBytes;
  const settings = getSyntaxSettings(tab);
  const state = formatStates.get(tab);
  const { generation, style } = state;
  formatPending = true;
  if (control) control.disabled = true;
  const current = () =>
    !tab.disposed &&
    tab.id === activeTabId &&
    epoch === workspaceEpoch &&
    !tab.isDirty &&
    !tab.isSaving &&
    !tab.isReloading &&
    tab.savedText === text &&
    tab.savedBytes === bytes &&
    getSyntaxSettings(tab).requested === settings.requested &&
    getSyntaxSettings(tab).grammar === settings.grammar &&
    state.generation === generation &&
    !document.querySelector('dialog[open]');
  const checkedAt = new Date().toISOString();
  let details;
  try {
    const [engine, contentHash] = await Promise.all([
      describeFormat(tab.ext, style),
      syntaxContentHash(text),
    ]);
    if (!current()) return;
    details = {
      ...engine,
      contentHash,
      hashScope: 'SHA-256 / LF-normalized UTF-8',
      checkedAt,
      syntax: settings,
    };
    const output = await formatSource(text, tab.ext, settings, style);
    if (!current()) return;
    if (output.startsWith('\ufeff')) throw new Error('先頭のBOMと本文を安全に区別できません。');
    const formatted = output === text;
    state.record = {
      metadata: syntaxMetadata(tab),
      result: { ...details, formatted, status: formatted ? 'PASS' : 'FAIL' },
      stale: false,
    };
    state.summary.textContent = '整形設定・証跡：' + (formatted ? '整形済み' : '要整形');
    if (formatted) {
      showNotice('選択した設定で整形済みです。変更はありません。', true);
      return;
    }
    openReplacementReview(tab, new File([output], tab.name, { type: 'text/plain' }), 'format');
  } catch (error) {
    if (current()) {
      state.record = {
        metadata: syntaxMetadata(tab),
        result: { ...details, checkedAt, status: 'ERROR', formatted: null },
        stale: false,
      };
      state.summary.textContent = '整形設定・証跡：整形できませんでした';
      showNotice('整形できませんでした: ' + error.message);
    }
  } finally {
    formatPending = false;
    if (control?.isConnected) control.disabled = false;
  }
}

/** @param {TabRecord} tab @param {string} profile */
async function fixSavedTab(tab, profile) {
  if (
    !tab.editable ||
    tab.disposed ||
    tab.isDirty ||
    tab.isSaving ||
    tab.isReloading ||
    tab.id !== activeTabId ||
    !lintProfilesFor(tab.ext).includes(profile) ||
    document.querySelector('dialog[open]')
  )
    return;
  if (formatPending) {
    showNotice('別の変更候補を生成中です。完了後に再試行してください。');
    return;
  }
  const epoch = workspaceEpoch;
  const text = tab.savedText;
  const bytes = tab.savedBytes;
  const settings = getSyntaxSettings(tab);
  formatPending = true;
  const current = () =>
    !tab.disposed &&
    tab.id === activeTabId &&
    epoch === workspaceEpoch &&
    !tab.isDirty &&
    !tab.isSaving &&
    !tab.isReloading &&
    tab.savedText === text &&
    tab.savedBytes === bytes &&
    lintSettings.get(tab) === profile &&
    getSyntaxSettings(tab).requested === settings.requested &&
    getSyntaxSettings(tab).grammar === settings.grammar &&
    !document.querySelector('dialog[open]');
  try {
    const output = await fixLintSource(text, tab.ext, profile);
    if (!current()) return;
    if (output === text) {
      showNotice('対象の自動修正候補はありません。', true);
      return;
    }
    openReplacementReview(tab, new File([output], tab.name, { type: 'text/plain' }), 'lint');
  } catch (error) {
    if (current()) showNotice('Lint修正候補を生成できませんでした: ' + error.message);
  } finally {
    formatPending = false;
  }
}

/** @param {TabRecord} tab @param {File} [initialFile] @param {'format' | 'lint' | null} [generatedCandidate] */
function openReplacementReview(tab, initialFile, generatedCandidate = null) {
  if (
    !tab?.editable ||
    tab.disposed ||
    tab.isDirty ||
    tab.isSaving ||
    tab.isReloading ||
    document.querySelector('dialog[open]')
  )
    return;
  const entry = workspaceFiles.get(tab.path);
  const epoch = workspaceEpoch;
  let savedBytes = tab.savedBytes;
  let savedText = tab.savedText;
  const settings = getSyntaxSettings(tab);
  const formatGeneration = formatStates.get(tab)?.generation;
  const valid = () =>
    (generatedCandidate !== 'format' || formatGeneration === formatStates.get(tab)?.generation) &&
    !tab.disposed &&
    !tab.isDirty &&
    !tab.isSaving &&
    !tab.isReloading &&
    epoch === workspaceEpoch &&
    openTabs.includes(tab) &&
    workspaceFiles.get(tab.path) === entry &&
    tab.savedBytes === savedBytes &&
    tab.savedText === savedText;
  showReplacementReview(
    tab,
    {
      valid,
      syntaxSettings: settings,
      generatedCandidate,
      displayPath: getFullDisplayPath(tab.path),
      writable: () => Boolean(entry?.fileHandle && tab.canSave),
      check: async (signal) => {
        if (!entry?.fileHandle) return true;
        const file = await entry.fileHandle.getFile();
        return file.size === savedBytes.length && bytesEqual(await readFileBytes(file, signal), savedBytes);
      },
      reload: async () => {
        if (!valid() || !entry?.fileHandle) return null;
        const refreshed = await reloadTab(tab, true);
        if (!refreshed?.editable || refreshed.disposed || epoch !== workspaceEpoch) return null;
        tab = refreshed;
        syntaxSettings.set(tab, settings);
        savedBytes = tab.savedBytes;
        savedText = tab.savedText;
        return tab;
      },
      save: async (candidate) => {
        if (!valid()) return { ok: false, conflict: true, message: '保存対象が変更されました。' };
        if (retainedTabBytes() - updateTabByteLength(tab) + candidate.byteLength > MAX_TAB_BYTES)
          return { ok: false, conflict: false, message: 'タブ合計サイズが上限を超えるため保存できません。' };
        const saved = await saveTabToDisk(tab, candidate.text);
        if (
          saved.ok &&
          !tab.disposed &&
          epoch === workspaceEpoch &&
          tab.savedText === candidate.text &&
          tab.draftText === candidate.text
        ) {
          const result = { ...candidate.validation };
          delete result.table;
          syntaxRecords.set(tab, {
            metadata: syntaxMetadata(tab),
            result,
            grammar: settings.grammar,
            requested: settings.requested,
            stale: false,
            autoResult: settings.requested === 'auto' ? result : null,
          });
          renderTabSyntax(tab);
        }
        return saved;
      },
      copy: (text) => copyText(text, null),
    },
    initialFile,
  );
}

/** @param {TabRecord} tab @param {string} [replacementText] */
async function saveTabToDisk(tab, replacementText) {
  const failure = (message, conflict = false) => {
    showNotice(message);
    return { ok: false, conflict, message };
  };
  const replacing = replacementText !== undefined;
  if (!tab || tab.disposed || !tab.editable || tab.isSaving || (replacing ? tab.isDirty : !tab.isDirty))
    return { ok: false, conflict: false, message: '保存できる状態ではありません。' };
  if (!replacing && document.querySelector('dialog[open]'))
    return { ok: false, conflict: false, message: '確認画面を閉じてから保存してください。' };
  if (tab.isReloading) return failure('再読み込みが完了してから保存してください。');
  const entry = workspaceFiles.get(tab.path);
  if (!entry?.fileHandle || !tab.canSave) {
    return failure(
      '元の文字コード・改行を安全に維持できないか、書き込み権限のないファイルです。上書きできません。',
    );
  }
  const textToSave = replacing ? replacementText : tab.draftText;
  if (textToSave === tab.savedText) return { ok: true, conflict: false, message: '' };
  const outBytes = encodeTextForDisk(textToSave, tab.eol, tab.hadBom);
  const epoch = workspaceEpoch;
  const roundTrip = decodeTextMetadata(outBytes);
  if (!roundTrip.canSave) return failure('制御文字などを含み安全に再編集できないため、保存を中止しました。');
  if (roundTrip.text !== textToSave) {
    return failure('UTF-8に正確に変換できない文字があるため保存を中止しました。');
  }
  let writable = null;
  let committed = false;
  tab.isSaving = true;
  syncWorkspaceRefreshButton();
  renderEditableTabHeader(tab);
  try {
    assertSize(outBytes.byteLength, textSizeLimit(tab.kind), '保存サイズ');
    if (replacing) {
      if (retainedTabBytes() - updateTabByteLength(tab) + outBytes.byteLength > MAX_TAB_BYTES)
        return failure('タブ合計サイズが上限を超えるため保存できません。');
      replacementSaveBytes.set(tab, outBytes.byteLength);
    }
    if (typeof entry.fileHandle.queryPermission === 'function') {
      // Invoke requestPermission directly from the save gesture, before file I/O.
      const perm =
        typeof entry.fileHandle.requestPermission === 'function'
          ? await entry.fileHandle.requestPermission({ mode: 'readwrite' })
          : await entry.fileHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') throw new Error('書き込み権限が許可されませんでした。');
    }
    const currentFile = await entry.fileHandle.getFile();
    const current = currentFile.size === tab.savedBytes.length ? await readFileBytes(currentFile) : null;
    if (!current || !bytesEqual(current, tab.savedBytes)) {
      return failure(
        '外部でファイルが変更されています。上書きせずに中止しました。別アプリで変更を確認し、必要に応じて編集内容をコピーしてから再読み込みしてください。',
        true,
      );
    }
    if (tab.disposed || epoch !== workspaceEpoch) return failure('保存対象が変更されました。', true);
    writable = await entry.fileHandle.createWritable({ mode: 'exclusive' });
    // Recheck after opening the temporary write stream. External OS changes are not atomically lockable.
    const unchanged = async () => {
      const file = await entry.fileHandle.getFile();
      return file.size === current.length && bytesEqual(await readFileBytes(file), current);
    };
    if (!(await unchanged())) {
      try {
        await writable.abort();
      } finally {
        writable = null;
      }
      return failure('保存開始中に外部変更を検出しました。', true);
    }
    await writable.write(outBytes);
    if (!(await unchanged())) {
      try {
        await writable.abort();
      } finally {
        writable = null;
      }
      return failure('書き込み中に外部変更を検出しました。', true);
    }
    await writable.close();
    committed = true;
    writable = null;
    tab.savedBytes = outBytes;
    tab.savedText = textToSave;
    if (replacing) {
      clearTimeout(tab.mirrorTimer);
      tab.mirrorTimer = null;
      invalidateTabSyntax(tab);
      tab.draftText = textToSave;
      tab.editableHeadingCache = null;
      tab.renderController?.abort();
      if (tab.textareaEl) tab.textareaEl.value = textToSave;
    }
    tab.isDirty = tab.draftText !== textToSave;
    tab.justSaved = !tab.isDirty;
    const syntax = syntaxRecords.get(tab);
    if (syntax && !syntax.stale) {
      syntax.metadata = syntaxMetadata(tab);
      renderTabSyntax(tab);
    }
    const lint = lintRecords.get(tab);
    if (lint && !lint.stale) {
      lint.metadata = syntaxMetadata(tab);
      renderTabLint(tab);
    }
    if (tab.disposed || epoch !== workspaceEpoch) return { ok: true, conflict: false, message: '' };
    hideNotice();
    updateTabSemanticBanner(tab, tab.id === activeTabId);
    renderTabBar();
    renderTree();
    if (tab.isDirty) showNotice('保存中に追加された編集は未保存です。', true);
    clearTimeout(tab._savedBadgeTimer);
    tab._savedBadgeTimer = setTimeout(() => {
      if (!tab.disposed) {
        tab.justSaved = false;
        renderEditableTabHeader(tab);
      }
    }, 2000);
    if (replacing) {
      try {
        const rendered = await renderEditableTabView(tab);
        if (rendered && !tab.disposed) {
          setTabPanelFocus(tab, tab.id === activeTabId);
          if (tab.id === activeTabId) buildTocAndScrollSpy(tab);
        }
      } catch (err) {
        showNotice('保存しましたが、プレビュー更新に失敗しました: ' + err.message);
      }
    }
    return { ok: true, conflict: false, message: '' };
  } catch (err) {
    if (committed) {
      showNotice('ファイルは保存されましたが、画面の更新に失敗しました。再読み込みしてください。');
      return { ok: true, conflict: false, message: '' };
    }
    if (writable) {
      try {
        await writable.abort();
      } catch (_) {
        /* already closed or aborted */
      }
    }
    const message = `「${tab.name}」の保存を完了できませんでした: ${err.message || err.name}`;
    if (!tab.disposed && epoch === workspaceEpoch) showNotice(message);
    return { ok: false, conflict: false, message };
  } finally {
    replacementSaveBytes.delete(tab);
    tab.isSaving = false;
    syncWorkspaceRefreshButton();
    if (!tab.disposed && epoch === workspaceEpoch) renderEditableTabHeader(tab);
  }
}

async function reloadTab(tab, requireEditable = false) {
  const epoch = workspaceEpoch;
  const entry = workspaceFiles.get(tab.path);
  if (!entry?.fileHandle || tab.disposed || tab.isSaving || tab.isReloading) return;
  tab.isReloading = true;
  const controller = new AbortController();
  tab.reloadController = controller;
  syncReloadHeader(tab);
  const generation = openGeneration;
  const selection = selectionGeneration;
  try {
    const replacement = await createTab(entry, { deferImageLoading: true, signal: controller.signal });
    if (!replacement) return;
    if (requireEditable && !replacement.editable) {
      revokeTabResources(replacement);
      throw new Error('元ファイルはテキストとして再読み込みできません。');
    }
    const valid = () =>
      epoch === workspaceEpoch &&
      generation === openGeneration &&
      selection === selectionGeneration &&
      !tab.disposed &&
      !tab.isSaving;
    if (
      !valid() ||
      !(await confirmDiscard(
        [tab],
        '未保存の編集を破棄してディスクから再読み込みしますか？',
        '破棄して再読み込み',
        valid,
      )) ||
      !valid()
    ) {
      revokeTabResources(replacement);
      return;
    }
    const otherBytes = openTabs.filter((t) => t !== tab).reduce((sum, t) => sum + tabRetainedBytes(t), 0);
    if (otherBytes + tabRetainedBytes(replacement) > MAX_TAB_BYTES) {
      revokeTabResources(replacement);
      showNotice('タブ合計サイズが上限を超えます。');
      return;
    }
    const index = openTabs.indexOf(tab);
    if (index < 0) {
      revokeTabResources(replacement);
      return;
    }
    const wasActive = activeTabId === tab.id;
    replacement.pendingOpen = false;
    tab.panelEl.replaceWith(replacement.panelEl);
    openTabs[index] = replacement;
    revokeTabResources(tab);
    if (wasActive) activateTab(replacement.id, { preserveScroll: false });
    else syncWorkspaceChrome();
    // Detached preparation may hit the budget while the old tab is still retained.
    // Retry only after disposal, so both previews never count as available capacity.
    if (replacement.editable && replacement.previewBudgetFallback) {
      replacement.deferImageLoading = false;
      replacement.pendingImageLoads = [];
      if (await renderEditableTabView(replacement)) {
        renderEditableTabHeader(replacement);
        if (replacement.id === activeTabId) buildTocAndScrollSpy(replacement);
      }
    } else {
      await hydrateDeferredImages(replacement);
    }
    return replacement;
  } catch (err) {
    if (
      err.name !== 'AbortError' &&
      epoch === workspaceEpoch &&
      !tab.disposed &&
      generation === openGeneration &&
      selection === selectionGeneration
    )
      showNotice(`再読み込みに失敗しました: ${err.message}`);
    if (requireEditable) throw err;
  } finally {
    tab.isReloading = false;
    tab.reloadController = undefined;
    if (!tab.disposed) syncReloadHeader(tab);
  }
}

async function setupEditableTextPanel(tab, entry, bytes) {
  const { text, hadBom, eol, encoding, mixedEol, canSave } = decodeTextMetadata(bytes);
  tab.encoding = encoding;
  tab.mixedEol = mixedEol;
  tab.canSave = canSave;
  tab.savedBytes = bytes;
  tab.editable = true;
  tab.kind = MARKDOWN_EXTS.has(entry.ext) ? 'markdown' : TABULAR_EXTS.has(entry.ext) ? 'tabular' : 'source';
  tab.savedText = text;
  tab.draftText = text;
  tab.eol = eol;
  tab.hadBom = hadBom;
  tab.isDirty = false;
  tab.isEditing = false;
  tab.csvShowingSource = false;
  tab.renderSeq = 0;

  const headerEl = document.createElement('div');
  headerEl.className = 'file-header';

  const renderedWrapEl = document.createElement('div');
  renderedWrapEl.className = 'rendered-wrap';

  const editorWrapEl = document.createElement('div');
  editorWrapEl.className = 'editor-wrap hidden';

  tab.headerEl = headerEl;
  tab.renderedWrapEl = renderedWrapEl;
  tab.editorWrapEl = editorWrapEl;

  const syntaxHost = document.createElement('details');
  syntaxHost.className = 'tab-syntax';
  syntaxHost.hidden = true;
  const summary = document.createElement('summary');
  const report = document.createElement('pre');
  const recheck = document.createElement('button');
  recheck.type = 'button';
  recheck.className = 'btn-open-folder syntax-recheck';
  recheck.textContent = '再検査・設定';
  recheck.addEventListener('click', () => showSyntaxReview(tab, true));
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'btn-open-folder syntax-inline-copy';
  copy.textContent = '結果をコピー';
  copy.addEventListener('click', () => {
    const record = syntaxRecords.get(tab);
    if (record && !copy.disabled) void copyText(syntaxReportText(record), null);
  });
  const jump = document.createElement('button');
  jump.type = 'button';
  jump.className = 'btn-open-folder syntax-jump';
  jump.disabled = true;
  jump.textContent = 'エラー箇所へ移動';
  jump.addEventListener('click', () => {
    const record = syntaxRecords.get(tab);
    if (record) jumpToSyntax(tab, record);
  });
  const controls = document.createElement('div');
  controls.className = 'replacement-controls';
  controls.append(recheck, copy, jump);
  syntaxHost.append(summary, report, controls);
  tab.bodyEl.appendChild(headerEl);
  if (supportsFormat(tab.ext)) mountFormatSettings(tab);
  tab.bodyEl.appendChild(syntaxHost);
  if (supportsLint(tab.ext)) {
    const lintHost = document.createElement('details');
    lintHost.className = 'tab-lint';
    lintHost.hidden = true;
    const lintControls = document.createElement('div');
    lintControls.className = 'replacement-controls';
    const lintRecheck = document.createElement('button');
    lintRecheck.type = 'button';
    lintRecheck.className = 'btn-open-folder lint-recheck';
    lintRecheck.textContent = '再検査・設定';
    lintRecheck.addEventListener('click', () => showLintReview(tab));
    const lintCopy = document.createElement('button');
    lintCopy.type = 'button';
    lintCopy.className = 'btn-open-folder lint-inline-copy';
    lintCopy.textContent = '構文・整形・Lint証跡をJSONでコピー';
    lintCopy.addEventListener('click', () => {
      if (!lintCopy.disabled && !tab.disposed && tab.id === activeTabId)
        void copyText(JSON.stringify(tabQualityEvidence(tab), null, 2), null);
    });
    lintControls.append(lintRecheck, lintCopy);
    lintHost.append(document.createElement('summary'), document.createElement('pre'), lintControls);
    tab.bodyEl.appendChild(lintHost);
  }
  tab.bodyEl.appendChild(renderedWrapEl);
  tab.bodyEl.appendChild(editorWrapEl);

  const rendered = await renderEditableTabView(tab);
  if (!rendered) return false;
  syncPanelWidthClasses(tab);
  renderEditableTabHeader(tab);
  return true;
}

function syncReloadHeader(tab) {
  if (tab.editable) {
    renderEditableTabHeader(tab);
    return;
  }
  const reload = tab.bodyEl.querySelector('.reload-tooltip > button');
  if (reload instanceof HTMLButtonElement) {
    syncFileReloadButton(reload, tab);
    setPanelKeyboardFocusEnabled(tab.bodyEl, tab.id === activeTabId);
  }
}

function syncFileReloadButton(reload, tab) {
  reload.disabled = tab.isSaving || Boolean(tab.isReloading);
  setIconTooltip(
    reload,
    tab.isSaving
      ? '再読み込み：保存中は再読み込みできません。'
      : tab.isReloading
        ? '再読み込み中...'
        : '再読み込み：ディスク上のファイルを読み直す。',
  );
}

function appendReloadButton(container, tab, entry) {
  if (!entry?.fileHandle) return;
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'btn-action';
  setActionIcon(reload, 'reload', '再読み込み');
  reload.addEventListener('click', () => reloadTab(tab));
  const tooltip = document.createElement('span');
  tooltip.className = 'reload-tooltip';
  tooltip.appendChild(reload);
  syncFileReloadButton(reload, tab);
  container.appendChild(tooltip);
}

function populateImagePanel(tab, entry, bytes) {
  tab.kind = 'image';
  tab.editable = false;
  tab.panelEl.classList.add('is-code');
  const host = tab.bodyEl;

  const mime = IMAGE_MIMES[entry.ext];
  const header = document.createElement('div');
  header.className = 'file-header';
  header.innerHTML = `
    <div class="file-path">${formatBreadcrumbHtml(entry.path)}</div>
    <div class="file-header-meta">
      <span class="meta-token">${formatBytes(bytes.byteLength)}</span>
    </div>
  `;

  appendReloadButton(header.querySelector('.file-header-meta'), tab, entry);

  const previewBox = document.createElement('div');
  previewBox.className = 'image-preview-box';
  const img = document.createElement('img');
  img.alt = entry.name;
  previewBox.appendChild(img);
  const loadImage = () => {
    try {
      const url = getTabBlobUrl(tab, entry.path, bytes, mime, entry.ext);
      attachTabImage(tab, img, entry.path, url);
    } catch (err) {
      if (img.parentNode) img.replaceWith(document.createTextNode(`[画像を表示できません: ${err.message}]`));
    }
  };
  if (tab.deferImageLoading) tab.pendingImageLoads.push(loadImage);
  else loadImage();

  // For .svg: show safe <img src="blob:..."> preview above + XML source code block below
  if (entry.ext === 'svg' && !hasNullByte(bytes)) {
    const svgSource = decodeTextBytes(bytes);
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-copy';
    setActionIcon(copyBtn, 'copy', 'コピー');
    copyBtn.addEventListener('click', () => copyText(svgSource, copyBtn));
    header.querySelector('.file-header-meta').appendChild(copyBtn);

    host.appendChild(header);
    host.appendChild(previewBox);
    host.appendChild(buildSourceCodeBlock(svgSource, bytes.byteLength, 'svg', tab).frag);
    return;
  }

  host.appendChild(header);
  host.appendChild(previewBox);
}

function populateBinaryPanel(tab, entry, byteLength) {
  tab.kind = 'binary';
  tab.editable = false;
  tab.panelEl.classList.remove('is-code');
  const host = tab.bodyEl;

  const header = document.createElement('div');
  header.className = 'file-header';
  header.innerHTML = `<div class="file-path">${formatBreadcrumbHtml(entry.path)}</div><div class="file-header-meta"></div>`;
  appendReloadButton(header.querySelector('.file-header-meta'), tab, entry);

  const card = document.createElement('div');
  card.className = 'binary-card';
  card.innerHTML = `
    <p class="binary-card-title">このバイナリファイルはプレビューに対応していません</p>
    <p class="binary-card-meta">${escapeHtml(entry.name)} · ${formatBytes(byteLength)}</p>
  `;

  host.appendChild(header);
  host.appendChild(card);
}

async function createTab(entry, options = {}) {
  const single = tabMode === 'single';
  const signal = AbortSignal.any([
    workspaceContentController.signal,
    openController.signal,
    ...(single || options.deferImageLoading ? [selectionController.signal] : []),
    ...(options.signal ? [options.signal] : []),
  ]);
  // Only the newest single-mode selection waits; superseded waiters abort.
  while (single && activeLoads >= MAX_PENDING_LOADS)
    await waitForLoadCapacity(() => activeLoads < MAX_PENDING_LOADS, signal);
  if (activeLoads >= MAX_PENDING_LOADS) throw new Error('同時読み込みの上限に達しています。');
  signal.throwIfAborted();
  activeLoads++;
  try {
    return await withLoadingBar(() => loadTab(entry, options, signal));
  } finally {
    activeLoads--;
    notifyLoadCapacity();
  }
}

async function loadTab(entry, options, workspaceSignalAtStart) {
  const epochAtStart = workspaceEpoch;
  const openGenerationAtStart = openGeneration;
  const selectionGenerationAtStart = selectionGeneration;
  const openModeAtStart = tabMode;
  const file = entry.fileHandle ? await entry.fileHandle.getFile() : null;
  if (epochAtStart !== workspaceEpoch || workspaceSignalAtStart.aborted) return null;
  const knownSize = file?.size ?? entry.size;
  const metadataOnly = BINARY_EXTS.has(entry.ext) && (file || entry.metadataOnly);
  if (knownSize != null) {
    assertSize(knownSize, MAX_FILE_BYTES, 'ファイルサイズ');
    if (openModeAtStart === 'multi' && !options.deferImageLoading)
      assertSize(retainedTabBytes() + knownSize, MAX_TAB_BYTES, '開いているタブの合計サイズ');
  }
  const reservedBytes = metadataOnly ? 0 : (knownSize ?? MAX_FILE_BYTES);
  if (openModeAtStart === 'single' && pendingReadBytes + reservedBytes > MAX_TAB_BYTES)
    await waitForLoadCapacity(
      () => pendingReadBytes + reservedBytes <= MAX_TAB_BYTES,
      workspaceSignalAtStart,
    );
  assertSize(pendingReadBytes + reservedBytes, MAX_TAB_BYTES, '同時読み込みサイズ');
  pendingReadBytes += reservedBytes;
  try {
    const bytes = metadataOnly
      ? null
      : file
        ? await readFileBytes(file, workspaceSignalAtStart)
        : await entry.loadBytes(workspaceSignalAtStart);
    const byteLength = bytes?.byteLength ?? knownSize;
    assertSize(byteLength, MAX_FILE_BYTES, 'ファイルサイズ');
    if (epochAtStart !== workspaceEpoch || workspaceSignalAtStart.aborted) return null;
    if (openModeAtStart === 'multi' && !options.deferImageLoading)
      assertSize(retainedTabBytes() + byteLength, MAX_TAB_BYTES, '開いているタブの合計サイズ');

    const tabId = `t${nextTabNumericId++}`;
    const fullPath = getFullDisplayPath(entry.path);

    const panelEl = document.createElement('article');
    panelEl.className = 'tab-panel is-inactive';
    panelEl.dataset.tabId = tabId;
    panelEl.dataset.filePath = fullPath;
    panelEl.setAttribute('aria-label', `タブファイル: ${fullPath}`);

    // Visually-hidden semantic file boundary header so Gemini in Chrome clearly identifies each tab's path & state
    const semanticBannerEl = document.createElement('div');
    semanticBannerEl.className = 'sr-only';

    const bodyEl = document.createElement('div');
    bodyEl.className = 'tab-panel-body';

    panelEl.appendChild(semanticBannerEl);
    panelEl.appendChild(bodyEl);

    /** @type {TabRecord} */
    const tab = {
      id: tabId,
      epoch: epochAtStart,
      path: entry.path,
      name: entry.name,
      ext: entry.ext,
      kind: 'source',
      editable: false,
      isEditing: false,
      isDirty: false,
      isSaving: false,
      justSaved: false,
      savedText: '',
      draftText: '',
      eol: '\n',
      hadBom: false,
      currentByteLength: byteLength,
      panelEl,
      semanticBannerEl,
      bodyEl,
      headerEl: null,
      renderedWrapEl: null,
      editorWrapEl: null,
      textareaEl: null,
      headings: [],
      blobUrls: new Map(),
      scrollTop: 0,
      lastActiveTick: 0,
      mirrorTimer: null,
      disposed: false,
      pendingOpen: true,
      openGeneration: openGenerationAtStart,
      openMode: openModeAtStart,
      selectionGeneration: selectionGenerationAtStart,
      workspaceSignal: workspaceSignalAtStart,
      deferImageLoading: Boolean(options.deferImageLoading || MARKDOWN_EXTS.has(entry.ext)),
      pendingImageLoads: [],
    };
    updateTabSemanticBanner(tab, false);

    if (Object.prototype.hasOwnProperty.call(IMAGE_MIMES, entry.ext)) {
      populateImagePanel(tab, entry, bytes);
    } else if (
      BINARY_EXTS.has(entry.ext) ||
      (bytes &&
        hasNullByte(bytes) &&
        !(bytes[0] === 0xff && bytes[1] === 0xfe) &&
        !(bytes[0] === 0xfe && bytes[1] === 0xff))
    ) {
      populateBinaryPanel(tab, entry, byteLength);
    } else {
      const limit = textSizeLimit(
        MARKDOWN_EXTS.has(entry.ext) ? 'markdown' : TABULAR_EXTS.has(entry.ext) ? 'tabular' : 'source',
      );
      assertSize(byteLength, limit, 'テキストプレビューサイズ');
      try {
        const ready = await setupEditableTextPanel(tab, entry, bytes);
        if (!ready) {
          revokeTabResources(tab);
          return null;
        }
      } catch (err) {
        revokeTabResources(tab);
        throw err;
      }
    }

    if (
      epochAtStart !== workspaceEpoch ||
      tab.disposed ||
      (tab.pendingOpen &&
        (tab.workspaceSignal?.aborted ||
          tab.openGeneration !== openGeneration ||
          (tab.openMode === 'single' && tab.selectionGeneration !== selectionGeneration)))
    ) {
      revokeTabResources(tab);
      return null;
    }
    return tab;
  } finally {
    pendingReadBytes -= reservedBytes;
    notifyLoadCapacity();
  }
}

async function openFile(relPath, targetHash = '') {
  const entry = workspaceFiles.get(relPath);
  if (!entry) return;
  const selection = nextSelectionGeneration();
  const generation = openGeneration;
  const epoch = workspaceEpoch;
  const mode = tabMode;
  const valid = () => epoch === workspaceEpoch && generation === openGeneration && mode === tabMode;
  const existing = findTabByPath(relPath);
  if (existing) {
    activateTab(existing.id, { targetHash, preserveScroll: !targetHash });
    return;
  }
  if (mode === 'multi' && pendingOpenPromises.has(relPath)) {
    const inflight = await pendingOpenPromises.get(relPath);
    if (valid() && selection === selectionGeneration && inflight && !inflight.disposed)
      activateTab(inflight.id, { targetHash });
    return;
  }
  if (mode === 'multi' && retainedTabBytes() >= MAX_TAB_BYTES) {
    showNotice('タブ合計サイズが上限に達しています。保存・ダウンロード後にタブを閉じてください。');
    return;
  }
  if (mode === 'multi' && openTabs.length + pendingOpenPromises.size >= MAX_TABS) {
    showNotice(`タブ数の上限（${MAX_TABS}件）に達しています。`);
    return;
  }
  const loadPromise = (async () => {
    let tab;
    try {
      tab = await createTab(entry, { deferImageLoading: mode === 'single' });
      if (!tab) return null;
      if (!valid() || (mode === 'single' && (selection !== selectionGeneration || reviewBlocksSwitch()))) {
        revokeTabResources(tab);
        return null;
      }
      if (mode === 'single') {
        const previous = [...openTabs];
        const stillValid = () =>
          valid() &&
          selection === selectionGeneration &&
          previous.length === openTabs.length &&
          previous.every((t, i) => t === openTabs[i]);
        if (
          !(await confirmDiscard(
            previous,
            '現在のファイルに未保存の変更があります。破棄して別のファイルを開きますか？',
            '破棄して開く',
            stillValid,
          )) ||
          !stillValid()
        ) {
          revokeTabResources(tab);
          return null;
        }
        if (hasSavingTabs()) {
          revokeTabResources(tab);
          return null;
        }
        for (const old of openTabs) revokeTabResources(old);
        openTabs = [];
        activeTabId = null;
        clearToc();
      }
      const total = retainedTabBytes() + tabRetainedBytes(tab);
      assertSize(total, MAX_TAB_BYTES, '開いているタブの合計サイズ');
      tab.pendingOpen = false;
      tabPanelsEl.appendChild(tab.panelEl);
      openTabs.push(tab);
      // The tab is committed; image hydration must not reserve a second tab slot.
      pendingOpenPromises.delete(relPath);
      if (selection === selectionGeneration || !getActiveTab())
        activateTab(tab.id, { targetHash, preserveScroll: false });
      else syncWorkspaceChrome();
      if (mode === 'single' && tab.editable && tab.previewBudgetFallback) {
        tab.deferImageLoading = false;
        tab.pendingImageLoads = [];
        if (await renderEditableTabView(tab)) {
          renderEditableTabHeader(tab);
          if (tab.id === activeTabId) buildTocAndScrollSpy(tab);
        }
      } else if (tab.deferImageLoading) {
        await hydrateDeferredImages(tab);
      }
      return tab;
    } catch (err) {
      if (tab && !openTabs.includes(tab)) revokeTabResources(tab);
      if (err.name !== 'AbortError' && valid() && selection === selectionGeneration)
        showNotice(`「${entry.name}」を読み込めません: ${err.message}`);
      return null;
    }
  })();
  pendingOpenPromises.set(relPath, loadPromise);
  try {
    await loadPromise;
  } finally {
    if (pendingOpenPromises.get(relPath) === loadPromise) pendingOpenPromises.delete(relPath);
  }
}

// File System Access API, fallback folder, drag and drop, ZIP
function checkCollection(out, depth, state) {
  if (++state.visited > MAX_TREE_ENTRIES || out.length >= MAX_FILES || depth > MAX_PATH_DEPTH)
    throw new Error('フォルダの項目数または階層が上限を超えています。');
}

async function collectFromFsHandle(
  handle,
  parentPath,
  out,
  state = { visited: 0 },
  depth = 0,
  request = workspaceRequest,
) {
  if (!handle || request !== workspaceRequest) return;
  checkCollection(out, depth, state);
  if (handle.kind === 'directory') {
    if (isIgnoredDirName(handle.name, true)) return;
    const prefix = parentPath ? `${parentPath}/${handle.name}` : handle.name;
    // Enumeration failure aborts instead of replacing the workspace with incomplete data.
    for await (const [, child] of handle.entries()) {
      if (request !== workspaceRequest) return;
      await collectFromFsHandle(child, prefix, out, state, depth + 1, request);
    }
  } else if (handle.kind === 'file' && !isIgnoredFileName(handle.name, true)) {
    out.push({
      rawPath: parentPath ? `${parentPath}/${handle.name}` : handle.name,
      fileHandle: handle,
      loadBytes: async (signal) => readFileBytes(await handle.getFile(), signal),
    });
  }
}

/** @param {string | null} preferredRelPath */
async function loadDirectory(dirHandle, request, preferredRelPath = null) {
  return withLoadingBar(async () => {
    try {
      const collected = [];
      const state = { visited: 0 };
      for await (const [, child] of dirHandle.entries()) {
        if (request !== workspaceRequest) return;
        await collectFromFsHandle(child, dirHandle.name, collected, state, 0, request);
      }
      await applyWorkspaceEntries(collected, dirHandle.name, {
        dirHandle,
        writable: true,
        request,
        preferredRelPath,
      });
    } catch (err) {
      if (request === workspaceRequest) showNotice(`フォルダを読み込めません: ${err.message}`);
    }
  });
}

async function openFolderDialog() {
  const request = nextWorkspaceRequest();
  if (window.self === window.top && typeof window.showDirectoryPicker === 'function') {
    let dirHandle;
    try {
      dirHandle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (err) {
      if (err.name === 'AbortError' || request !== workspaceRequest) return;
      folderInputEl.click();
      return;
    }
    if (request === workspaceRequest) await loadDirectory(dirHandle, request);
  } else folderInputEl.click();
}

async function ingestFileList(fileList, request = nextWorkspaceRequest()) {
  if (!fileList?.length) return;
  if (fileList.length === 1 && fileList[0].name.toLowerCase().endsWith('.zip'))
    return ingestZipFile(fileList[0], request);
  if (fileList.length > MAX_FILES) {
    showNotice('ファイル数が上限を超えています。');
    return;
  }
  const entries = Array.from(fileList, (file) => ({
    rawPath: file.webkitRelativePath || file.name,
    size: file.size,
    metadataOnly: true,
    loadBytes: (signal) => readFileBytes(file, signal),
  }));
  await withLoadingBar(() => applyWorkspaceEntries(entries, 'ローカルフォルダ', { request }));
}

// Read the standard ZIP central directory before JSZip parses or expands it.
// ZIP64, multi-volume and ambiguous layouts are refused by design.

async function ingestZipFile(zipFile, request = nextWorkspaceRequest()) {
  const signal = workspaceAbortController.signal;
  const contentController = new AbortController();
  if (request !== workspaceRequest) return;
  if (!window.JSZip) {
    showNotice('ZIP展開ライブラリが同梱されていません。正式版をビルドしてください。');
    return;
  }
  await withLoadingBar(async () => {
    try {
      assertSize(zipFile.size, MAX_ZIP_BYTES, 'ZIPサイズ');
      const bytes = new Uint8Array(await zipFile.arrayBuffer());
      if (request !== workspaceRequest || signal.aborted) return;
      const metadata = new Map();
      const count = inspectZip(bytes, metadata);
      const zip = await window.JSZip.loadAsync(bytes, { createFolders: false });
      if (request !== workspaceRequest || signal.aborted) return;
      if (Object.keys(zip.files).length !== count)
        throw new Error('ZIP内の重複または正規化されたファイル名を検出しました。');
      const entries = [];
      for (const zipObj of Object.values(zip.files)) {
        if (request !== workspaceRequest || signal.aborted) return;
        if (zipObj.dir) continue;
        if (zipObj.unsafeOriginalName && zipObj.unsafeOriginalName !== zipObj.name)
          throw new Error('ZIP内に不正な相対パスがあります。');
        if (zipObj.name.startsWith('/') || zipObj.name.includes('\\') || /^[a-z]:/i.test(zipObj.name))
          throw new Error('ZIP内に不正なパスがあります。');
        // Per-entry streaming cap; central-directory aggregate was checked before parsing.
        const expected = metadata.get(zipObj.name);
        if (!expected) throw new Error('ZIP内ファイル名と検証情報が一致しません。');
        entries.push({
          rawPath: zipObj.name,
          size: expected.size,
          loadBytes: (signal) =>
            readZipEntry(
              zipObj,
              expected,
              signal ? AbortSignal.any([signal, contentController.signal]) : contentController.signal,
            ),
        });
      }
      await applyWorkspaceEntries(entries, zipFile.name.replace(/\.zip$/i, ''), {
        request,
        fromZip: true,
        contentController,
      });
    } catch (err) {
      if (request === workspaceRequest) showNotice(`ZIPを読み込めません: ${err.message}`);
    }
  });
}

async function readAllDirEntries(dirEntry, request) {
  const reader = dirEntry.createReader();
  const all = [];
  while (request === workspaceRequest) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (request !== workspaceRequest) return [];
    if (!batch?.length) break;
    all.push(...batch);
    if (all.length > MAX_TREE_ENTRIES) throw new Error('ディレクトリ項目数が上限を超えています。');
  }
  return all;
}

async function collectFromFsEntry(entry, parentPath, out, state, depth = 0, request = workspaceRequest) {
  if (!entry || request !== workspaceRequest) return;
  checkCollection(out, depth, state);
  if (entry.isDirectory) {
    if (isIgnoredDirName(entry.name, true)) return;
    const prefix = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    for (const child of await readAllDirEntries(entry, request)) {
      if (request !== workspaceRequest) return;
      await collectFromFsEntry(child, prefix, out, state, depth + 1, request);
    }
  } else if (entry.isFile && !isIgnoredFileName(entry.name, true)) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    if (request !== workspaceRequest) return;
    out.push({
      rawPath: parentPath ? `${parentPath}/${entry.name}` : entry.name,
      size: file.size,
      metadataOnly: true,
      loadBytes: (signal) => readFileBytes(file, signal),
    });
  }
}

async function handleDroppedData(dataTransfer) {
  const target = getActiveTab();
  const request = nextWorkspaceRequest();
  const files = Array.from(dataTransfer.files || []);
  const items = Array.from(dataTransfer.items || []).filter((item) => item.kind === 'file');
  const handlePromises = items.map((item) =>
    typeof item.getAsFileSystemHandle === 'function'
      ? item.getAsFileSystemHandle().catch(() => null)
      : Promise.resolve(null),
  );
  const legacyEntries = items.map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  try {
    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip'))
      return await ingestZipFile(files[0], request);
    const handles = await Promise.all(handlePromises);
    if (request !== workspaceRequest) return;
    if (
      target?.editable &&
      files.length === 1 &&
      items.length <= 1 &&
      !handles.some((handle) => handle?.kind === 'directory') &&
      !legacyEntries.some((entry) => entry.isDirectory)
    ) {
      if (document.querySelector('dialog[open]')) return;
      if (getActiveTab() !== target || target.disposed) {
        showNotice('表示中のファイルが変わりました。対象を開いてから再度ドロップしてください。');
      } else if (target.isDirty || target.isSaving || target.isReloading) {
        showNotice('未保存の編集・保存・再読み込みを完了してから再度ドロップしてください。');
      } else {
        openReplacementReview(target, files[0]);
      }
      return;
    }
    if (handles.length && handles.every(Boolean)) {
      if (handles.length === 1 && handles[0].kind === 'directory')
        return await loadDirectory(handles[0], request);
      if (
        handles.length === 1 &&
        handles[0].kind === 'file' &&
        handles[0].name.toLowerCase().endsWith('.zip')
      )
        return await ingestZipFile(await handles[0].getFile(), request);
      const out = [];
      const state = { visited: 0 };
      await withLoadingBar(async () => {
        for (const handle of handles) await collectFromFsHandle(handle, '', out, state, 0, request);
        await applyWorkspaceEntries(out, 'ドロップフォルダ', { writable: true, request });
      });
    } else if (legacyEntries.length && legacyEntries.length === items.length) {
      const out = [];
      const state = { visited: 0 };
      await withLoadingBar(async () => {
        for (const entry of legacyEntries) await collectFromFsEntry(entry, '', out, state, 0, request);
        await applyWorkspaceEntries(out, 'ドロップフォルダ', { request });
      });
    } else if (files.length) await ingestFileList(files, request);
  } catch (err) {
    if (request === workspaceRequest) showNotice(`ドロップしたファイルを読み込めません: ${err.message}`);
  }
}

renderModeSwitch();
setActionIcon(document.getElementById('btn-sidebar-open'), 'folder', 'フォルダを開く');
setActionIcon(refreshWorkspaceBtn, 'folderReload', 'フォルダを再読み込み');
syncWorkspaceRefreshButton();
setActionIcon(document.getElementById('btn-sidebar-zip'), 'zip', 'ZIPを開く');
setActionIcon(document.getElementById('btn-download-app'), 'download', 'オフライン版をダウンロード');
setActionIcon(modeMultiBtn, 'multi', 'マルチタブ', 'マルチタブ：複数のファイルを保持する');
setActionIcon(modeSingleBtn, 'single', 'シングル', 'シングル：1つのファイルだけを開く');
setActionIcon(mobileMenuBtn, 'menu', '一覧', 'ファイル一覧を開く');
setActionIcon(document.getElementById('btn-mobile-open'), 'folder', 'フォルダを開く');
setActionIcon(closeAllTabsBtn, 'closeAll', 'すべて閉じる', 'すべてのタブを閉じる');
setActionIcon(document.getElementById('btn-notice-close'), 'close', '閉じる', '通知を閉じる');
setActionIcon(document.getElementById('btn-empty-open'), 'folder', 'フォルダを開く', 'フォルダを開く', true);
setActionIcon(workspaceAccessBadgeEl, 'lock', '読み取り専用', workspaceAccessBadgeEl.title, true);
initActionTooltips();
if (location.protocol === 'https:' || location.protocol === 'http:') {
  document.getElementById('btn-download-app').classList.remove('hidden');
}

const mobileQuery = window.matchMedia('(max-width: 819px)');
function syncDrawerFocus() {
  sidebarEl.inert = mobileQuery.matches && !sidebarEl.classList.contains('is-open');
}
mobileQuery.addEventListener('change', syncDrawerFocus);
syncDrawerFocus();

function openDrawer() {
  sidebarEl.classList.add('is-open');
  backdropEl.classList.remove('hidden');
  mobileMenuBtn.setAttribute('aria-expanded', 'true');
  setIconTooltip(mobileMenuBtn, 'ファイル一覧を閉じる');
  syncDrawerFocus();
  sidebarEl.querySelector('button')?.focus();
}

function closeDrawer() {
  const wasOpen = sidebarEl.classList.contains('is-open');
  if (wasOpen && mobileQuery.matches && sidebarEl.contains(document.activeElement)) mobileMenuBtn.focus();
  sidebarEl.classList.remove('is-open');
  backdropEl.classList.add('hidden');
  mobileMenuBtn.setAttribute('aria-expanded', 'false');
  setIconTooltip(mobileMenuBtn, 'ファイル一覧を開く');
  syncDrawerFocus();
}

const folderInputEl = /** @type {HTMLInputElement} */ (document.getElementById('folder-input'));
const zipInputEl = /** @type {HTMLInputElement} */ (document.getElementById('zip-input'));

document.getElementById('btn-sidebar-open').addEventListener('click', openFolderDialog);
document.getElementById('btn-workspace-quality').addEventListener('click', showWorkspaceQualityReview);
document.getElementById('btn-sidebar-zip').addEventListener('click', () => zipInputEl.click());
document.getElementById('btn-refresh-workspace').addEventListener('click', () => {
  if (workspaceDirHandle) loadDirectory(workspaceDirHandle, nextWorkspaceRequest(), getActiveTab()?.path);
});
document.getElementById('btn-mobile-open').addEventListener('click', openFolderDialog);
document.getElementById('btn-empty-open').addEventListener('click', openFolderDialog);
document.getElementById('btn-zip-open').addEventListener('click', () => zipInputEl.click());
document.getElementById('btn-notice-close').addEventListener('click', hideNotice);
confirmProceedBtn.addEventListener('click', () => resolveInlineConfirm(true));
confirmCancelBtn.addEventListener('click', () => resolveInlineConfirm(false));

modeMultiBtn.addEventListener('click', () => setTabMode('multi'));
modeSingleBtn.addEventListener('click', () => setTabMode('single'));
closeAllTabsBtn.addEventListener('click', closeAllTabs);

// Smooth horizontal wheel scrolling across the VSCode-like tab strip
tabStripEl.addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      tabStripEl.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  },
  { passive: false },
);

folderInputEl.addEventListener('change', () => {
  ingestFileList(folderInputEl.files);
  folderInputEl.value = '';
});

zipInputEl.addEventListener('change', () => {
  if (zipInputEl.files && zipInputEl.files[0]) {
    ingestZipFile(zipInputEl.files[0]);
  }
  zipInputEl.value = '';
});

// Single delegated click listener for the entire file tree
fileTreeEl.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return;
  const dirBtn = /** @type {HTMLElement|null} */ (e.target.closest('[data-dir-key]'));
  if (dirBtn) {
    const key = dirBtn.dataset.dirKey;
    if (expandedDirs.has(key)) expandedDirs.delete(key);
    else expandedDirs.add(key);
    treeRevision++;
    updateTreeDirectory(dirBtn);
    return;
  }

  const fileBtn = /** @type {HTMLElement|null} */ (e.target.closest('[data-file-path]'));
  if (fileBtn) {
    openFile(fileBtn.dataset.filePath);
    closeDrawer();
  }
});

let filterTimer = 0;
filterInputEl.addEventListener('input', () => {
  clearTimeout(filterTimer);
  const epoch = workspaceEpoch;
  filterTimer = window.setTimeout(() => {
    if (epoch !== workspaceEpoch) return;
    filterQuery = filterInputEl.value;
    renderTree();
  }, 120);
});

mobileMenuBtn.addEventListener('click', () => {
  if (sidebarEl.classList.contains('is-open')) closeDrawer();
  else openDrawer();
});
backdropEl.addEventListener('click', closeDrawer);
window.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (document.querySelector('dialog[open]')) {
    if (mod && ['s', 'e'].includes(e.key.toLowerCase())) e.preventDefault();
    return;
  }
  if (mod && !e.altKey && !e.shiftKey) {
    const key = e.key.toLowerCase();
    if (key === 's') {
      const active = getActiveTab();
      if (active && active.editable) {
        e.preventDefault();
        saveTabToDisk(active);
        return;
      }
    } else if (key === 'e') {
      const active = getActiveTab();
      if (active && active.editable) {
        e.preventDefault();
        if (active.isEditing) {
          exitEditMode(active);
        } else {
          enterEditMode(active);
        }
        return;
      }
    }
  }

  if (e.key === 'Escape') {
    if (!confirmBarEl.classList.contains('hidden')) {
      resolveInlineConfirm(false);
      return;
    }
    closeDrawer();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (hasAnyDirtyTabs() || hasSavingTabs() || document.querySelector('#replacement-dialog[open]')) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Full-window Drag & Drop with counter (ignores text-selection drags)
let dragCounter = 0;
const dropOverlayEl = document.getElementById('drop-overlay');

function isFileDrag(e) {
  return Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
}

window.addEventListener('dragenter', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  if (document.querySelector('dialog[open]')) return;
  dragCounter++;
  dropOverlayEl.querySelector('.drop-label').textContent = getActiveTab()?.editable
    ? '単体ファイルを表示中のファイルに取り込む（フォルダ・ZIP・複数ファイルは開く）'
    : 'ドロップしてフォルダまたは .zip を開く';
  dropOverlayEl.classList.remove('hidden');
});

window.addEventListener('dragover', (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
});

window.addEventListener('dragleave', (e) => {
  if (dragCounter === 0) return;
  e.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) dropOverlayEl.classList.add('hidden');
});

window.addEventListener('drop', (e) => {
  if (dragCounter === 0 && !isFileDrag(e)) return;
  e.preventDefault();
  dragCounter = 0;
  dropOverlayEl.classList.add('hidden');
  if (document.querySelector('dialog[open]')) return;
  if (e.dataTransfer) handleDroppedData(e.dataTransfer);
});

window.addEventListener('blur', () => {
  dragCounter = 0;
  dropOverlayEl.classList.add('hidden');
});
