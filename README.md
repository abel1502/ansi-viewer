# ANSI Log Viewer (abel1502's fork)

> This is a fork of [ANSI Log Viewer](https://github.com/nerdfever/ansi-viewer)
> by **nerdfever**, who wrote the viewer. The fork, maintained by
> [abel1502](https://github.com/abel1502/ansi-viewer), adds settings to
> control auto-preview and stops Markdown files from switching to the
> preview by default. Please report issues with the fork
> [here](https://github.com/abel1502/ansi-viewer/issues), not upstream.

Renders a file's ANSI escape sequences — the colors and styles your
build tools and loggers emit — in a WebView panel, with line numbers
and native Ctrl+F find. `.log`, `.ansi` and `.ans` files open in it
automatically (this can be turned off, see *Settings*).

## Why another ANSI viewer

Large files. Extensions that colorize via VS Code's per-byte
text-decoration API stall on multi-megabyte logs; this one hands the
whole file to the browser engine as HTML spans, which is what browsers
are good at. Multi-MB logs render fine.

## What you get

- **Colors and styles:** the 16-color palette, 256-color
  (`38;5;n`) and truecolor (`38;2;r;g;b`) foreground, background and
  underline colors; bold, dim, italic, underline (including double and
  curly), strikethrough, overline, inverse and hidden. Styling state
  carries across lines, like a real terminal.
- **Terminal-style line layout:** carriage returns overwrite the line
  (progress bars show their final state), backspace, cursor-forward and
  -back, column jumps, erase-in-line / erase-characters, insert and
  delete characters. A cursor jump to another row in the middle of a
  line starts a new visual row under the same line number. Window
  titles, hyperlinks, cursor show/hide, screen clears and other
  sequences without meaning in a static view are hidden.
- **Soft-wrapped lines joined back together.** Logs captured from a
  Windows console program (through the Windows pseudo-console) split
  every line that was wider than the console into pieces, joined by a
  cursor jump back up. The viewer recognizes that pattern and shows the
  line whole, under its first line number; later line numbers still
  match the file. The pattern also reveals the console's width.
- **Wrapping at the terminal's width.** With line wrap on, lines wrap
  at exactly the console width detected from the log (or the
  `ansiLogViewer.wrapColumn` setting), so the output looks the way it
  did in the terminal. Without either, lines wrap at the window edge.
- **Line numbers that stay out of your way** — drawn as CSS counters,
  so they never appear in Ctrl+F results or copied text, and the
  number column stays pinned during horizontal scroll.
- **Title-bar buttons** on the viewer: toggle line wrap (wrapped rows
  get a hanging indent past the number gutter), and *Edit as Text* to
  flip to the ordinary editor. On a `.log`/`.ansi`/`.ans` text editor,
  an eye button flips back to the viewer. One panel per file — the
  toggle reuses the tab instead of spawning duplicates. The View/Edit
  toggle is deliberately the RIGHTMOST title-bar action in both modes,
  so it sits in the same screen position either way and you can
  click-toggle without moving the mouse.
- **Live reload.** When the file changes, new lines are rendered
  incrementally (the part already shown is never parsed again), and a
  viewer scrolled to the bottom follows the end of the file, like
  `tail -f`. Files that are rewritten or truncated are re-rendered.
- **A real file tab.** The viewer is a custom editor, so its tab has
  the usual *Copy Path*, *Copy Relative Path* and *Reveal in File
  Explorer* items, breadcrumbs show where the file is, and open viewers
  come back after a restart. VS Code's own editor picker (*Reopen
  Editor With…*) switches between the viewer and the text editor just
  like the title-bar buttons do.
- **A stats strip** at the top: SGR and other escape sequence counts,
  line count, size.

## Markdown, too

The same view/edit convention is available for Markdown: title-bar
buttons flip a `.md` file between VS Code's built-in preview and its
source. In this fork, Markdown files open as source by default; turn on
`ansiLogViewer.autoPreview.markdown` to have them open in the preview
automatically, as the original extension does.

## Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `ansiLogViewer.autoPreview.logs` | `true` | Open `.log`, `.ansi` and `.ans` files in the ANSI viewer as soon as they are shown in an editor. |
| `ansiLogViewer.autoPreview.markdown` | `false` | Switch Markdown files to the built-in preview as soon as they are shown in an editor. |
| `ansiLogViewer.autoReload` | `true` | Update open viewers when their file changes. |
| `ansiLogViewer.wrapColumn` | `0` | Column to wrap at when line wrap is on. `0`: the console width detected from the log, else the window width. |

With either setting off, the title-bar buttons still open the viewer
or preview on demand. Changes take effect immediately, no reload
needed.

## Notes and limits

- Changes are picked up within about a second; on Windows a file that
  another process keeps open can report changes late, so the viewer
  also checks the file's size once a second.
- Vertical cursor movement is not modeled, apart from joining
  soft-wrapped lines: output that redraws earlier lines (full-screen
  apps, multi-line progress displays) shows each redraw where it occurs
  in the file.
- Wide characters (CJK, most emoji) take two columns in a terminal but
  may not take exactly two in the viewer's font, so wrapping at the
  terminal width can be off by a column on lines that contain them.
- Blinking text and alternate fonts are ignored.
- The viewer page loads nothing from outside: its CSP allows inline
  styles and a single inline script (which applies live updates) and
  nothing else.
- Editing a file the viewer has open: use *Edit as Text*; the file
  stays editable until you explicitly reopen it in the viewer.
