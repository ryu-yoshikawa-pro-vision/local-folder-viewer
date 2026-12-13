const actionIconPaths = {
  folder: 'M3 20V5h6l2 3h8v3 M3 20h16l3-9H6z',
  reload: 'M20 8a8 8 0 0 0-14-2L3 9 M3 3v6h6 M4 16a8 8 0 0 0 14 2l3-3 M21 21v-6h-6',
  zip: 'M5 3h10l4 4v14H5z M15 3v5h4 M10 4v2m2 0v2m-2 0v2m2 0v2m-2 0v2m0 1h3v3h-3z',
  download: 'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
  upload: 'M12 16V3m-5 5 5-5 5 5 M4 16v5h16v-5',
  edit: 'M4 20l4-1 12-12-3-3L5 16z M14 7l3 3',
  copy: 'M8 8h12v12H8z M4 16V4h12',
  copied: 'm4 12 5 5L20 6',
  folderClosed: 'M3 19V5h6l2 3h10v11z',
  folderReload: 'M3 19V5h6l2 3h10v11H3 M16 11a3.5 3.5 0 1 0 0 5 M16 10v3h-3',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  table: 'M3 4h18v16H3z M3 9h18 M3 14h18 M10 9v11',
  code: 'm8 6-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16',
  format: 'M4 5h16M4 10h10M4 15h16M4 20h10',
  reference: 'M10 7l2-2a4 4 0 0 1 6 6l-2 2 M14 17l-2 2a4 4 0 0 1-6-6l2-2 M8 16l8-8',
  lint: 'M3 6l2 2 4-4 M12 6h9 M3 13l2 2 4-4 M12 13h9 M12 20h9 M5 20h1',
  retry: 'M4 5h16v14H4z M15 9a4 4 0 1 0 0 6 M15 8v3h-3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'm6 6 12 12M18 6 6 18',
  multi: 'M7 7h14v14H7z M3 17V3h14',
  single: 'M3 4h18v16H3z',
  closeAll: 'M3 16V3h13 M7 7h14v14H7z M11 11l6 6m0-6-6 6',
  save: 'M3 3h14l4 4v14H3z M7 3v6h10V3 M7 21v-8h10v8',
  discard: 'M9 5l-5 5 5 5 M4 10h10a5 5 0 0 1 0 10H9',
  lock: 'M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  file: 'M5 3h10l4 4v14H5z M15 3v5h4',
  text: 'M5 3h10l4 4v14H5z M15 3v5h4 M8 12h8M8 16h8',
  image: 'M3 4h18v16H3z M3 17l6-6 5 5 3-3 4 4 M16 8h.01',
  pdf: 'M5 3h10l4 4v14H5z M15 3v5h4 M8 17l4-7 4 7 M9 15h6',
  slides: 'M3 4h18v12H3z M12 16v5m-4 0h8 M7 8h10M7 12h6',
  audio: 'M9 18V5l11-2v13 M9 18a3 2 0 1 1-6 0 3 2 0 0 1 6 0z M20 16a3 2 0 1 1-6 0 3 2 0 0 1 6 0z',
  video: 'M3 5h13v14H3z M16 10l5-4v12l-5-4',
};

// Only application-owned paths and class names are passed to this function.
export function iconSvg(icon, className = '') {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${actionIconPaths[icon]}"/></svg>`;
}

export function setActionIcon(control, icon, label, tooltip = label, showLabel = false) {
  control.innerHTML = iconSvg(icon);
  const text = document.createElement('span');
  text.className = 'action-label';
  text.textContent = label;
  control.appendChild(text);
  control.classList.add('icon-button');
  control.classList.toggle('icon-with-label', showLabel);
  if (control.matches('button, a')) control.setAttribute('aria-label', label);
  control.removeAttribute('title');
  setIconTooltip(control, tooltip);
}

export function setIconTooltip(control, tooltip) {
  control.dataset.tooltip = tooltip;
  const wrapper = control.parentElement;
  if (wrapper?.classList.contains('reload-tooltip')) {
    wrapper.dataset.tooltip = tooltip;
    if (control.matches(':disabled')) {
      wrapper.setAttribute('role', 'group');
      wrapper.setAttribute('aria-label', tooltip);
      if (!wrapper.hasAttribute('data-saved-tabindex')) wrapper.tabIndex = 0;
      else wrapper.dataset.savedTabindex = '0';
    } else {
      wrapper.removeAttribute('role');
      wrapper.removeAttribute('aria-label');
      wrapper.removeAttribute('tabindex');
      wrapper.removeAttribute('data-saved-tabindex');
    }
  }
}

export function initActionTooltips() {
  const tooltip = document.getElementById('action-tooltip');
  const app = document.getElementById('app');
  /** @type {HTMLElement | null} */
  let owner = null;
  let timer = 0;
  let positionFrame = 0;
  const schedulePosition = () => {
    if (positionFrame) return;
    positionFrame = requestAnimationFrame(() => {
      positionFrame = 0;
      if (owner) position();
    });
  };
  const observer = new MutationObserver(schedulePosition);
  function target(node) {
    const control = node instanceof Element ? node.closest('[data-tooltip]') : null;
    return control instanceof HTMLElement ? control : null;
  }

  function hide() {
    clearTimeout(timer);
    if (positionFrame) cancelAnimationFrame(positionFrame);
    positionFrame = 0;
    observer.disconnect();
    owner?.removeAttribute('aria-describedby');
    owner = null;
    tooltip.classList.add('hidden');
    tooltip.textContent = '';
  }

  function position() {
    if (
      !owner?.isConnected ||
      owner.closest('.hidden, .is-inactive, .is-mirror, [inert]') ||
      !owner.getClientRects().length
    ) {
      hide();
      return;
    }
    const text = owner.dataset.tooltip;
    if (!text) {
      hide();
      return;
    }
    if (tooltip.textContent !== text) tooltip.textContent = text;
    const rect = owner.getBoundingClientRect();
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) {
      hide();
      return;
    }
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const group = owner.closest(
      '.sidebar-header, .file-header, .md-pre-bar, .tab-bar, .mobile-bar, .notice-banner',
    );
    const bounds = group?.getBoundingClientRect() || rect;
    const obstacles = [rect];
    // Focus returns to a header action after review. Keep its adjacent settings clickable.
    const settings = group?.nextElementSibling;
    if (settings?.matches('.file-header + .tab-format')) obstacles.push(settings.getBoundingClientRect());
    for (const control of group?.querySelectorAll('button, a, input, [tabindex="0"]') || []) {
      if (control.getClientRects().length) obstacles.push(control.getBoundingClientRect());
    }
    const centerX = rect.left + (rect.width - width) / 2;
    const centerY = rect.top + (rect.height - height) / 2;
    const candidates = [
      [centerX, rect.bottom + 4],
      [centerX, rect.top - height - 4],
      [rect.right + 4, centerY],
      [rect.left - width - 4, centerY],
    ];
    const actions = owner.closest('.sidebar-actions');
    if (actions) {
      // Stay near the folder toolbar rather than jumping below the entire sidebar header.
      const below = rect.bottom + 4;
      const shifts = obstacles
        .filter((obstacle) => obstacle.bottom > below && obstacle.top < below + height)
        .flatMap((obstacle) => [obstacle.left - width - 4, obstacle.right + 4])
        .sort((a, b) => Math.abs(a - centerX) - Math.abs(b - centerX));
      for (const x of shifts) candidates.push([x, below]);
      const row = obstacles.filter((obstacle) => obstacle.top < rect.bottom && obstacle.bottom > rect.top);
      candidates.push([Math.max(...row.map((obstacle) => obstacle.right)) + 4, centerY]);
    }
    candidates.push([centerX, bounds.bottom + 4], [centerX, bounds.top - height - 4]);
    let best = null;
    for (const [x, y] of candidates) {
      const left = Math.max(4, Math.min(x, innerWidth - width - 4));
      const top = Math.max(4, Math.min(y, innerHeight - height - 4));
      const overlap = obstacles.reduce(
        (sum, obstacle) =>
          sum +
          Math.max(0, Math.min(left + width, obstacle.right) - Math.max(left, obstacle.left)) *
            Math.max(0, Math.min(top + height, obstacle.bottom) - Math.max(top, obstacle.top)),
        0,
      );
      if (!best || overlap < best.overlap) best = { left, top, overlap };
      if (!overlap) break;
    }
    tooltip.style.left = `${best.left}px`;
    tooltip.style.top = `${best.top}px`;
  }

  function show(control) {
    if (!control) return;
    clearTimeout(timer);
    if (owner !== control) {
      hide();
      owner = control;
      control.setAttribute('aria-describedby', tooltip.id);
      tooltip.classList.remove('hidden');
      for (let node = control; node && app.contains(node); node = node.parentElement) {
        observer.observe(node, {
          childList: true,
          attributes: true,
          attributeFilter: ['class', 'inert', 'data-tooltip', 'disabled'],
        });
      }
    }
    position();
  }

  function leave() {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (owner !== document.activeElement && !owner?.matches(':hover') && !tooltip.matches(':hover')) hide();
    }, 180);
  }

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch' || !(event.target instanceof Node)) return;
    if (tooltip.contains(event.target)) {
      clearTimeout(timer);
      return;
    }
    const control = target(event.target);
    if (control && control !== target(event.relatedTarget)) show(control);
  });
  document.addEventListener('pointerout', (event) => {
    if (event.pointerType === 'touch' || !owner || !(event.target instanceof Node)) return;
    if (owner.contains(event.target) || tooltip.contains(event.target)) leave();
  });
  document.addEventListener('focusin', (event) => {
    const control = target(event.target);
    if (control) show(control);
    else hide();
  });
  document.addEventListener('focusout', leave);
  document.addEventListener(
    'click',
    (event) => {
      const control = target(event.target);
      if (control?.classList.contains('reload-tooltip') && control.querySelector(':disabled')) show(control);
      else hide();
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || event.isComposing || !owner) return;
      hide();
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  document.addEventListener('scroll', hide, true);
  app.addEventListener('transitionend', () => {
    if (owner) position();
  });
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
}
