// ANSI Log Viewer (abel1502's fork) — originally written by nerdfever
// (https://github.com/nerdfever/ansi-viewer); fork at https://github.com/abel1502/ansi-viewer.
//
// ANSI Viewer — render a file's ANSI escape sequences in a WebView panel. Scales to large files
// because the browser engine renders HTML <span> tags, instead of VS Code's per-byte text-
// decoration API which doesn't (the architectural reason iliazeus stalls on multi-MB logs).
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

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

// Diagnostic: count SGR and other escape sequences and lines, for the stats strip.
function ansiCountStats(text) {
    const sgr = text.match(/\x1b\[[0-9;:]*m/g), all = text.match(/\x1b/g);
    const nSgr = sgr ? sgr.length : 0;
    return { escapes: nSgr, other: (all ? all.length : 0) - nSgr, lines: text.split('\n').length };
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

// Slow path: lay the line out on a row of character cells with a cursor, the way a terminal would, so
// \r overwrites (progress bars), \b backs up, and cursor-forward / erase sequences produce the padding
// they produce on screen. An absolute cursor jump (CUP/CNL/CPL) mid-line starts a new visual row
// inside the same numbered line; vertical position is otherwise not modeled.
function renderCells(line, st) {
    const rows = [];
    let ch = [], cs = [], col = 0, css = styleCss(st);
    const blank = () => (st.bg ? 'background:' + st.bg : '');
    const put = c => {
        while (ch.length < col) { ch.push(' '); cs.push(''); }
        ch[col] = c; cs[col] = css; col++;
    };
    const putText = s => {
        for (const c of s) {
            if (c === '\t') col = Math.min(MAX_COL, (Math.floor(col / 8) + 1) * 8);
            else put(c);
        }
    };
    const newRow = () => { rows.push(cellsToHtml(ch, cs)); ch = []; cs = []; };

    let last = 0, m;
    CTRL_RE.lastIndex = 0;
    while ((m = CTRL_RE.exec(line)) !== null) {
        putText(line.substring(last, m.index));
        last = CTRL_RE.lastIndex;
        const t = m[0];
        if (t === '\r') { col = 0; continue; }
        if (t === '\b') { col = Math.max(0, col - 1); continue; }
        if (!m[2] || isPrivate(m[1])) continue;
        const p = m[1].split(';');
        const n = Math.min(MAX_COL, Math.max(1, parseInt(p[0], 10) || 1));
        switch (m[2]) {
            case 'm': applySgr(st, m[1]); css = styleCss(st); break;
            case 'C': case 'a': col = Math.min(MAX_COL, col + n); break;
            case 'D': col = Math.max(0, col - n); break;
            case 'G': case '`': col = n - 1; break;
            case 'H': case 'f':
                if (ch.length) newRow();
                col = Math.min(MAX_COL, Math.max(1, parseInt(p[1], 10) || 1)) - 1;
                break;
            case 'E': case 'F': if (ch.length) newRow(); col = 0; break;
            case 'K': {
                const k = parseInt(p[0], 10) || 0;
                if (k === 0) { if (ch.length > col) { ch.length = col; cs.length = col; } }
                else if (k === 1) { for (let i = 0; i <= col && i < ch.length; i++) { ch[i] = ' '; cs[i] = blank(); } }
                else { ch = []; cs = []; }
                break;
            }
            case 'X': for (let i = col; i < Math.min(col + n, ch.length); i++) { ch[i] = ' '; cs[i] = blank(); } break;
            case 'P': ch.splice(col, n); cs.splice(col, n); break;
            case '@':
                if (col < ch.length) {
                    ch.splice(col, 0, ...new Array(n).fill(' '));
                    cs.splice(col, 0, ...new Array(n).fill(blank()));
                }
                break;
        }
    }
    putText(line.substring(last));
    rows.push(cellsToHtml(ch, cs));
    // .cont reserves the line-number gutter on continuation rows (hidden in wrap mode, where the hanging
    // indent already does that).
    return rows.join('<br><span class="cont"></span>');
}

// Render the text to HTML, one <div class="ln"> per source line. SGR state is carried ACROSS lines
// (a color left open on one line continues on the next, like a terminal); the cursor column resets at
// each newline. Line numbers are NOT emitted here -- they're drawn by a CSS counter on .ln (see the
// stylesheet), so they stay out of Ctrl+F find and copy/paste.
function ansiLinesToHtml(text) {
    const st = newState();
    const out = [];
    for (let line of text.split('\n')) {
        if (line.endsWith('\r')) line = line.slice(0, -1);          // CRLF line ending
        out.push('<div class="ln">' + (needsCells(line) ? renderCells(line, st) : renderSimple(line, st)) + '</div>');
    }
    return out.join('');
}

const VERSION = require('./package.json').version;
const TAG = 'ansi-viewer:';
const TARGET_EXTS = ['.log', '.ansi', '.ans'];

// Toggle state. `panels` maps a file's uri string to its open viewer panel — at most one per file, so
// the View<->Edit toggle reuses a single tab instead of spawning duplicates. activeViewerPanel/Uri
// track the focused viewer (for the title-bar buttons). `suppressed` holds uri strings the user chose
// to edit as text; autoOpen skips those so the file stays editable until they re-open it in the viewer.
const panels = new Map();
let activeViewerPanel = null;
let activeViewerUri = null;
const suppressed = new Set();
// Markdown uses VS Code's BUILT-IN preview (we don't own that webview). lastMdPreviewUri remembers the
// file we last previewed so the "Edit Markdown Source" button can suppress its auto-re-preview.
let lastMdPreviewUri = null;

// Build the full WebView HTML for `text`. wrap=true turns on CSS line wrapping (with a hanging indent
// so wrapped rows line up past the line-number gutter); wrap=false keeps each line on one row with
// horizontal scroll. Line numbers are a CSS counter on .ln rendered via ::before, so they don't appear
// in Ctrl+F searches or copied text; position:sticky pins the number column during horizontal scroll;
// :empty::after gives blank lines a full line-box so numbering stays aligned.
function buildHtml(text, wrap) {
    // CSP allows inline styles only -- no scripts. The panel has no interactive JS: its controls
    // (Edit / Toggle Wrap) live in the editor title bar, contributed via package.json.
    const csp = "default-src 'none'; style-src 'unsafe-inline'";
    const stats = ansiCountStats(text);
    const gutterCh = String(stats.lines).length;    // line-number column width, in characters
    const gut = gutterCh + 'ch + 1em + 16px';        // total horizontal space the number column occupies
    const header = '<div class="hdr">' +
                   'ANSI Viewer v' + VERSION + ' — ' + stats.escapes + ' SGR sequences, ' +
                   (stats.other ? stats.other + ' other escapes, ' : '') +
                   stats.lines + ' lines, ' + (text.length / 1024).toFixed(1) + ' KB' + (wrap ? ' — wrap on' : '') +
                   '</div>';
    return '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
        '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
        '<style>' +
        'body{font-family:\"Cascadia Code\",Consolas,\"Courier New\",monospace;font-size:13px;line-height:1.4;' +
        'background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);' +
        'margin:0;padding:0;counter-reset:ln;}' +
        '.hdr{font-family:sans-serif;font-size:11px;opacity:0.55;padding:4px 8px;border-bottom:1px solid #444;' +
        'position:sticky;top:0;left:0;background:var(--vscode-editor-background);z-index:2;}' +
        '.ln{counter-increment:ln;white-space:' + (wrap ? 'pre-wrap' : 'pre') + ';' +
        (wrap ? 'overflow-wrap:anywhere;padding-left:calc(' + gut + ');text-indent:calc(-1 * (' + gut + '));'
              : 'padding-right:8px;') + '}' +
        '.ln:empty::after{content:\" \";}' +
        '.ln::before{content:counter(ln);display:inline-block;box-sizing:content-box;width:' + gutterCh + 'ch;' +
        'padding:0 1em 0 8px;margin-right:8px;text-align:right;text-indent:0;' +
        'color:var(--vscode-editorLineNumber-foreground,#858585);background:var(--vscode-editor-background);' +
        'border-right:1px solid #333;user-select:none;position:sticky;left:0;z-index:1;}' +
        // Continuation rows (a cursor jump mid-line) get an empty gutter cell; wrap mode's hanging indent
        // already leaves that space, so there it's hidden.
        (wrap ? '.cont{display:none;}'
              : '.cont{display:inline-block;box-sizing:content-box;width:' + gutterCh + 'ch;padding:0 1em 0 8px;' +
                'margin-right:8px;background:var(--vscode-editor-background);border-right:1px solid #333;' +
                'user-select:none;position:sticky;left:0;z-index:1;}.cont::before{content:\" \";}') +
        '</style></head>' +
        '<body>' + header + ansiLinesToHtml(text) + '</body></html>';
}

// Read `uri` and (re)render it into `panel` with the given wrap mode.
function renderViewer(panel, uri, wrap) {
    let text;
    try { text = fs.readFileSync(uri.fsPath, 'utf8'); }
    catch (e) {
        panel.webview.html = '<!DOCTYPE html><html><body><pre>Read failed: ' + escapeHtml(String(e)) + '</pre></body></html>';
        return;
    }
    panel.webview.html = buildHtml(text, wrap);
}

// Open `uri` in the ANSI Viewer: reveal the existing panel for this file if one is open, else create a
// new one (line wrap off). One panel per file is what keeps the View<->Edit toggle on a single tab.
function openViewer(uri) {
    const key = uri.toString();
    const existing = panels.get(key);
    if (existing) { existing.reveal(vscode.ViewColumn.Active); return; }
    const panel = vscode.window.createWebviewPanel(
        'abel1502.ansi-log-viewer',
        'ANSI: ' + path.basename(uri.fsPath || uri.path),
        vscode.ViewColumn.Active,
        // No scripts: the panel is static HTML; its controls live in the editor title bar.
        // enableFindWidget gives the panel VS Code's native Ctrl+F find over the rendered text.
        { enableScripts: false, enableFindWidget: true, retainContextWhenHidden: true }
    );
    panel.ansiUri = uri; panel.ansiWrap = false;
    panels.set(key, panel);
    activeViewerPanel = panel; activeViewerUri = uri;
    panel.onDidChangeViewState(e => { if (e.webviewPanel.active) { activeViewerPanel = panel; activeViewerUri = uri; } });
    panel.onDidDispose(() => {
        if (panels.get(key) === panel) panels.delete(key);
        if (activeViewerPanel === panel) { activeViewerPanel = null; activeViewerUri = null; }
    });
    renderViewer(panel, uri, false);
}

function isTarget(doc) {
    if (!doc || (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled')) return false;
    const p = (doc.uri.fsPath || doc.uri.path).toLowerCase();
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

    // Close any raw text-editor tab(s) showing `uri`. Viewer (webview) tabs have no .input.uri, so this
    // only closes the editable text editor, never the rendered panel.
    async function closeRawTabs(uri) {
        const key = uri.toString();
        for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
                const input = tab.input;
                if (input && input.uri && input.uri.toString() === key) {
                    try { await vscode.window.tabGroups.close(tab); }
                    catch (e) { console.error(TAG, 'close tab threw:', e); }
                }
            }
        }
    }

    // Close the built-in Markdown PREVIEW tab(s) for `uri` (webview tabs have a viewType but no .uri, so
    // we match the markdown.preview viewType plus the file's basename in the tab label).
    async function closeMdPreviewTabs(uri) {
        const base = (uri.path || '').split('/').pop();
        for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
                const input = tab.input;
                if (input && input.viewType && String(input.viewType).indexOf('markdown.preview') >= 0 &&
                    (!base || (tab.label || '').indexOf(base) >= 0)) {
                    try { await vscode.window.tabGroups.close(tab); }
                    catch (e) { console.error(TAG, 'close md preview tab threw:', e); }
                }
            }
        }
    }

    // Show `uri` as the rendered viewer: drop edit-suppression, open/reveal the single viewer panel,
    // then close the raw editor tab so only the viewer remains.
    async function showViewer(uri) {
        suppressed.delete(uri.toString());
        openViewer(uri);
        await closeRawTabs(uri);
    }

    // Show `uri` as editable text: suppress auto-flip, open the raw editor, dispose the viewer panel.
    async function showEditor(uri) {
        suppressed.add(uri.toString());
        await vscode.commands.executeCommand('vscode.openWith', uri, 'default', { viewColumn: vscode.ViewColumn.Active });
        const panel = panels.get(uri.toString());
        if (panel) panel.dispose();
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

    // Auto-flip a freshly-opened/-focused document, unless the user is editing it or turned it off. .log/.ansi/.ans go to
    // our ANSI viewer; .md goes to the built-in Markdown preview. openViewer dedups, so no duplicate tabs.
    // Each kind is gated by its own setting (read on every call, so changes apply without a reload):
    // ansiLogViewer.autoPreview.logs (default on) and ansiLogViewer.autoPreview.markdown (default off).
    function autoOpen(doc, reason) {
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
        console.log(TAG, 'auto-open (' + reason + ')', doc.uri.toString());
        showViewer(doc.uri);
    }

    context.subscriptions.push(
        // "Open in ANSI Viewer" (command palette + title-bar "V" button on .log/.ansi/.ans text editors).
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.open', (arg) => {
            let uri = arg && arg.fsPath ? arg : null;
            if (!uri && vscode.window.activeTextEditor) uri = vscode.window.activeTextEditor.document.uri;
            if (!uri) { vscode.window.showWarningMessage('ANSI Viewer: no file to open.'); return; }
            showViewer(uri);
        }),
        // "Edit as Text" (title-bar pencil button, shown while a viewer is active): show the raw editor.
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.edit', () => {
            if (activeViewerUri) showEditor(activeViewerUri);
        }),
        // "Toggle Line Wrap" (title-bar word-wrap button in the viewer): flip the active panel's wrap mode
        // and re-render it (rebuild its HTML with the new wrap setting).
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.toggleWrap', () => {
            const panel = activeViewerPanel;
            if (!panel) return;
            panel.ansiWrap = !panel.ansiWrap;
            renderViewer(panel, panel.ansiUri || activeViewerUri, panel.ansiWrap);
        }),
        // "Open Markdown Preview" (title-bar "V" button on a .md text editor).
        vscode.commands.registerCommand('abel1502.ansi-log-viewer.mdPreview', (arg) => {
            let uri = arg && arg.fsPath ? arg : null;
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

        // 2026-10-26 Claude Opus 5.5: auto-flip only documents the user actually sees in an editor.
        // There is deliberately NO workspace.onDidOpenTextDocument listener: that event also fires for
        // invisible documents other extensions open with workspace.openTextDocument() -- e.g. Claude
        // Code opens every file it reads or edits that way, to check it for unsaved changes -- and
        // flipping those popped an unasked-for preview tab up in front of whatever the user was typing.
        // Opening a file in an editor makes it the active editor, so this one event covers every open
        // the user makes, including switching to a .md/.log tab.
        vscode.window.onDidChangeActiveTextEditor(e => { if (e) autoOpen(e.document, 'onDidChangeActiveTextEditor'); })
    );

    // 2026-10-26 Claude Opus 5.5: catch up on what was already on screen before activate() ran.
    // The file that triggered activation (onLanguage:log) may already be showing. Only VISIBLE editors
    // count, not workspace.textDocuments, which also holds documents nobody opened in an editor.
    vscode.window.visibleTextEditors.forEach(e => autoOpen(e.document, 'startup'));
}

function deactivate() {}

module.exports = { activate, deactivate };
