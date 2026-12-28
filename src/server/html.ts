import type { ChangelogEntry } from './changelog.js'

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const STYLE = `
  :root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --bg: #fff; --line: #d1d9e0; --accent: #0969da; --hover: #f6f8fa;
    --button: #0969da; --button-hover: #0757ba; --done: #1a7f37; --attention: #9a6700; --danger: #cf222e; --danger-button: #cf222e; --new: #f3f8ff; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #9198a1; --bg: #0d1117; --line: #3d444d; --accent: #4493f8; --hover: #151b23;
    --button: #1f6feb; --button-hover: #1a62d4; --done: #3fb950; --attention: #d29922; --danger: #f85149; --danger-button: #da3633; --new: #111a27; } }
  body { font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); margin: 0; }
  header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--line); }
  header .spacer { flex: 1; }
  main { max-width: 1040px; margin: 24px auto; padding: 0 16px; }
  a { color: var(--accent); }
  .muted { color: var(--muted); }
  .error { color: var(--danger); }
  table { border-collapse: collapse; width: 100%; }
  td, th { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  input[type=email], input[type=password], input[type=text] { font: inherit; padding: 6px 8px; width: 280px; max-width: 100%; box-sizing: border-box; }
  input.wide { width: 36em; }
  input.days { font: inherit; padding: 6px 8px; width: 6em; box-sizing: border-box; }
  textarea { font: inherit; padding: 6px 8px; max-width: 100%; box-sizing: border-box; }
  .notice { color: var(--done); }
  .warning { border: 1px solid var(--danger); border-radius: 6px; padding: 0 12px; }
  .consent-target { font-size: 16px; }
  .consent-target code { font-weight: 600; }
  button { font: inherit; padding: 6px 12px; cursor: pointer; }
  form.inline { display: inline; }
  summary { cursor: pointer; }
  summary > h2 { display: inline-block; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  pre { padding: 8px; border: 1px solid var(--line); overflow-x: auto; }
  pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
  .badge { display: inline-block; padding: 0 7px; border: 1px solid var(--line); border-radius: 2em; font-size: 12px; font-weight: 500; line-height: 18px; color: var(--muted); white-space: nowrap; }
  .status { display: flex; gap: 8px; align-items: center; }
  .reload { display: inline-flex; padding: 4px; color: var(--muted); background: none; border: 1px solid var(--line); border-radius: 6px; }
  .reload svg { width: 16px; height: 16px; }
  .reload[aria-busy=true] svg { animation: spin 1s linear infinite; }
  ul.plain { list-style: none; padding: 0; }
  ul.plain li { padding: 2px 0; }
  button.small { padding: 1px 8px; font-size: 12px; }
  details.menu { position: relative; }
  details.menu > summary { display: inline-block; list-style: none; padding: 7px 8px; line-height: 1; border-radius: 6px; color: var(--muted); font-weight: bold; }
  details.menu > summary::-webkit-details-marker { display: none; }
  details.menu > summary:hover, details.menu[open] > summary { color: var(--fg); background: var(--hover); }
  .menu-items { position: absolute; right: 0; top: 100%; z-index: 1; margin-top: 4px; padding: 4px 0; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 4px 12px rgb(0 0 0 / 15%); white-space: nowrap; }
  .menu-items form { margin: 0; }
  .menu-items button { display: block; width: 100%; padding: 6px 12px; text-align: left; white-space: nowrap; color: inherit; background: none; border: 0; }
  .menu-items button:hover, .menu-items button:focus-visible { background: var(--hover); }
  details.menu > summary svg { display: block; width: 14px; height: 14px; }
  .menu-items.menu-confirm { width: 16rem; max-width: calc(100vw - 48px); padding: 10px 12px; white-space: normal; }
  .menu-confirm p { margin: 0 0 10px; }
  .menu-items.menu-confirm button.btn-danger { display: inline-flex; width: auto; padding: 0 12px; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  .btn { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; height: 28px; padding: 0 12px;
    font: 500 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; text-decoration: none; white-space: nowrap;
    border: 1px solid transparent; border-radius: 6px; cursor: pointer; }
  .btn:focus-visible, details.menu > summary:focus-visible, ol.steps summary:focus-visible, .dismiss:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .btn-primary { min-width: 76px; color: #fff; background: var(--button); }
  .btn-primary:hover { background: var(--button-hover); }
  .btn-secondary { color: var(--fg); background: var(--bg); border-color: var(--line); }
  .btn-secondary:hover { background: var(--hover); }
  .btn-quiet { padding: 0 8px; color: var(--accent); background: none; }
  .btn-quiet:hover { background: var(--hover); }
  .btn-danger, .menu-items.menu-confirm button.btn-danger { color: #fff; background: var(--danger-button); }
  .btn-danger:hover, .menu-items.menu-confirm button.btn-danger:hover { background: var(--danger-button); filter: brightness(0.9); }
  .confirm-actions { justify-content: flex-start; }
  table.rows { table-layout: auto; }
  table.rows td { padding: 10px 8px; vertical-align: middle; }
  table.rows tr:last-child td { border-bottom: 0; }
  .row-title { overflow-wrap: anywhere; }
  .row-title .badge { margin-left: 6px; vertical-align: 1px; }
  a.row-title { color: var(--fg); text-decoration: none; }
  a.row-title:hover { color: var(--accent); text-decoration: underline; }
  .row-meta { margin-top: 2px; font-size: 12px; color: var(--muted); }
  .row-meta a { color: inherit; font-weight: 500; text-decoration: none; white-space: nowrap; }
  .row-meta a:hover { color: var(--accent); text-decoration: underline; }
  .row-meta .sep { padding: 0 1px; }
  td.row-status { width: 24%; font-size: 13px; }
  td.row-actions { width: 1%; white-space: nowrap; }
  .actions { display: flex; gap: 6px; align-items: center; justify-content: flex-end; }
  .actions form { margin: 0; }
  .badge-progress { color: var(--accent); border-color: currentColor; }
  .badge-done { color: var(--done); border-color: currentColor; }
  .badge-attention { color: var(--attention); border-color: currentColor; }
  .badge-danger { color: var(--danger); border-color: currentColor; }
  .getting-started { position: relative; margin: 8px 0 24px; padding: 16px 20px 6px; background: var(--hover); border: 1px solid var(--line); border-radius: 8px; }
  .getting-started h2 { margin: 0 0 4px; font-size: 16px; scroll-margin-top: 24px; }
  .getting-started > p { margin: 0 32px 12px 0; color: var(--muted); }
  .try-example { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 0 12px; }
  .dismiss { position: absolute; top: 10px; right: 10px; width: 28px; height: 28px; padding: 0; font-size: 18px; line-height: 1; color: var(--muted); background: none; border: 0; border-radius: 6px; }
  .dismiss:hover { color: var(--fg); background: var(--line); }
  ol.steps { list-style: none; margin: 0; padding: 0; }
  ol.steps > li { border-top: 1px solid var(--line); }
  ol.steps summary { padding: 7px 0; }
  .step-mark { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; width: 22px; height: 22px; margin: 0 8px 0 4px; font-size: 12px; font-weight: 600; color: var(--muted); border: 1px solid var(--line); border-radius: 50%; background: var(--bg); }
  [data-state=done] .step-mark { color: var(--bg); background: var(--done); border-color: var(--done); }
  .step-title { font-weight: 600; }
  .step-title + .badge { margin-left: 2px; }
  .step-body { margin: 0 0 10px 47px; overflow-wrap: anywhere; }
  .step-body > p { margin: 0 0 6px; }
  ol.procedure { margin: 6px 0 8px; padding-left: 20px; }
  ol.procedure > li { margin: 0 0 6px; }
  .command { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: flex-start; margin: 4px 0; }
  .command pre { flex: 1 1 16em; min-width: 0; margin: 0; }
  .field-help { max-width: 44em; }
  .field-help ul { margin: 4px 0 8px; padding-left: 20px; }
  .field-note { display: block; margin-top: 4px; }
  .note { border-left: 3px solid var(--attention); padding: 2px 10px; }
  details.set-up { margin: 8px 0 24px; padding: 8px 14px; background: var(--hover); border: 1px solid var(--line); border-radius: 8px; }
  details.set-up[open] > summary { margin-bottom: 4px; }
  details.set-up .getting-started { margin: 8px 0 6px; }
  .working a { font-weight: 600; }
  .nowrap { white-space: nowrap; }
  kbd { display: inline-block; min-width: 1.4em; padding: 0 4px; font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; text-align: center; background: var(--bg); border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; }
  header nav { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
  .pill { display: inline-block; position: relative; top: -0.45em; min-width: 16px; box-sizing: border-box; margin-left: 3px; padding: 0 5px;
    font-size: 11px; font-weight: 600; line-height: 16px; text-align: center; color: #fff; background: var(--button); border-radius: 8px; }
  .changelog-intro { margin-top: -8px; }
  .changelog h2 { margin: 24px 0 6px; font-size: 12px; font-weight: 600; letter-spacing: 0.02em; color: var(--muted); }
  ol.changelog { list-style: none; margin: 0; padding: 0; }
  ul.entries { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  ul.entries > li { padding: 10px 12px 10px 13px; border-bottom: 1px solid var(--line); border-left: 3px solid transparent; }
  ul.entries > li.new { border-left-color: var(--accent); background: var(--new); }
  .entry-title { font-weight: 600; }
  .entry-title .badge { margin-left: 8px; vertical-align: 1px; }
  .badge-new { color: #fff; background: var(--button); border-color: var(--button); }
  .entry-text { margin: 2px 0 0; overflow-wrap: anywhere; }
  @media (max-width: 639px) {
    table.rows, table.rows tbody, table.rows tr, table.rows td { display: block; }
    table.rows tr { padding: 10px 0; border-bottom: 1px solid var(--line); }
    table.rows tr:last-child { border-bottom: 0; }
    table.rows td { padding: 0 4px; border: 0; }
    td.row-status, td.row-actions { width: auto; margin-top: 6px; }
    .actions { justify-content: flex-start; flex-wrap: wrap; }
    .actions details.menu { margin-left: auto; }
    .row-meta a { white-space: normal; overflow-wrap: anywhere; }
    .getting-started { padding: 14px 14px 4px; }
    .step-body { margin-left: 0; }
    details.set-up .getting-started { padding: 0; border: 0; }
    details.set-up .dismiss { top: 0; right: 0; }
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .reload[aria-busy=true] svg { animation: none; } }
`

/**
 * Keeps each collapsible section of a page open or closed as the user last left it. `applySections`
 * is global so a script that swaps in new sections can restore their state before showing them.
 */
export const SECTIONS_SCRIPT = `function applySections(root) {
  for (const details of root.querySelectorAll('details[data-section]')) {
    try {
      const state = localStorage.getItem('diffity.section:' + details.dataset.section);
      if (state === 'closed') details.open = false;
      else if (state === 'open') details.open = true;
    } catch {}
  }
}
applySections(document);
// toggle does not bubble, so one capturing listener covers every section, including ones swapped in later.
document.addEventListener('toggle', event => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.dataset.section) return;
  try { localStorage.setItem('diffity.section:' + details.dataset.section, details.open ? 'open' : 'closed'); } catch {}
}, true);
`

/**
 * The flags that show a saved notice leave the address, so a reload does not show it again. A form whose save
 * was refused comes back as the answer to its post, so the page scrolls to the error in the form's section.
 */
export const SETTINGS_SCRIPT = `if (new URLSearchParams(location.search).has('saved')) {
  const url = new URL(location.href);
  url.searchParams.delete('saved');
  url.searchParams.delete('notice');
  url.searchParams.delete('repos');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
const refused = document.querySelector('#settings-notice.error');
if (refused) refused.scrollIntoView({ block: 'center' });
`

/** A `button[data-copy]` copies the text of the element whose id it names. */
export const COPY_SCRIPT = `document.addEventListener('click', async event => {
  const button = event.target instanceof Element ? event.target.closest('button[data-copy]') : null;
  if (!button) return;
  const source = document.getElementById(button.dataset.copy);
  if (!source) return;
  const label = button.dataset.label || (button.dataset.label = button.textContent);
  try {
    await navigator.clipboard.writeText(source.textContent);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { button.textContent = label; }, 2000);
});
`

/**
 * Reloads a server-rendered page once the server runs another version than the one that rendered it. Asks
 * `/version` every minute while the tab is visible and when it becomes visible, unless loaded with
 * `data-poll="off"`; SESSIONS_SCRIPT reports the version of its refreshes through `diffityVersionSeen` instead.
 * Waits while a form field holds a change or a menu is open, and reloads at most once per version, so a
 * server that keeps answering another version cannot make the page loop.
 */
export const VERSION_SCRIPT = `(() => {
  const TICK_MS = 60000;
  const KEY = 'diffity.reloaded-for-version';
  const meta = document.querySelector('meta[name="diffity-version"]');
  const current = meta ? meta.content : '';
  const poll = !(document.currentScript && document.currentScript.dataset.poll === 'off');
  let pending = '';

  const changed = () => [...document.querySelectorAll('input, textarea, select')].some(field => {
    if (field instanceof HTMLSelectElement) return [...field.options].some(option => option.selected !== option.defaultSelected);
    if (field.type === 'checkbox' || field.type === 'radio') return field.checked !== field.defaultChecked;
    return field.value !== field.defaultValue;
  });
  const busy = () => changed() || !!document.querySelector('details.menu[open]');

  const tryReload = () => {
    if (!pending || busy()) return;
    try {
      let reloaded = [];
      try { reloaded = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch {}
      if (!Array.isArray(reloaded)) reloaded = [];
      if (reloaded.includes(pending)) return;
      sessionStorage.setItem(KEY, JSON.stringify([...reloaded, pending]));
    } catch {
      return;
    }
    location.reload();
  };
  const seen = version => {
    if (!current || typeof version !== 'string' || !version || version === current) return;
    pending = version;
    tryReload();
  };
  window.diffityVersionSeen = seen;

  const check = async () => {
    if (document.visibilityState !== 'visible') return;
    tryReload();
    if (!poll) return;
    try {
      const res = await fetch('/version', { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
      if (!res.ok) return;
      const body = await res.json();
      seen(body && body.version);
    } catch {}
  };
  setInterval(check, TICK_MS);
  document.addEventListener('visibilitychange', check);
})();
`

/** Also runs in the browser, inside SESSIONS_SCRIPT, so it stays free of anything outside itself. */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds} s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  return `${Math.floor(seconds / 3600)} h ago`
}

/** How long ago, for a time in a list; also runs in the browser, inside SESSIONS_SCRIPT. */
export function formatRelative(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  if (days < 45) return `${days} d ago`
  if (days < 365) return `${Math.floor(days / 30)} mo ago`
  return `${Math.floor(days / 365)} y ago`
}

/** A `<time>` that says how long ago `iso` was, with the time itself as its tooltip; SESSIONS_SCRIPT keeps it current. */
export function relativeTime(iso: string, now: number): string {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) {
    return escapeHtml(iso)
  }
  const absolute = new Date(at).toISOString().slice(0, 16).replace('T', ' ')
  return `<time datetime="${escapeHtml(new Date(at).toISOString())}" title="${absolute} UTC" data-relative>${formatRelative(now - at)}</time>`
}

export const TRASH_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M11 1.75V3h2.25a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1 0-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75ZM4.496 6.675l.66 6.6a.25.25 0 0 0 .249.225h5.19a.25.25 0 0 0 .249-.225l.66-6.6a.75.75 0 0 1 1.492.149l-.66 6.6A1.748 1.748 0 0 1 10.595 15h-5.19a1.75 1.75 0 0 1-1.741-1.575l-.66-6.6a.75.75 0 1 1 1.492-.15ZM6.5 1.75V3h3V1.75a.25.25 0 0 0-.25-.25h-2.5a.25.25 0 0 0-.25.25Z"/></svg>`

const RELOAD_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 2.5a5.5 5.5 0 0 0-5.3 4H1.2A7 7 0 0 1 13 3.1V1.5a.75.75 0 0 1 1.5 0v4a.75.75 0 0 1-.75.75h-4a.75.75 0 0 1 0-1.5h2.1A5.5 5.5 0 0 0 8 2.5Zm-6.5 8.25a.75.75 0 0 1 .75-.75h4a.75.75 0 0 1 0 1.5H4.2A5.5 5.5 0 0 0 13.3 9.5h1.5A7 7 0 0 1 3 12.9v1.6a.75.75 0 0 1-1.5 0Z"/></svg>`

/** The line above the sessions page's sections: how old its GitHub data is, and a button to ask again. */
export function sessionsStatus(fetchedAt: number, now: number): string {
  return (
    `<p class="status"><span class="muted" id="sessions-age">Updated ${formatAge(now - fetchedAt)}</span>` +
    '<span class="error" id="sessions-error" hidden>Update failed · retrying</span>' +
    '<span class="error" id="sessions-signed-out" hidden>Signed out · reload to sign in again</span>' +
    `<button type="button" class="reload" id="sessions-reload" title="Reload" aria-label="Reload">${RELOAD_ICON}</button></p>`
  )
}

/**
 * Keeps the sessions page current without reloading it: swaps in `/sessions/body` every minute while the tab
 * is visible, and from GitHub rather than the server's cache when the reload button asks. Needs SECTIONS_SCRIPT.
 * Closes a row's open menu on a click outside it or on Escape. Keeps the rows' "… ago" times current.
 *
 * An expired IAP sign-in answers with a redirect to Google, which a fetch cannot follow; only reloading the page
 * signs in again. That happens on its own unless the reader is typing or away, and at most once per page load.
 * The flag that shows the deleted notice leaves the address, so a reload does not show it again.
 */
export const SESSIONS_SCRIPT = `(() => {
  if (new URLSearchParams(location.search).has('deleted')) {
    const url = new URL(location.href);
    url.searchParams.delete('deleted');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  const AUTO_MS = 60000;
  const container = document.getElementById('sessions');
  const age = document.getElementById('sessions-age');
  const error = document.getElementById('sessions-error');
  const reload = document.getElementById('sessions-reload');
  const signedOutNote = document.getElementById('sessions-signed-out');
  if (!container || !age || !error || !reload || !signedOutNote) return;
  let loadedAt = Date.now();
  let inFlight = false;
  let failed = false;
  let signedOut = false;
  let reloaded = false;

  const typing = () => {
    const active = document.activeElement;
    return !!active && (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName));
  };
  const signOut = () => {
    signedOut = true;
    if (!reloaded && document.visibilityState === 'visible' && !typing()) {
      reloaded = true;
      location.reload();
      return;
    }
    age.hidden = true;
    signedOutNote.hidden = false;
  };

  const formatAge = ${formatAge.toString()};
  const formatRelative = ${formatRelative.toString()};
  const tick = () => {
    const fetchedAt = Date.parse(container.dataset.fetchedAt || '');
    if (!Number.isNaN(fetchedAt)) age.textContent = 'Updated ' + formatAge(Date.now() - fetchedAt);
    for (const time of container.querySelectorAll('time[data-relative]')) {
      const at = Date.parse(time.dateTime);
      if (!Number.isNaN(at)) time.textContent = formatRelative(Date.now() - at);
    }
  };

  const showUnread = header => {
    const link = document.getElementById('changelog-link');
    const count = Number(header);
    if (!link || header === null || !Number.isSafeInteger(count)) return;
    let pill = link.querySelector('.pill');
    if (count <= 0) {
      if (pill) pill.remove();
      return;
    }
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'pill';
      link.append(pill);
    }
    pill.textContent = String(count);
    pill.setAttribute('aria-label', count + ' new');
    pill.title = count + ' new';
  };

  // A step of the guide stays as the reader left it until its state changes; the next step then opens.
  const keepSteps = content => {
    for (const step of content.querySelectorAll('details[data-step]')) {
      const shown = container.querySelector('details[data-step="' + step.dataset.step + '"]');
      if (shown && shown.dataset.state === step.dataset.state) step.open = shown.open;
    }
  };

  const openMenu = () => container.querySelector('details.menu[open]');
  document.addEventListener('click', event => {
    const menu = openMenu();
    if (menu && !menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    const menu = openMenu();
    if (event.key !== 'Escape' || !menu) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });

  const refresh = async fresh => {
    if (inFlight || signedOut) return;
    // Swapping the content would take focus from the control a keyboard user is on, or close an open menu;
    // the next tick tries again. Asked again after the answer came, since either can happen while it loads.
    const inUse = () => !fresh && (container.contains(document.activeElement) || !!openMenu());
    if (inUse()) return;
    inFlight = true;
    reload.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch('/sessions/body' + (fresh ? '?fresh=1' : ''), { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
      if (res.type === 'opaqueredirect' || res.status === 401) {
        signOut();
        return;
      }
      // Before the status check: a failed refresh still names the version that answered it.
      if (typeof window.diffityVersionSeen === 'function') window.diffityVersionSeen(res.headers.get('X-Version'));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const template = document.createElement('template');
      template.innerHTML = await res.text();
      if (inUse()) return;
      applySections(template.content);
      keepSteps(template.content);
      container.replaceChildren(template.content);
      const fetchedAt = res.headers.get('X-Fetched-At');
      if (fetchedAt) container.dataset.fetchedAt = fetchedAt;
      showUnread(res.headers.get('X-Changelog-Unread'));
      loadedAt = Date.now();
      failed = false;
    } catch {
      failed = true;
    } finally {
      inFlight = false;
      reload.removeAttribute('aria-busy');
      error.hidden = !failed || signedOut;
      tick();
    }
  };

  const due = () => failed || Date.now() - loadedAt >= AUTO_MS;
  reload.addEventListener('click', () => {
    if (signedOut) location.reload();
    else refresh(true);
  });
  setInterval(() => {
    tick();
    if (document.visibilityState === 'visible' && due()) refresh(false);
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (signedOut) signOut();
    else if (due()) refresh(false);
  });
})();
`

export function page(input: {
  title: string
  body: string
  user?: { email: string } | null
  /** The server's version, which the version script compares with the one it is serving now. */
  version: string
  /** Changelog entries the user has not seen. */
  changelogUnread?: number
}): string {
  const nav = input.user
    ? `<nav aria-label="Pages"><a href="/">Sessions</a><a href="/settings">Settings</a><a href="/changelog" id="changelog-link">Changelog${changelogPill(input.changelogUnread ?? 0)}</a></nav>
       <span class="spacer"></span>
       <span class="muted">${escapeHtml(input.user.email)}</span>
       <form class="inline" method="post" action="/logout"><button type="submit">Sign out</button></form>`
    : '<span class="spacer"></span>'
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="diffity-version" content="${escapeHtml(input.version)}">
<title>${escapeHtml(input.title)} · diffity</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>${STYLE}</style>
</head>
<body>
<header><strong>diffity</strong>${nav}</header>
<main>${input.body}</main>
</body>
</html>`
}

/** The unread count after the header's Changelog link; nothing when there is none. SESSIONS_SCRIPT builds the same. */
function changelogPill(count: number): string {
  return count > 0
    ? `<span class="pill" aria-label="${count} new" title="${count} new">${count}</span>`
    : ''
}

/** The changelog page's entries by date, those newer than `seenId` marked new. */
export function changelogBody(entries: ChangelogEntry[], seenId: number): string {
  const unread = entries.filter(entry => entry.id > seenId).length
  const days = new Map<string, ChangelogEntry[]>()
  for (const entry of entries) {
    days.set(entry.date, [...(days.get(entry.date) ?? []), entry])
  }
  const sections = [...days]
    .map(
      ([date, dayEntries]) => `
    <li><h2><time datetime="${escapeHtml(date)}">${escapeHtml(formatDay(date))}</time></h2>
      <ul class="entries">${dayEntries
        .map(entry => {
          const isNew = entry.id > seenId
          return `
        <li${isNew ? ' class="new"' : ''}><div class="entry-title">${escapeHtml(entry.title)}${isNew ? '<span class="badge badge-new">New</span>' : ''}</div>
          <p class="entry-text">${escapeHtml(entry.text)}</p></li>`
        })
        .join('')}
      </ul></li>`,
    )
    .join('')
  return `<h1>Changelog</h1>
    <p class="muted changelog-intro">What changed in diffity, newest first.${unread > 0 ? ` ${unread} new since you last looked.` : ''}</p>
    <ol class="changelog">${sections}
    </ol>`
}

function formatDay(date: string): string {
  const at = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(at)
    ? date
    : new Date(at).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
}
