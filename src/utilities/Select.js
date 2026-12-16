// App-wide replacement for native <select> menus. The original select stays in
// the DOM (visually hidden) so existing `.value` reads and `change` listeners
// keep working; the button + listbox are just a themed front end for it.
//
// Usage: add class="app-select" to a <select>, then call initAppSelects().
// Add data-app-select-align="up" when the menu has to open upwards (footers).

const instances = new WeakMap();

function enhance(select) {
  if (instances.has(select)) return instances.get(select);
  const wrap = document.createElement('span');
  wrap.className = 'app-select';
  if (select.dataset.appSelectAlign === 'up') wrap.classList.add('app-select-up');
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);
  select.classList.add('app-select-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'app-select-button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = '<span class="app-select-value"></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>';
  const label = button.firstElementChild;

  const menu = document.createElement('div');
  menu.className = 'app-select-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', select.getAttribute('aria-label') || 'Options');

  let open = false;

  const sync = () => {
    const option = select.selectedOptions[0];
    label.textContent = option ? option.textContent.trim() : '';
    for (const item of menu.children) {
      item.setAttribute('aria-selected', String(item.dataset.value === select.value));
    }
  };

  const close = ({ focus = false } = {}) => {
    if (!open) return;
    open = false;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (focus) button.focus();
  };

  const choose = value => {
    const changed = select.value !== value;
    select.value = value;
    if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
    close({ focus: true });
  };

  const openMenu = () => {
    if (open) return;
    open = true;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    sync();
    document.addEventListener('pointerdown', outside, true);
    const current = menu.querySelector('[aria-selected="true"]') || menu.firstElementChild;
    current?.focus({ preventScroll: true });
  };

  function outside(event) {
    if (!wrap.contains(event.target)) close();
  }

  const build = () => {
    menu.replaceChildren();
    for (const option of select.options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'app-select-option';
      item.dataset.value = option.value;
      item.setAttribute('role', 'option');
      item.textContent = option.textContent.trim();
      item.disabled = option.disabled;
      item.addEventListener('click', () => choose(option.value));
      menu.appendChild(item);
    }
    sync();
  };

  button.addEventListener('click', () => {
    if (open) close({ focus: true });
    else { build(); openMenu(); }
  });

  button.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    build();
    openMenu();
  });

  menu.addEventListener('keydown', event => {
    const items = [...menu.querySelectorAll('.app-select-option:not([disabled])')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ focus: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
      next?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      document.activeElement?.click();
    } else if (event.key === 'Tab') {
      close();
    }
  });

  // A programmatic value change (saved preference, preset…) must move the label.
  select.addEventListener('change', sync);

  wrap.appendChild(button);
  wrap.appendChild(menu);
  sync();
  const api = { select, sync, close };
  instances.set(select, api);
  return api;
}

export function initAppSelects(root = document) {
  for (const select of root.querySelectorAll('select.app-select')) enhance(select);
}

export function syncAppSelects(root = document) {
  for (const select of root.querySelectorAll('select.app-select')) instances.get(select)?.sync();
}
