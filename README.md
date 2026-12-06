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

- **The 16-color SGR palette** (basic + bright, foreground and
  background), plus bold, italic and underline. Styling state carries
  across lines, like a real terminal.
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
- **A stats strip** at the top: SGR sequence count, line count, size.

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

With either setting off, the title-bar buttons still open the viewer
or preview on demand. Changes take effect immediately, no reload
needed.

## Notes and limits

- 256-color (`38;5;n`) and truecolor (`38;2;r;g;b`) sequences are not
  interpreted yet — only the classic 16-color codes.
- The panel is static HTML with no scripts (CSP `default-src 'none'`).
- Editing a file the viewer has open: use *Edit as Text*; the file
  stays editable until you explicitly reopen it in the viewer.
