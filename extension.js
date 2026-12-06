// ANSI Log Viewer (abel1502's fork) — originally written by nerdfever
// (https://github.com/nerdfever/ansi-viewer); fork at https://github.com/abel1502/ansi-viewer.
//
// ANSI Viewer — render a file's ANSI escape sequences in a WebView panel. Scales to large files
// because the browser engine renders HTML <span> tags, instead of VS Code's per-byte text-
// decoration API which doesn't (the architectural reason iliazeus stalls on multi-MB logs).
const vscode = require('vscode');
const fs = require('fs');

// Standard 16-color palette (basic 0-7, bright 8-15), with terminal-typical hex values. These are also
// indexes 0-15 of the 256-color palette.
const BASIC = ['#000000','#cd3131','#0dbc79','#e5e510','#2472c8','#bc3fbc','#11a8cd','#e5e5e5',
               '#666666','#f14c4c','#23d18b','#f5f543','#3b8eea','#d670d6','#29b8db','#ffffff'];
const CUBE = [0, 95, 135, 175, 215, 255];                       // 6x6x6 color cube levels (indexes 16-231)
const UL_STYLES = [null, 'solid', 'double', 'wavy', 'dotted', 'dashed'];   // SGR 4:n underline styles
const MAX_COL = 4096;                                           // clamp for cursor moves, like a terminal width

function escapeHtml(s) {
    return s.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
}

function rgb(r, g, b) {
    const h = v => { const n = Math.max(0, Math.min(255, (+v) | 0)); return (n < 16 ? '0' : '') + n.toString(16); };
    return '#' + h(r) + h(g) + h(b);
}

function ansi256(n) {
    n = +n;
    if (!(n >= 0 && n <= 255)) return null;
    if (n < 16) return BASIC[n];
    if (n < 232) { n -= 16; return rgb(CUBE[Math.floor(n / 36)], CUBE[Math.floor(n / 6) % 6], CUBE[n % 6]); }
    const v = 8 + (n - 232) * 10;
    return rgb(v, v, v);
}

// One token per control sequence or C0 control character (tab and newline excluded):
//   CSI  ESC [ params intermediates final   -> m[1] = params, m[2] = final byte
//   OSC  ESC ] ... BEL|ST  (window title, hyperlinks), DCS/SOS/PM/APC ESC P|X|^|_ ... ST
//   other ESC sequences (charset selection, keypad modes, ...), a lone ESC, and \r \b BEL etc.
const CTRL_RE = /\x1b(?:\[([0-?]*)[ -\/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[ -\/]*[0-~]?)|[\x00-\x08\x0b-\x1f\x7f]/g;
// CSI finals that move the cursor or erase within the line; a line using any of these (or \r / \b)
// is laid out on a cell grid instead of streamed. Other CSI sequences (screen clears, scrolling,
// vertical moves, mode switches) have no meaning in a static view and are dropped.
const LAYOUT_FINALS = 'CDG`aHfEFKXP@';

function isPrivate(params) { return params.length > 0 && params.charCodeAt(0) >= 0x3c; }   // < = > ?

function newState() {
    return { fg: null, bg: null, ulColor: null, bold: false, dim: false, italic: false, underline: null,
             strike: false, overline: false, inverse: false, hidden: false };
}

// Apply one SGR parameter string ("1;38;5;173", "38:2::255:0:0", "" = reset) to `st`.
function applySgr(st, params) {
    const ps = params === '' ? ['0'] : params.split(';');
    for (let i = 0; i < ps.length; i++) {
        const sub = ps[i].split(':');
        const c = parseInt(sub[0], 10) || 0;
        if (c === 0) Object.assign(st, newState());
        else if (c === 1) st.bold = true;
        else if (c === 2) st.dim = true;
        else if (c === 3) st.italic = true;
        else if (c === 4) { const u = sub.length > 1 ? +sub[1] : 1; st.underline = u === 0 ? null : (UL_STYLES[u] || 'solid'); }
        else if (c === 7) st.inverse = true;
        else if (c === 8) st.hidden = true;
        else if (c === 9) st.strike = true;
        else if (c === 21) st.underline = 'double';
        else if (c === 22) { st.bold = false; st.dim = false; }
        else if (c === 23) st.italic = false;
        else if (c === 24) st.underline = null;
        else if (c === 27) st.inverse = false;
        else if (c === 28) st.hidden = false;
        else if (c === 29) st.strike = false;
        else if (c >= 30 && c <= 37) st.fg = BASIC[c - 30];
        else if (c === 39) st.fg = null;
        else if (c >= 40 && c <= 47) st.bg = BASIC[c - 40];
        else if (c === 49) st.bg = null;
        else if (c === 53) st.overline = true;
        else if (c === 55) st.overline = false;
        else if (c === 59) st.ulColor = null;
        else if (c >= 90 && c <= 97) st.fg = BASIC[c - 90 + 8];
        else if (c >= 100 && c <= 107) st.bg = BASIC[c - 100 + 8];
        else if (c === 38 || c === 48 || c === 58) {
            // Extended color, colon form (38:5:n, 38:2:r:g:b, 38:2:cs:r:g:b) or semicolon form (38;5;n, 38;2;r;g;b).
            // The arguments are consumed even if invalid, so they are never misread as attributes.
            let color = null;
            if (sub.length > 1) {
                if (sub[1] === '5') color = ansi256(sub[2]);
                else if (sub[1] === '2') color = sub.length >= 6 ? rgb(sub[3], sub[4], sub[5]) : rgb(sub[2], sub[3], sub[4]);
            } else if (ps[i + 1] === '5') { color = ansi256(ps[i + 2]); i += 2; }
            else if (ps[i + 1] === '2') { color = rgb(ps[i + 2], ps[i + 3], ps[i + 4]); i += 4; }
            if (color) { if (c === 38) st.fg = color; else if (c === 48) st.bg = color; else st.ulColor = color; }
        }
        // Anything else (blink, fonts, ...) is ignored.
    }
}

function styleCss(st) {
    let fg = st.fg, bg = st.bg;
    if (st.inverse) {
        fg = st.bg || 'var(--vscode-editor-background)';
        bg = st.fg || 'var(--vscode-editor-foreground)';
    }
    const css = [];
    if (fg) css.push('color:' + fg);
    if (bg) css.push('background:' + bg);
    if (st.bold) css.push('font-weight:bold');
    if (st.dim) css.push('opacity:0.6');
    if (st.italic) css.push('font-style:italic');
    const deco = [];
    if (st.underline) deco.push('underline');
    if (st.overline) deco.push('overline');
    if (st.strike) deco.push('line-through');
    if (deco.length) {
        css.push('text-decoration-line:' + deco.join(' '));
        if (st.underline && st.underline !== 'solid') css.push('text-decoration-style:' + st.underline);
        if (st.ulColor) css.push('text-decoration-color:' + st.ulColor);
    }
    if (st.hidden) css.push('visibility:hidden');
    return css.join(';');
}

function needsCells(line) {
    if (!/[\x1b\r\b]/.test(line)) return false;
    CTRL_RE.lastIndex = 0;
    let m;
    while ((m = CTRL_RE.exec(line)) !== null) {
        const t = m[0];
        if (t === '\r' || t === '\b') return true;
        if (m[2] && !isPrivate(m[1]) && LAYOUT_FINALS.indexOf(m[2]) >= 0) return true;
    }
    return false;
}

// Fast path for the common line: text and SGR only. Streams spans; everything else is dropped.
function renderSimple(line, st) {
    let html = '', inSpan = false;
    const css0 = styleCss(st);              // reopen the carried-over state at the start of the line
    if (css0) { html += '<span style="' + css0 + '">'; inSpan = true; }
    let last = 0, m;
    CTRL_RE.lastIndex = 0;
    while ((m = CTRL_RE.exec(line)) !== null) {
        html += escapeHtml(line.substring(last, m.index));
        last = CTRL_RE.lastIndex;
        if (m[2] === 'm' && !isPrivate(m[1])) {
            if (inSpan) { html += '</span>'; inSpan = false; }
            applySgr(st, m[1]);
            const css = styleCss(st);
            if (css) { html += '<span style="' + css + '">'; inSpan = true; }
        }
    }
    html += escapeHtml(line.substring(last));
    if (inSpan) html += '</span>';
    return html;
}

function cellsToHtml(ch, cs) {
    let html = '';
    for (let i = 0; i < ch.length;) {
        const css = cs[i];
        let s = '';
        while (i < ch.length && cs[i] === css) s += ch[i++];
        html += css ? '<span style="' + css + '">' + escapeHtml(s) + '</span>' : escapeHtml(s);
    }
    return html;
}

// Slow path: lay text out on rows of character cells with a cursor, the way a terminal would, so \r
// overwrites (progress bars), \b backs up, and cursor-forward / erase sequences produce the padding
// they produce on screen. A grid holds the rows of one rendered line. An absolute cursor jump
// (CUP/CNL/CPL) mid-line starts a new visual row inside the same numbered line -- once something is
// written there, so a jump that only parks the cursor at the end of a line adds nothing. Vertical
// position is otherwise not modeled, except for joining soft-wrapped lines (see joinColumn).
function newGrid() { return { rows: [], ch: [], cs: [], col: 0, rowPending: false }; }

// Feed one line into grid `g`. joinWidth > 0 means this line continues the grid's current row: its
// leading cursor jump (to column c) lands on the last screen row of that row, which is joinWidth wide.
function feedCells(g, line, st, joinWidth) {
    let css = styleCss(st), join = joinWidth || 0;
    const blank = () => (st.bg ? 'background:' + st.bg : '');
    const put = c => {
        if (g.rowPending) { g.rows.push(cellsToHtml(g.ch, g.cs)); g.ch = []; g.cs = []; g.rowPending = false; }
        while (g.ch.length < g.col) { g.ch.push(' '); g.cs.push(''); }
        g.ch[g.col] = c; g.cs[g.col] = css; g.col++;
    };
    const putText = s => {
        for (const c of s) {
            if (c === '\t') g.col = Math.min(MAX_COL, (Math.floor(g.col / 8) + 1) * 8);
            else put(c);
        }
    };

    let last = 0, m;
    CTRL_RE.lastIndex = 0;
    while ((m = CTRL_RE.exec(line)) !== null) {
        putText(line.substring(last, m.index));
        last = CTRL_RE.lastIndex;
        const t = m[0];
        if (t === '\r') { g.col = 0; continue; }
        if (t === '\b') { g.col = Math.max(0, g.col - 1); continue; }
        if (!m[2] || isPrivate(m[1])) continue;
        const p = m[1].split(';');
        const n = Math.min(MAX_COL, Math.max(1, parseInt(p[0], 10) || 1));
        // Erasing on a row that hasn't started yet erases nothing.
        if (g.rowPending && 'KXP@'.indexOf(m[2]) >= 0) continue;
        switch (m[2]) {
            case 'm': applySgr(st, m[1]); css = styleCss(st); break;
            case 'C': case 'a': g.col = Math.min(MAX_COL, g.col + n); break;
            case 'D': g.col = Math.max(0, g.col - n); break;
            case 'G': case '`': g.col = n - 1; break;
            case 'H': case 'f': {
                const c = Math.min(MAX_COL, Math.max(1, parseInt(p[1], 10) || 1));
                if (join) {
                    const len = g.ch.length;
                    g.col = (len ? Math.floor((len - 1) / join) * join : 0) + c - 1;
                    join = 0;
                } else {
                    if (g.ch.length) g.rowPending = true;
                    g.col = c - 1;
                }
                break;
            }
            case 'E': case 'F': if (g.ch.length) g.rowPending = true; g.col = 0; break;
            case 'K': {
                const k = parseInt(p[0], 10) || 0;
                if (k === 0) { if (g.ch.length > g.col) { g.ch.length = g.col; g.cs.length = g.col; } }
                else if (k === 1) { for (let i = 0; i <= g.col && i < g.ch.length; i++) { g.ch[i] = ' '; g.cs[i] = blank(); } }
                else { g.ch = []; g.cs = []; }
                break;
            }
            case 'X': for (let i = g.col; i < Math.min(g.col + n, g.ch.length); i++) { g.ch[i] = ' '; g.cs[i] = blank(); } break;
            case 'P': g.ch.splice(g.col, n); g.cs.splice(g.col, n); break;
            case '@':
                if (g.col < g.ch.length) {
                    g.ch.splice(g.col, 0, ...new Array(n).fill(' '));
                    g.cs.splice(g.col, 0, ...new Array(n).fill(blank()));
                }
                break;
        }
    }
    putText(line.substring(last));
}

// .cont reserves the line-number gutter on continuation rows (hidden in wrap mode, where the hanging
// indent already does that).
function gridHtml(g) {
    return g.rows.concat([cellsToHtml(g.ch, g.cs)]).join('<br><span class="cont"></span>');
}

function stripCR(line) { return line.endsWith('\r') ? line.slice(0, -1) : line; }   // CRLF line ending

// Render one source line, advancing the SGR state `st`. Line numbers are NOT emitted here -- they're
// drawn by a CSS counter on .ln (see the stylesheet), so they stay out of Ctrl+F find and copy/paste.
function renderLineBody(line, st) {
    if (!needsCells(line)) return renderSimple(line, st);
    const g = newGrid();
    feedCells(g, line, st, 0);
    return gridHtml(g);
}

// Soft-wrapped lines. The Windows pseudo-console (ConPTY), which is what a log captured from a Windows
// console program goes through, writes a line longer than the screen as: one full row, a newline, a
// jump back UP to the last column of that row, the row's last character again, and the rest, which the
// terminal then wraps. The jump up is what makes the terminal treat the row as soft-wrapped. A line
// that starts with a jump to column c > 1 (after nothing but invisible sequences) right after a line
// whose current row is exactly full at width c is such a continuation: it is joined to that line, and
// c is the terminal's width. Returns c, or 0 if `line` can't be a continuation.
function joinColumn(line) {
    CTRL_RE.lastIndex = 0;
    let m, pos = 0;
    while ((m = CTRL_RE.exec(line)) !== null && m.index === pos) {
        pos = CTRL_RE.lastIndex;
        if (m[0] === '\r' || m[0] === '\b') return 0;
        if (m[2] && !isPrivate(m[1])) {
            if (m[2] === 'H' || m[2] === 'f') { const c = parseInt(m[1].split(';')[1], 10) || 1; return c > 1 ? c : 0; }
            if (m[2] !== 'm') return 0;
        }
    }
    return 0;
}

// Groups lines into rendered lines: each source line on its own, except soft-wrap continuations, which
// join the line before. push() lines in order; onGroup({texts, widths, first}) is called for each group
// once the next line shows it is complete; finish() emits the last one, pending() returns it instead.
// Line lengths are only measured (on the slow cell path) when a line looks like a continuation, so
// ordinary lines keep the fast path.
function makeGrouper(onGroup, onJoin) {
    let cur = null, index = 0;
    const measure = g => {
        if (!g.mg) {
            g.mg = newGrid(); g.ms = newState();
            g.texts.forEach((t, i) => feedCells(g.mg, t, g.ms, g.widths[i]));
        }
        return g.mg.rowPending ? 0 : g.mg.ch.length;
    };
    return {
        push(text) {
            const t = stripCR(text), i = index++;
            const c = cur ? joinColumn(t) : 0;
            if (c) {
                const len = measure(cur);
                if (len > 0 && len % c === 0) {
                    feedCells(cur.mg, t, cur.ms, c);
                    cur.texts.push(t); cur.widths.push(c);
                    if (onJoin) onJoin(c);
                    return;
                }
            }
            if (cur) onGroup(cur);
            cur = { texts: [t], widths: [0], first: i, mg: null, ms: null };
        },
        finish() { if (cur) onGroup(cur); cur = null; },
        pending() { return cur; },
    };
}

// One rendered line (a <div class="ln">) for a group. A joined line keeps the first source line's number;
// the empty .skip span advances the counter past the others, so later numbers still match the file.
function renderGroup(g, st) {
    if (g.texts.length === 1) return '<div class="ln">' + renderLineBody(g.texts[0], st) + '</div>';
    const grid = newGrid();
    g.texts.forEach((t, i) => feedCells(grid, t, st, g.widths[i]));
    return '<div class="ln">' + gridHtml(grid) +
        '<span class="skip" style="counter-increment:ln ' + (g.texts.length - 1) + '"></span></div>';
}

// Render text to HTML, one <div class="ln"> per (joined) line. SGR state is carried ACROSS lines (a
// color left open on one line continues on the next, like a terminal); the cursor column resets at
// each newline.
function ansiLinesToHtml(text, st = newState()) {
    const out = [];
    const gr = makeGrouper(g => out.push(renderGroup(g, st)));
    for (const line of text.split('\n')) gr.push(line);
    gr.finish();
    return out.join('');
}

const VERSION = require('./package.json').version;
const TAG = 'ansi-viewer:';
const TARGET_EXTS = ['.log', '.ansi', '.ans'];
const VIEW_TYPE = 'abel1502.ansi-log-viewer';
const SIG_BYTES = 64;           // bytes before the read offset compared on each reload to detect rewrites
const RELOAD_DEBOUNCE_MS = 150; // coalesce bursts of change events
const POLL_MS = 1000;           // stat poll, as a backstop for change events Windows delivers late or not at all

// Open viewers (one per custom-editor tab). activeView is the focused one, for the title-bar buttons.
// `suppressed` holds uri strings the user chose to edit as text; autoOpen skips those so the file stays
// editable until they re-open it in the viewer.
const views = new Set();
let activeView = null;
const suppressed = new Set();
// Markdown uses VS Code's BUILT-IN preview (we don't own that webview). lastMdPreviewUri remembers the
// file we last previewed so the "Edit Markdown Source" button can suppress its auto-re-preview.
let lastMdPreviewUri = null;
// uri string -> { column, at } for viewers closed recently; see switchedFromViewer.
const recentlyClosed = new Map();
const SWITCH_WINDOW_MS = 1000;

// Did the user just swap this file's viewer for a text editor in the same editor group, e.g. through
// VS Code's editor picker ("Reopen Editor With...")? That goes around our Edit button, so autoOpen
// would flip the file straight back. When it swaps editors, VS Code may activate the new one before or
// after disposing the old, so look for a viewer that is still open in that group or was closed there
// within the last moment.
function switchedFromViewer(uri, column) {
    const key = uri.toString();
    for (const v of views) if (v.uri.toString() === key && v.column === column) return true;
    const c = recentlyClosed.get(key);
    return !!c && c.column === column && Date.now() - c.at < SWITCH_WINDOW_MS;
}

function countEscapes(text) {
    const sgr = text.match(/\x1b\[[0-9;:]*m/g), all = text.match(/\x1b/g);
    const nSgr = sgr ? sgr.length : 0;
    return { sgr: nSgr, other: (all ? all.length : 0) - nSgr };
}

// --- The webview page ----------------------------------------------------------------------------
// The page is built once per viewer. Later changes are posted as messages to a small script in it:
//   reset  {html}   replace all lines (file rewritten or truncated); scroll position is kept
//   append {html, drop}  replace the last `drop` rendered lines (the ones that may still change: the
//                        incomplete last line and the one before it) and add whatever follows
// plus optional `stats` (header text), `gutter` (digits in the largest line number), `wrap`, and
// `cols` (the column to wrap at, 0 for the window width).
// If the view was scrolled to the bottom before an update it stays there, like `tail -f`.
// Line numbers are a CSS counter on .ln drawn via ::before, so they don't appear in Ctrl+F searches or
// copied text; position:sticky pins the number column during horizontal scroll; :empty::after gives
// blank lines a full line-box so numbering stays aligned. Wrapped rows get a hanging indent past the
// gutter (--gw, the gutter's total width).
const PAGE_CSS =
    'body{font-family:"Cascadia Code",Consolas,"Courier New",monospace;font-size:13px;line-height:1.4;' +
    'background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);' +
    'margin:0;padding:0;counter-reset:ln;--gw:calc(var(--g) * 1ch + 1em + 17px);}' +   // gutter: width + padding + 1px border + margin
    '.hdr{font-family:sans-serif;font-size:11px;opacity:0.55;padding:4px 8px;border-bottom:1px solid #444;' +
    'position:sticky;top:0;left:0;background:var(--vscode-editor-background);z-index:2;}' +
    '.ln{counter-increment:ln;white-space:pre;padding-right:8px;}' +
    'body.wrap .ln{white-space:pre-wrap;overflow-wrap:anywhere;padding-right:0;' +
    'padding-left:var(--gw);text-indent:calc(-1 * var(--gw));}' +
    '.ln:empty::after{content:" ";}' +
    '.ln::before,.cont{display:inline-block;box-sizing:content-box;width:calc(var(--g) * 1ch);' +
    'padding:0 1em 0 8px;margin-right:8px;text-align:right;text-indent:0;' +
    'color:var(--vscode-editorLineNumber-foreground,#858585);background:var(--vscode-editor-background);' +
    'border-right:1px solid #333;user-select:none;position:sticky;left:0;z-index:1;}' +
    '.ln::before{content:counter(ln);}' +
    // Continuation rows (a cursor jump mid-line) get an empty gutter cell; wrap mode's hanging indent
    // already leaves that space, so there it's hidden.
    '.cont::before{content:" ";}body.wrap .cont{display:none;}' +
    // Wrapping at a terminal width (--w columns) breaks exactly at that column, mid-word and through
    // runs of spaces, the way a terminal does, rather than at word boundaries.
    'body.wrap.cols .ln{max-width:calc(var(--w) * 1ch + 1px);white-space:break-spaces;word-break:break-all;overflow-wrap:normal;}';

const PAGE_SCRIPT = `(function () {
    const log = document.getElementById('log'), stats = document.getElementById('stats');
    const root = document.scrollingElement;
    window.addEventListener('message', e => {
        const m = e.data;
        const follow = root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
        const top = root.scrollTop;
        if (m.type === 'append') {
            for (let i = 0; i < m.drop && log.lastElementChild; i++) log.lastElementChild.remove();
            log.insertAdjacentHTML('beforeend', m.html);
        } else if (m.type === 'reset') {
            log.innerHTML = m.html;
        }
        if (m.gutter !== undefined) document.body.style.setProperty('--g', m.gutter);
        if (m.wrap !== undefined) document.body.classList.toggle('wrap', m.wrap);
        if (m.cols !== undefined) { document.body.classList.toggle('cols', m.cols > 0); document.body.style.setProperty('--w', m.cols); }
        if (m.stats !== undefined) stats.textContent = m.stats;
        if (m.type === 'append' || m.type === 'reset') root.scrollTop = follow ? root.scrollHeight : top;
    });
})();`;

function buildPage(view, linesHtml) {
    const nonce = require('crypto').randomBytes(16).toString('base64');
    // Inline styles plus this one nonce'd script; nothing can be loaded from anywhere.
    const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'";
    return '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
        '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
        '<style>' + PAGE_CSS + '</style></head>' +
        '<body class="' + (view.wrap ? 'wrap' : '') + (wrapCols(view) ? ' cols' : '') + '" ' +
        'style="--g:' + gutterDigits(view) + ';--w:' + wrapCols(view) + '">' +
        '<div class="hdr" id="stats">' + escapeHtml(statsText(view)) + '</div>' +
        '<div id="log">' + linesHtml + '</div>' +
        '<script nonce="' + nonce + '">' + PAGE_SCRIPT + '</script></body></html>';
}

// --- Viewer state and (re)loading ------------------------------------------------------------------
// The file is rendered once; a reload reads only the bytes past `offset` and re-renders from there.
// Everything before `offset` is final. Past it are the lines that may still change: the incomplete
// last line, and the complete line (or group of joined lines) before it, which the next line may turn
// out to continue (see joinColumn). Cutting at a newline byte is safe for UTF-8, which never uses 0x0A
// inside a multi-byte character. If the file shrank, or the bytes just before `offset` changed, the
// file was rewritten rather than appended to, and it's rendered again from scratch.
//
// view fields: offset (bytes rendered final), st (SGR state after them), lines (source lines in them),
// sgr/other (escape counts in them), sig (the SIG_BYTES before offset), size/mtimeMs (of the last load),
// tail (escape counts past offset), tailLines (source lines past offset), tailDivs (rendered lines past
// offset, which the next append replaces), termWidth (terminal width detected from soft wraps).

function totalLines(view) { return view.lines + view.tailLines; }
function gutterDigits(view) { return String(totalLines(view)).length; }

// The column to wrap at in wrap mode: the setting if set, else the detected terminal width, else 0
// (the window width).
function wrapCols(view) {
    const set = vscode.workspace.getConfiguration('ansiLogViewer').get('wrapColumn', 0);
    return set > 0 ? set : (view.termWidth || 0);
}

function statsText(view) {
    if (view.error) return view.error;
    const t = view.tail || { sgr: 0, other: 0 };
    const sgr = view.sgr + t.sgr, other = view.other + t.other, cols = wrapCols(view);
    return 'ANSI Viewer v' + VERSION + ' — ' + sgr + ' SGR sequences, ' + (other ? other + ' other escapes, ' : '') +
        totalLines(view) + ' lines, ' + (view.size / 1024).toFixed(1) + ' KB' +
        (view.wrap ? ' — wrap on' + (cols ? ' at ' + cols + ' columns' : '') : '');
}

// Render bytes `buf` that start at view.offset. Groups that are certainly complete advance the view's
// final state; the rest is rendered from a copy of it. Returns the HTML for both, and sets tailDivs.
function renderFrom(view, buf) {
    const texts = [], ends = [];
    let pos = 0, nl;
    while ((nl = buf.indexOf(0x0a, pos)) >= 0) { texts.push(buf.toString('utf8', pos, nl)); ends.push(nl + 1); pos = nl + 1; }
    const partial = buf.toString('utf8', pos);
    const onJoin = c => { view.termWidth = c; };

    // A group is final once the line after it starts a new group -- unless that line is the incomplete
    // last one, which may still turn out to be a continuation; so only complete lines go through here.
    let html = '', end = 0, n = 0;
    const gr = makeGrouper(g => {
        html += renderGroup(g, view.st);
        n += g.texts.length;
        end = ends[g.first + g.texts.length - 1];
    }, onJoin);
    texts.forEach(t => gr.push(t));
    const held = gr.pending();

    if (end > 0) {
        const c = countEscapes(buf.toString('utf8', 0, end));
        view.sgr += c.sgr; view.other += c.other;
        view.lines += n;
        view.offset += end;
        view.sig = end >= SIG_BYTES ? Buffer.from(buf.subarray(end - SIG_BYTES, end))
                                    : Buffer.concat([view.sig, buf.subarray(0, end)]).subarray(-SIG_BYTES);
    }

    // The tail: the held-back group plus the incomplete last line, from a copy of the state.
    const st = Object.assign({}, view.st);
    let tailHtml = '', divs = 0;
    const tg = makeGrouper(g => { tailHtml += renderGroup(g, st); divs++; }, onJoin);
    (held ? held.texts : []).forEach(t => tg.push(t));
    tg.push(partial);
    tg.finish();
    view.tail = countEscapes(buf.toString('utf8', end));
    view.tailLines = (held ? held.texts.length : 0) + 1;
    view.tailDivs = divs;
    return html + tailHtml;
}

function resetView(view) {
    Object.assign(view, { offset: 0, st: newState(), lines: 0, sgr: 0, other: 0, sig: Buffer.alloc(0),
                          tail: null, tailLines: 1, tailDivs: 0, termWidth: 0 });
}

async function readRange(file, start, end) {
    const fh = await fs.promises.open(file, 'r');
    try {
        const buf = Buffer.alloc(end - start);
        let got = 0;
        while (got < buf.length) {
            const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
            if (!bytesRead) break;
            got += bytesRead;
        }
        return buf.subarray(0, got);
    } finally { await fh.close(); }
}

// Bring the viewer up to date with the file. `initial` builds the page; otherwise changes are posted.
async function loadView(view, initial) {
    const file = view.uri.fsPath;
    let stat;
    try { stat = await fs.promises.stat(file); }
    catch (e) {
        view.error = 'Cannot read ' + file + ': ' + (e.code || e.message);
        if (initial) view.panel.webview.html = buildPage(Object.assign(view, { size: 0 }), '');
        else view.panel.webview.postMessage({ stats: statsText(view) });
        return;
    }
    if (!initial && !view.error && stat.size === view.size && stat.mtimeMs === view.mtimeMs) return;
    const wasError = !!view.error;
    view.error = null;
    let type = 'append', buf = null;
    if (!initial && !wasError && stat.size >= view.offset) {
        const start = view.offset - view.sig.length;
        const chunk = await readRange(file, start, stat.size);
        if (chunk.length >= view.sig.length && chunk.subarray(0, view.sig.length).equals(view.sig)) buf = chunk.subarray(view.sig.length);
    }
    if (!buf) {
        type = 'reset';
        resetView(view);
        buf = await readRange(file, 0, stat.size);
    }
    view.size = stat.size; view.mtimeMs = stat.mtimeMs;
    const drop = view.tailDivs;
    const html = renderFrom(view, buf);
    if (view.disposed) return;
    if (initial) view.panel.webview.html = buildPage(view, html);
    else view.panel.webview.postMessage({ type, html, drop, stats: statsText(view), gutter: gutterDigits(view), cols: wrapCols(view) });
}

// Serialize loads and coalesce change events: at most one load runs, and at most one more is queued.
function scheduleReload(view) {
    if (view.timer || view.disposed) return;
    view.timer = setTimeout(async () => {
        view.timer = null;
        if (!vscode.workspace.getConfiguration('ansiLogViewer').get('autoReload', true)) return;
        if (view.loading) { view.again = true; return; }
        view.loading = true;
        try { await loadView(view, false); }
        catch (e) { console.error(TAG, 'reload failed:', e); }
        view.loading = false;
        if (view.again) { view.again = false; scheduleReload(view); }
    }, RELOAD_DEBOUNCE_MS);
}

// Watch the file two ways: fs.watch delivers change events right away where the OS reports them, and a
// once-a-second stat poll catches what it misses (on Windows, a file another process keeps open and
// appends to may not report changes until the writer flushes or closes it). Both only trigger a cheap
// size/mtime comparison; nothing is read unless the file changed.
function watchView(view) {
    const file = view.uri.fsPath;
    const kick = () => scheduleReload(view);
    try { view.watcher = fs.watch(file, { persistent: false }, kick); view.watcher.on('error', () => {}); }
    catch (e) { /* the poll still works */ }
    fs.watchFile(file, { interval: POLL_MS, persistent: false }, kick);
    view.unwatch = () => {
        if (view.watcher) view.watcher.close();
        fs.unwatchFile(file, kick);
        clearTimeout(view.timer);
    };
}

// The viewer is a custom editor (not a free-floating webview panel), so VS Code knows which file each
// tab shows: the tab gets the usual file context menu (Copy Path, Reveal in File Explorer, ...), the
// breadcrumbs show the path, and open viewers are restored after a restart.
class ViewerProvider {
    openCustomDocument(uri) { return { uri, dispose() {} }; }
    async resolveCustomEditor(document, panel) {
        panel.webview.options = { enableScripts: true, localResourceRoots: [] };
        const view = { uri: document.uri, panel, wrap: false, size: 0, column: panel.viewColumn };
        resetView(view);
        views.add(view);
        // Opening the viewer by any route (our button, auto-open, or VS Code's editor picker) undoes an
        // earlier switch to text, so the button and the picker behave the same.
        suppressed.delete(document.uri.toString());
        if (panel.active) activeView = view;
        panel.onDidChangeViewState(e => {
            view.column = e.webviewPanel.viewColumn;
            if (e.webviewPanel.active) activeView = view;
        });
        panel.onDidDispose(() => {
            view.disposed = true;
            views.delete(view);
            recentlyClosed.set(view.uri.toString(), { column: view.column, at: Date.now() });
            if (activeView === view) activeView = null;
            view.unwatch && view.unwatch();
        });
        await loadView(view, true);
        if (!view.disposed) watchView(view);
    }
}

function viewFor(arg) {
    if (arg instanceof vscode.Uri) {
        const key = arg.toString();
        for (const v of views) if (v.uri.toString() === key) return v;
    }
    return activeView;
}

function isTarget(doc) {
    if (!doc || doc.uri.scheme !== 'file') return false;
    const p = doc.uri.fsPath.toLowerCase();
    return TARGET_EXTS.some(ext => p.endsWith(ext));
}

function isMarkdown(doc) {
    if (!doc || (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled')) return false;
    if (doc.languageId === 'markdown') return true;
    const p = (doc.uri.fsPath || doc.uri.path).toLowerCase();
    return p.endsWith('.md') || p.endsWith('.markdown');
}

function activate(context) {
    console.log(TAG, 'activate (v' + VERSION + ')');

    // Close tabs whose input matches `pred` (an input and the tab -> boolean).
    async function closeTabs(pred) {
        for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
                if (tab.input && pred(tab.input, tab)) {
                    try { await vscode.window.tabGroups.close(tab); }
                    catch (e) { console.error(TAG, 'close tab threw:', e); }
                }
            }
        }
    }
    // The plain text editor tab(s) showing `uri` -- never the viewer, which is a custom-editor tab.
    const closeRawTabs = uri => closeTabs(i => i instanceof vscode.TabInputText && i.uri.toString() === uri.toString());
    // The built-in Markdown PREVIEW tab(s) for `uri` (webview tabs have a viewType but no .uri, so we
    // match the markdown.preview viewType plus the file's basename in the tab label).
    const closeMdPreviewTabs = uri => {
        const base = (uri.path || '').split('/').pop();
        return closeTabs((i, tab) => i.viewType && String(i.viewType).indexOf('markdown.preview') >= 0 &&
                                     (!base || (tab.label || '').indexOf(base) >= 0));
    };

    const isTextTab = uri => i => i instanceof vscode.TabInputText && i.uri.toString() === uri.toString();
    const isViewerTab = uri => i => i instanceof vscode.TabInputCustom && i.viewType === VIEW_TYPE &&
                                    i.uri.toString() === uri.toString();

    // Switch the ACTIVE tab to another editor for the same file, in place: VS Code's own "Reopen Editor
    // With..." command (reopenActiveEditorWith, internal but stable for years) replaces the editor inside
    // the tab, so there's no second tab opening and the first closing a moment later. Returns false when
    // the active tab isn't the one we expect, or the command is unavailable, so the caller falls back to
    // opening the other editor and closing the old tab.
    async function reopenActiveAs(editorId, isExpected) {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        if (!tab || !tab.input || !isExpected(tab.input)) return false;
        try { await vscode.commands.executeCommand('reopenActiveEditorWith', editorId); }
        catch (e) { console.warn(TAG, 'reopenActiveEditorWith failed, falling back:', e); return false; }
        const now = vscode.window.tabGroups.activeTabGroup.activeTab;
        return !(now && now.input && isExpected(now.input));          // false if nothing was replaced
    }

    // Show `uri` in the viewer: drop edit-suppression, swap the text editor for the viewer (in place when
    // it's the active tab), and close any other raw editor tabs so only the viewer remains.
    async function showViewer(uri) {
        suppressed.delete(uri.toString());
        if (!(await reopenActiveAs(VIEW_TYPE, isTextTab(uri)))) {
            await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, { viewColumn: vscode.ViewColumn.Active });
        }
        await closeTabs(isTextTab(uri));
    }

    // Show `uri` as editable text: suppress auto-flip, swap the viewer for the text editor (in place when
    // it's the active tab), and close any other viewer tabs for it.
    async function showEditor(uri) {
        suppressed.add(uri.toString());
        if (!(await reopenActiveAs('default', isViewerTab(uri)))) {
            await vscode.commands.executeCommand('vscode.openWith', uri, 'default', { viewColumn: vscode.ViewColumn.Active });
        }
        await closeTabs(isViewerTab(uri));
    }

    // Show `uri` as the built-in Markdown preview: drop suppression, run the built-in showPreview, then
    // close the source tab so only the preview remains. We don't own the preview webview, so we just
    // orchestrate the built-in commands.
    async function showMdPreview(uri) {
        suppressed.delete(uri.toString());
        lastMdPreviewUri = uri;
        await vscode.commands.executeCommand('markdown.showPreview', uri);
        await closeRawTabs(uri);
    }

    // Auto-flip a freshly-opened/-focused document, unless the user is editing it or turned it off.
    // .log/.ansi/.ans go to our viewer; .md goes to the built-in Markdown preview. Each kind is gated by
    // its own setting (read on every call, so changes apply without a reload):
    // ansiLogViewer.autoPreview.logs (default on) and ansiLogViewer.autoPreview.markdown (default off).
    function autoOpen(editor, reason) {
        const doc = editor && editor.document;
        if (!doc) return;
        if (suppressed.has(doc.uri.toString())) return;
        const cfg = vscode.workspace.getConfiguration('ansiLogViewer.autoPreview');
        if (isMarkdown(doc)) {
            if (!cfg.get('markdown', false)) return;
            console.log(TAG, 'md-preview (' + reason + ')', doc.uri.toString());
            showMdPreview(doc.uri);
            return;
        }
        if (!isTarget(doc)) return;
        if (!cfg.get('logs', true)) return;
        if (switchedFromViewer(doc.uri, editor.viewColumn)) {
            // Same as pressing our Edit button: keep it as text until the viewer is opened again.
            console.log(TAG, 'switched to text (' + reason + ')', doc.uri.toString());
            suppressed.add(doc.uri.toString());
            return;
        }
        console.log(TAG, 'auto-open (' + reason + ')', doc.uri.toString());
        showViewer(doc.uri);
    }

    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(VIEW_TYPE, new ViewerProvider(), {
            // enableFindWidget gives the viewer VS Code's native Ctrl+F find over the rendered text.
            webviewOptions: { enableFindWidget: true, retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false,
        }),
        // "Open in ANSI Viewer" (command palette + title-bar eye button on .log/.ansi/.ans text editors).
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.open', (arg) => {
            let uri = arg instanceof vscode.Uri ? arg : null;
            if (!uri && vscode.window.activeTextEditor) uri = vscode.window.activeTextEditor.document.uri;
            if (!uri) { vscode.window.showWarningMessage('ANSI Viewer: no file to open.'); return; }
            showViewer(uri);
        }),
        // "Edit as Text" (title-bar pencil button, shown while a viewer is active): show the raw editor.
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.edit', (arg) => {
            const view = viewFor(arg);
            if (view) showEditor(view.uri);
        }),
        // "Toggle Line Wrap" (title-bar word-wrap button in the viewer). Wrapping is pure CSS, so this just
        // flips a class in the page; nothing is re-rendered.
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.toggleWrap', (arg) => {
            const view = viewFor(arg);
            if (!view) return;
            view.wrap = !view.wrap;
            view.panel.webview.postMessage({ wrap: view.wrap, stats: statsText(view) });
        }),
        // "Open Markdown Preview" (title-bar "V" button on a .md text editor).
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.mdPreview', (arg) => {
            let uri = arg instanceof vscode.Uri ? arg : null;
            if (!uri && vscode.window.activeTextEditor) uri = vscode.window.activeTextEditor.document.uri;
            if (uri) showMdPreview(uri);
        }),
        // "Edit Markdown Source" (title-bar "E" button on the built-in Markdown preview): suppress the
        // auto-re-preview for that file, then show its source via the built-in command.
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.mdSource', async () => {
            if (lastMdPreviewUri) suppressed.add(lastMdPreviewUri.toString());
            await vscode.commands.executeCommand('markdown.showSource');
            const ed = vscode.window.activeTextEditor;
            if (ed && isMarkdown(ed.document)) {
                suppressed.add(ed.document.uri.toString());
                await closeMdPreviewTabs(ed.document.uri);   // leave only the source tab
            }
        }),
        // Turning auto-reload back on catches the viewers up right away.
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('ansiLogViewer.autoReload')) views.forEach(scheduleReload);
            if (e.affectsConfiguration('ansiLogViewer.wrapColumn')) {
                views.forEach(v => v.panel.webview.postMessage({ cols: wrapCols(v), stats: statsText(v) }));
            }
        }),

        // 2026-10-26 Claude Opus 5.5: auto-flip only documents the user actually sees in an editor.
        // There is deliberately NO workspace.onDidOpenTextDocument listener: that event also fires for
        // invisible documents other extensions open with workspace.openTextDocument() -- e.g. Claude
        // Code opens every file it reads or edits that way, to check it for unsaved changes -- and
        // flipping those popped an unasked-for preview tab up in front of whatever the user was typing.
        // Opening a file in an editor makes it the active editor, so this one event covers every open
        // the user makes, including switching to a .md/.log tab.
        vscode.window.onDidChangeActiveTextEditor(e => { if (e) autoOpen(e, 'onDidChangeActiveTextEditor'); })
    );

    // 2026-10-26 Claude Opus 5.5: catch up on what was already on screen before activate() ran.
    // The file that triggered activation (onLanguage:log) may already be showing. Only VISIBLE editors
    // count, not workspace.textDocuments, which also holds documents nobody opened in an editor.
    vscode.window.visibleTextEditors.forEach(e => autoOpen(e, 'startup'));
}

function deactivate() {
    views.forEach(v => v.unwatch && v.unwatch());
}

module.exports = { activate, deactivate };
