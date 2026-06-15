// =============================================================================
// NotesApp — Frontend Logic (Vanilla JS, Tauri v2 IPC)
// =============================================================================
//
// CRITICAL: This project has NO bundler. We use window.__TAURI__ globals
// injected by Tauri when "withGlobalTauri": true is set in tauri.conf.json.
// Standard ES imports like `import { invoke } from '@tauri-apps/api/core'`
// DO NOT work without a bundler — the browser cannot resolve bare specifiers.
//
// =============================================================================

// ─── Tauri API references from the injected global ──────────────────────────
const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen }                 = window.__TAURI__.event;
const { getCurrentWindow }       = window.__TAURI__.window;

// ─── DOM references ─────────────────────────────────────────────────────────
const noteList        = document.getElementById('note-list');
const searchInput     = document.getElementById('search-input');
const newNoteBtn      = document.getElementById('new-note');
const titleInput      = document.getElementById('note-title');
const noteBody        = document.getElementById('note-body');
const statusEl        = document.getElementById('status');
const deleteBtn       = document.getElementById('delete-btn');
const codeBtn         = document.getElementById('btn-code-block');
const imgBtn          = document.getElementById('btn-insert-img');
const imgUpload       = document.getElementById('img-upload');
const ctxMenu         = document.getElementById('ctx-menu');
const ctxDelete       = document.getElementById('ctx-delete');
const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
const sidebar         = document.getElementById('sidebar');

// ─── State ──────────────────────────────────────────────────────────────────
let currentNoteId   = null;
let allNotes        = [];
let saveTimer       = null;
let isSaving        = false;
let ctxTargetNoteId = null;  // note ID targeted by right-click menu
let sidebarVisible  = true;  // track sidebar visibility state

// =============================================================================
// §1  TITLEBAR WINDOW CONTROLS
// =============================================================================

const appWindow = getCurrentWindow();

document.getElementById('btn-minimize').addEventListener('click', (e) => {
  e.stopPropagation();
  appWindow.minimize().catch(err => console.error('minimize failed:', err));
});

document.getElementById('btn-maximize').addEventListener('click', async (e) => {
  e.stopPropagation();
  try {
    const maximized = await appWindow.isMaximized();
    if (maximized) {
      await appWindow.unmaximize();
    } else {
      await appWindow.maximize();
    }
  } catch (err) {
    console.error('maximize toggle failed:', err);
  }
});

document.getElementById('btn-close').addEventListener('click', (e) => {
  e.stopPropagation();
  appWindow.close().catch(err => console.error('close failed:', err));
});


// =============================================================================
// §2  STATUS DISPLAY
// =============================================================================

function setStatus(msg) {
  statusEl.textContent = msg;
  setTimeout(() => {
    if (statusEl.textContent === msg) statusEl.textContent = '';
  }, 2500);
}

/** Silently update the active note's preview in the sidebar without re-rendering. */
function updateSidebarNotePreview(note) {
  // Update the allNotes array
  const idx = allNotes.findIndex(n => n.id === note.id);
  if (idx >= 0) {
    allNotes[idx] = note;
  } else {
    allNotes.push(note);
  }

  // Find the active note item in the DOM and update its preview text silently
  const activeItem = noteList.querySelector('li.active');
  if (activeItem) {
    const previewEl = activeItem.querySelector('.note-item-preview');
    if (previewEl) {
      const newPreview = stripHtml(note.content).substring(0, 60) || 'Empty note';
      previewEl.textContent = newPreview;
    }
  }
}

// =============================================================================
// §2a SIDEBAR TOGGLE
// =============================================================================

function toggleSidebar() {
  sidebarVisible = !sidebarVisible;
  if (sidebarVisible) {
    sidebar.classList.remove('collapsed');
    toggleSidebarBtn.classList.remove('collapsed');
    localStorage.setItem('sidebarVisible', 'true');
  } else {
    sidebar.classList.add('collapsed');
    toggleSidebarBtn.classList.add('collapsed');
    localStorage.setItem('sidebarVisible', 'false');
  }
}


// =============================================================================
// §3  NOTE CRUD
// =============================================================================

async function fetchNotes() {
  try {
    allNotes = await invoke('list_notes');
    renderSidebar();
  } catch (e) {
    console.error('list_notes failed:', e);
  }
}

function renderSidebar() {
  const q = searchInput.value.toLowerCase();
  noteList.innerHTML = '';

  const filtered = allNotes.filter(n =>
    n.title.toLowerCase().includes(q) ||
    stripHtml(n.content).toLowerCase().includes(q)
  );

  if (filtered.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-note-msg';
    li.textContent = q ? 'No matches' : 'No notes yet';
    li.style.cursor = 'default';
    noteList.appendChild(li);
    return;
  }

  filtered.forEach(n => {
    const li = document.createElement('li');
    if (n.id === currentNoteId) li.classList.add('active');

    const t = document.createElement('span');
    t.className = 'note-item-title';
    t.textContent = n.title || 'Untitled';

    const p = document.createElement('span');
    p.className = 'note-item-preview';
    p.textContent = stripHtml(n.content).substring(0, 60) || 'Empty note';

    li.appendChild(t);
    li.appendChild(p);
    li.addEventListener('click', () => openNote(n.id));

    // Right-click context menu on each note item
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      ctxTargetNoteId = n.id;
      ctxMenu.style.left = e.clientX + 'px';
      ctxMenu.style.top  = e.clientY + 'px';
      ctxMenu.classList.remove('hidden');
    });

    noteList.appendChild(li);
  });
}

/** Strip HTML tags to get plain text for search/preview. */
function stripHtml(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return tmp.textContent || '';
}

async function openNote(id) {
  if (currentNoteId) await saveNow();
  try {
    const note = await invoke('load_note', { id: id });
    currentNoteId = note.id;
    titleInput.value = note.title;
    noteBody.innerHTML = note.content;
    highlightAllCodeBlocks();
    renderSidebar();
    setStatus('Loaded');
  } catch (e) {
    console.error('load_note failed:', e);
    setStatus('Load error');
  }
}

async function createNew() {
  if (currentNoteId) await saveNow();
  currentNoteId = null;
  titleInput.value = '';
  noteBody.innerHTML = '';
  titleInput.focus();
  renderSidebar();
  setStatus('New note');
}

async function deleteNote() {
  if (!currentNoteId) return;
  try {
    await invoke('delete_note', { id: currentNoteId });
    currentNoteId = null;
    titleInput.value = '';
    noteBody.innerHTML = '';
    await fetchNotes();
    setStatus('Deleted');
  } catch (e) {
    console.error('delete_note failed:', e);
  }
}


// =============================================================================
// §4  DEBOUNCED AUTO-SAVE (500ms after last keystroke)
// =============================================================================

function queueSave() {
  clearTimeout(saveTimer);
  setStatus('Editing…');
  saveTimer = setTimeout(saveNow, 500);
}

async function saveNow() {
  clearTimeout(saveTimer);
  if (isSaving) return;

  const title   = titleInput.value.trim();
  const content = getCleanContent();

  // Skip saving completely empty notes
  if (!title && !content.replace(/<br\s*\/?>/gi, '').trim()) return;

  isSaving = true;
  setStatus('Saving…');

  try {
    const saved = await invoke('save_note', {
      id: currentNoteId,
      title: title || 'Untitled',
      content: content,
    });
    currentNoteId = saved.id;
    setStatus('Saved');
    updateSidebarNotePreview(saved);
  } catch (e) {
    console.error('save_note failed:', e);
    setStatus('Save error');
  } finally {
    isSaving = false;
  }
}

/**
 * Return editor innerHTML with syntax-highlighting spans stripped out.
 * We store clean HTML so highlighting doesn't compound on each save cycle.
 */
function getCleanContent() {
  const clone = noteBody.cloneNode(true);
  clone.querySelectorAll('pre code [class^="syn-"]').forEach(span => {
    span.replaceWith(document.createTextNode(span.textContent));
  });
  clone.normalize();
  return clone.innerHTML;
}


// =============================================================================
// §5  IMAGE HANDLING (paste / drop / button → Rust IPC → asset:// URL)
// =============================================================================

/**
 * Take an image File, send its bytes to Rust for disk persistence,
 * then insert an <img> tag pointing to the asset:// URL.
 */
async function handleImageFile(file) {
  try {
    setStatus('Saving image…');
    const buffer = await file.arrayBuffer();
    const bytes  = Array.from(new Uint8Array(buffer));
    const ext    = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');

    // IPC → Rust saves binary and returns absolute path
    const savedPath = await invoke('save_image', { data: bytes, extension: ext });

    // Convert local path → asset:// URL for the webview
    const assetUrl = convertFileSrc(savedPath);

    insertHtmlAtCursor('<img src="' + assetUrl + '" alt="image" /><br>');
    queueSave();
    setStatus('Image inserted');
  } catch (e) {
    console.error('Image save failed:', e);
    setStatus('Image error');
  }
}

/** Clipboard paste — detect images or force plain-text in code blocks. */
noteBody.addEventListener('paste', (e) => {
  const items = e.clipboardData ? e.clipboardData.items : null;
  if (!items) return;

  // Check for image blobs first
  for (let i = 0; i < items.length; i++) {
    if (items[i].type.startsWith('image/')) {
      e.preventDefault();
      handleImageFile(items[i].getAsFile());
      return;
    }
  }

  // If inside a code block, force plain-text paste (strip HTML formatting)
  if (isInsideCodeBlock()) {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    insertPlainTextAtCursor(text);
    queueSave();
  }
});

/** Drag-and-drop images onto the editor. */
noteBody.addEventListener('dragover', (e) => e.preventDefault());
noteBody.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer && e.dataTransfer.files) {
    for (let i = 0; i < e.dataTransfer.files.length; i++) {
      const file = e.dataTransfer.files[i];
      if (file.type.startsWith('image/')) {
        handleImageFile(file);
      }
    }
  }
});

/** Toolbar image button → file picker. */
imgBtn.addEventListener('click', (e) => {
  e.preventDefault();
  imgUpload.click();
});
imgUpload.addEventListener('change', () => {
  if (imgUpload.files[0]) handleImageFile(imgUpload.files[0]);
  imgUpload.value = '';
});

// =============================================================================
// §5a  IMAGE RESIZING (drag to resize)
// =============================================================================

let resizingImage = null;
let startX = 0;
let startY = 0;
let startWidth = 0;
let startHeight = 0;

noteBody.addEventListener('mousedown', (e) => {
  if (e.target.tagName === 'IMG') {
    resizingImage = e.target;
    startX = e.clientX;
    startY = e.clientY;
    startWidth = resizingImage.width || resizingImage.offsetWidth;
    startHeight = resizingImage.height || resizingImage.offsetHeight;
    resizingImage.classList.add('resizing');
    resizingImage.style.cursor = 'nwse-resize';
    e.preventDefault();
  }
});

document.addEventListener('mousemove', (e) => {
  if (!resizingImage) return;

  const deltaX = e.clientX - startX;
  const deltaY = e.clientY - startY;

  const newWidth = Math.max(50, startWidth + deltaX);
  const newHeight = Math.max(50, startHeight + deltaY);

  resizingImage.style.width = newWidth + 'px';
  resizingImage.style.height = newHeight + 'px';
  resizingImage.style.maxWidth = 'none';
});

document.addEventListener('mouseup', () => {
  if (resizingImage) {
    resizingImage.classList.remove('resizing');
    resizingImage.style.cursor = 'pointer';
    queueSave();
    resizingImage = null;
  }
});


// =============================================================================
// §6  CODE BLOCKS (<pre><code>)
// =============================================================================

/** Insert a new code block at the cursor. */
codeBtn.addEventListener('click', (e) => {
  e.preventDefault();
  noteBody.focus();

  // Insert a code block with a zero-width space so the cursor can enter it
  insertHtmlAtCursor('<pre><code>\u200B</code></pre><p><br></p>');

  // Move cursor inside the new <code> element
  const allCodes = noteBody.querySelectorAll('pre code');
  if (allCodes.length > 0) {
    const lastCode = allCodes[allCodes.length - 1];
    const range = document.createRange();
    const sel   = window.getSelection();
    range.selectNodeContents(lastCode);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  queueSave();
});

/**
 * Keyboard overrides when cursor is inside a code block:
 *   Tab   → insert 2 spaces (not shift focus)
 *   Enter → insert newline (not create <div>)
 *   Ctrl+B/I/U → blocked (no formatting in code)
 */
noteBody.addEventListener('keydown', (e) => {
  if (!isInsideCodeBlock()) return;

  if (e.key === 'Tab') {
    e.preventDefault();
    insertPlainTextAtCursor('  ');
    queueSave();
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    insertPlainTextAtCursor('\n');
    queueSave();
    return;
  }

  // Block formatting shortcuts inside code blocks
  if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
    e.preventDefault();
  }
});


// =============================================================================
// §7  TOOLBAR — formatting commands, dropdowns & active state tracking
// =============================================================================

// ── New DOM references ──
const highlightBtn = document.getElementById('btn-highlight');
const headingBtn   = document.getElementById('btn-heading');
const headingPopup = document.getElementById('heading-popup');
const listBtn      = document.getElementById('btn-list');
const listPopup    = document.getElementById('list-popup');
const HIGHLIGHT_COLOR = 'rgba(224, 175, 104, 0.25)';

// Prevent toolbar clicks from stealing focus from the editor.
// This is critical — without it, execCommand fails because the
// selection is lost when focus moves to the button.
document.getElementById('toolbar').addEventListener('mousedown', (e) => {
  e.preventDefault();
});

// ── Toggle commands (Bold, Italic, Underline) ──
document.querySelectorAll('.tb[data-cmd]').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    if (isInsideCodeBlock()) return;
    document.execCommand(btn.dataset.cmd, false, null);
    updateToolbarState();
    queueSave();
  });
});

// ── Highlight toggle ──
// ── Highlight toggle ──
highlightBtn.addEventListener('click', (e) => {
  e.preventDefault();
  if (isInsideCodeBlock()) return;

  const isActive = highlightBtn.classList.contains('active');
  const sel = window.getSelection();

  if (isActive) {
    // Force remove background color from parent elements
    if (sel.rangeCount > 0) {
      let n = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
      while (n && n !== noteBody && n !== document.body) {
        if (n.style && n.style.backgroundColor) {
          n.style.backgroundColor = '';
          if (!n.getAttribute('style')) n.removeAttribute('style');
        }
        n = n.parentNode;
      }
      let f = sel.focusNode.nodeType === 3 ? sel.focusNode.parentNode : sel.focusNode;
      while (f && f !== noteBody && f !== document.body) {
        if (f.style && f.style.backgroundColor) {
          f.style.backgroundColor = '';
          if (!f.getAttribute('style')) f.removeAttribute('style');
        }
        f = f.parentNode;
      }
    }
    // Also instruct the browser to remove background color for any child/future text
    document.execCommand('backColor', false, 'transparent');
    document.execCommand('hiliteColor', false, 'transparent');
  } else {
    document.execCommand('backColor', false, HIGHLIGHT_COLOR);
    document.execCommand('hiliteColor', false, HIGHLIGHT_COLOR);
  }
  updateToolbarState();
  queueSave();
});

// ── Heading dropdown ──
headingBtn.addEventListener('click', (e) => {
  e.preventDefault();
  listPopup.classList.add('hidden');
  headingPopup.classList.toggle('hidden');
});

document.querySelectorAll('#heading-popup .tb-popup-item').forEach(item => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    if (isInsideCodeBlock()) return;
    const tag = item.dataset.heading;
    
    // In Chromium contenteditable, 'div' is the safest "normal text" block
    if (tag === 'p' || tag === 'div') {
      document.execCommand('formatBlock', false, 'DIV');
    } else {
      document.execCommand('formatBlock', false, tag); // e.g. H1
    }
    
    headingPopup.classList.add('hidden');
    updateToolbarState();
    queueSave();
  });
});

// ── List dropdown ──
listBtn.addEventListener('click', (e) => {
  e.preventDefault();
  headingPopup.classList.add('hidden');
  listPopup.classList.toggle('hidden');
});

document.querySelectorAll('#list-popup .tb-popup-item').forEach(item => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    if (isInsideCodeBlock()) return;
    document.execCommand(item.dataset.list, false, null);
    listPopup.classList.add('hidden');
    updateToolbarState();
    queueSave();
  });
});

// ── Close dropdowns on outside click or Escape ──
document.addEventListener('click', (e) => {
  if (!e.target.closest('.tb-dropdown')) {
    headingPopup.classList.add('hidden');
    listPopup.classList.add('hidden');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    headingPopup.classList.add('hidden');
    listPopup.classList.add('hidden');
  }
});

// ── Active state tracking ──
function updateToolbarState() {
  const sel = window.getSelection();

  // Heading state - walk up from cursor to find block element
  let currentBlock = 'p'; // default
  let inHeading = false;
  if (sel && sel.anchorNode) {
    let node = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
    while (node && node !== noteBody && node !== document.body) {
      const tag = node.nodeName.toLowerCase();
      if (/^h[1-4]$/.test(tag)) {
        currentBlock = tag;
        inHeading = true;
        break;
      }
      if (tag === 'p' || tag === 'div' || tag === 'li') {
        currentBlock = tag === 'li' ? 'p' : tag;
        break;
      }
      node = node.parentNode;
    }
  }

  headingBtn.classList.toggle('active', /^h[1-4]$/.test(currentBlock));
  document.querySelectorAll('#heading-popup .tb-popup-item').forEach(item => {
    const isMatch = item.dataset.heading === currentBlock || (currentBlock === 'p' && item.dataset.heading === 'p');
    item.classList.toggle('active', isMatch);
  });

  // Toggle commands: bold, italic, underline
  document.querySelectorAll('.tb[data-cmd]').forEach(btn => {
    try {
      let state = document.queryCommandState(btn.dataset.cmd);
      
      // Fix: Headings natively compute as bold. Only light up "Bold" if there is an explicit <b>/<strong>.
      if (btn.dataset.cmd === 'bold' && inHeading) {
         let hasExplicitBold = false;
         let n = sel && sel.anchorNode && sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : (sel ? sel.anchorNode : null);
         while (n && n !== noteBody && !/^h[1-4]$/i.test(n.nodeName)) {
           if (n.nodeName === 'B' || n.nodeName === 'STRONG') {
             hasExplicitBold = true;
             break;
           }
           // Check if it's explicitly styled inline (just in case)
           if (n.style && (n.style.fontWeight === 'bold' || parseInt(n.style.fontWeight || 0) >= 600)) {
             hasExplicitBold = true;
             break;
           }
           n = n.parentNode;
         }
         state = hasExplicitBold;
      }
      
      btn.classList.toggle('active', state);
    } catch (e) {}
  });

  // Highlight state
  let hasHighlight = false;
  if (sel && sel.anchorNode) {
    let node = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
    while (node && node !== noteBody && node !== document.body) {
      if (node.nodeType === 1 && node.style && node.style.backgroundColor) {
        const bg = node.style.backgroundColor.toLowerCase().replace(/\s+/g, '');
        if (bg && bg !== 'transparent' && bg !== 'rgba(0,0,0,0)' && bg !== 'inherit' && bg !== 'initial') {
          hasHighlight = true;
          break;
        }
      }
      node = node.parentNode;
    }
  }
  highlightBtn.classList.toggle('active', hasHighlight);

  // List state
  try {
    const isUl = document.queryCommandState('insertUnorderedList');
    const isOl = document.queryCommandState('insertOrderedList');
    listBtn.classList.toggle('active', isUl || isOl);

    document.querySelectorAll('#list-popup .tb-popup-item').forEach(item => {
      try {
        item.classList.toggle('active', document.queryCommandState(item.dataset.list));
      } catch (e) {}
    });
  } catch (e) {}
}

// Update toolbar state whenever the selection, click or content changes
document.addEventListener('selectionchange', () => {
  if (document.activeElement === noteBody || noteBody.contains(document.activeElement)) {
    updateToolbarState();
  }
});
noteBody.addEventListener('input', updateToolbarState);
noteBody.addEventListener('click', updateToolbarState);
noteBody.addEventListener('keyup', updateToolbarState);


// =============================================================================
// §8  SYNTAX HIGHLIGHTING — zero-dep regex tokenizer
// =============================================================================

/**
 * Minimal syntax highlighter. Wraps tokens in <span class="syn-*">.
 * Handles: keywords, strings, comments, numbers, function calls, types.
 */
function highlightSyntax(text) {
  // Escape HTML entities
  let src = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Tokenize in priority order (comments and strings first to prevent
  // keywords from being highlighted inside them)
  const tokens = [];
  let id = 0;

  // Extract comments and strings first, replace with placeholders
  // Block comments
  src = src.replace(/(\/\*[\s\S]*?\*\/)/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-cmt">' + m + '</span>' });
    return key;
  });
  // Line comments
  src = src.replace(/(\/\/[^\n]*)/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-cmt">' + m + '</span>' });
    return key;
  });
  // Hash comments (Python, etc.)
  src = src.replace(/(#[^\n]*)/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-cmt">' + m + '</span>' });
    return key;
  });
  // Double-quoted strings
  src = src.replace(/("(?:\\.|[^"\\])*")/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-str">' + m + '</span>' });
    return key;
  });
  // Single-quoted strings
  src = src.replace(/('(?:\\.|[^'\\])*')/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-str">' + m + '</span>' });
    return key;
  });
  // Backtick strings
  src = src.replace(/(`(?:\\.|[^`\\])*`)/g, (m) => {
    const key = `__TOK${id++}__`;
    tokens.push({ key, html: '<span class="syn-str">' + m + '</span>' });
    return key;
  });

  // Numbers
  src = src.replace(/\b(\d+\.?\d*(?:e[+-]?\d+)?)\b/gi, '<span class="syn-num">$1</span>');

  // Keywords (JS/TS/Rust/Python/Go)
  src = src.replace(/\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|throw|try|catch|finally|class|extends|import|export|from|default|async|await|yield|of|in|typeof|instanceof|void|delete|this|super|true|false|null|undefined|fn|pub|use|mod|struct|enum|impl|trait|match|loop|mut|ref|self|Self|crate|type|static|unsafe|move|def|elif|lambda|with|as|pass|raise|except|print|range|func|package|go|defer|chan|select|interface)\b/g, '<span class="syn-kw">$1</span>');

  // Types (PascalCase)
  src = src.replace(/\b([A-Z][a-zA-Z0-9]+)\b/g, '<span class="syn-type">$1</span>');

  // Function calls
  src = src.replace(/\b([a-zA-Z_]\w*)\s*(?=\()/g, '<span class="syn-fn">$1</span>');

  // Restore comment/string tokens
  for (const tok of tokens) {
    src = src.replace(tok.key, tok.html);
  }

  return src;
}

/** Apply syntax highlighting to all <pre><code> blocks in the editor. */
function highlightAllCodeBlocks() {
  noteBody.querySelectorAll('pre code').forEach(block => {
    const raw = block.textContent;
    if (raw.trim()) {
      block.innerHTML = highlightSyntax(raw);
    }
  });
}

/** When user clicks away from a code block, re-apply highlighting. */
noteBody.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!isInsideCodeBlock()) {
      highlightAllCodeBlocks();
    }
  }, 150);
});


// =============================================================================
// §9  CLOSE INTERCEPTION — Rust emits "save-and-close", we flush + exit
// =============================================================================

listen('save-and-close', async () => {
  console.log('[NotesApp] Received save-and-close from Rust backend');
  try {
    await saveNow();
  } catch (e) {
    console.error('Final save failed:', e);
  }
  // Signal Rust to terminate the process
  await invoke('close_app');
});


// =============================================================================
// §10  UTILITY HELPERS
// =============================================================================

/** Check whether the cursor is currently inside a <pre><code> block. */
function isInsideCodeBlock() {
  const sel = window.getSelection();
  if (!sel || !sel.anchorNode) return false;
  let node = sel.anchorNode;
  while (node && node !== noteBody) {
    if (node.nodeName === 'CODE' && node.parentNode && node.parentNode.nodeName === 'PRE') {
      return true;
    }
    node = node.parentNode;
  }
  return false;
}

/** Insert raw HTML at the current cursor position. */
function insertHtmlAtCursor(html) {
  noteBody.focus();
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();

  const temp = document.createElement('div');
  temp.innerHTML = html;
  const frag = document.createDocumentFragment();
  let lastNode = null;
  while (temp.firstChild) {
    lastNode = frag.appendChild(temp.firstChild);
  }
  range.insertNode(frag);

  if (lastNode) {
    const newRange = document.createRange();
    newRange.setStartAfter(lastNode);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
  }
}

/** Insert plain text at cursor (no HTML interpretation). */
function insertPlainTextAtCursor(text) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const textNode = document.createTextNode(text);
  range.insertNode(textNode);
  range.setStartAfter(textNode);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}


// =============================================================================
// §11  EVENT BINDINGS & BOOT
// =============================================================================

titleInput.addEventListener('input', queueSave);
noteBody.addEventListener('input', queueSave);
searchInput.addEventListener('input', renderSidebar);
newNoteBtn.addEventListener('click', createNew);
deleteBtn.addEventListener('click', deleteNote);
toggleSidebarBtn.addEventListener('click', (e) => {
  e.preventDefault();
  toggleSidebar();
});

// ── Context menu handlers ──

/** Hide context menu */
function hideCtxMenu() {
  ctxMenu.classList.add('hidden');
  ctxTargetNoteId = null;
}

// Click "Delete note" in the context menu
ctxDelete.addEventListener('click', async () => {
  if (!ctxTargetNoteId) return;
  const idToDelete = ctxTargetNoteId;
  hideCtxMenu();

  try {
    await invoke('delete_note', { id: idToDelete });
    // If we deleted the currently-open note, clear the editor
    if (idToDelete === currentNoteId) {
      currentNoteId = null;
      titleInput.value = '';
      noteBody.innerHTML = '';
    }
    await fetchNotes();
    setStatus('Deleted');
  } catch (e) {
    console.error('delete_note failed:', e);
  }
});

// Dismiss context menu on click anywhere else
document.addEventListener('click', (e) => {
  if (!ctxMenu.contains(e.target)) hideCtxMenu();
});
// Dismiss on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideCtxMenu();
});

// ── Application boot ──
console.log('[NotesApp] Frontend initializing...');

// Restore sidebar visibility state from localStorage
sidebarVisible = JSON.parse(localStorage.getItem('sidebarVisible') ?? 'true');
if (!sidebarVisible) {
  sidebar.classList.add('collapsed');
  toggleSidebarBtn.classList.add('collapsed');
}

fetchNotes().then(() => {
  console.log('[NotesApp] Loaded ' + allNotes.length + ' notes');
  if (allNotes.length > 0) {
    openNote(allNotes[0].id);
  } else {
    setStatus('Ready');
  }
});
