# Changelog

## 0.13.0

- Lines that a Windows console soft-wrapped (in logs captured through
  the Windows pseudo-console) are joined back into one line, under the
  first line's number; later line numbers still match the file.
- With line wrap on, lines wrap at the console's width as detected from
  the log, like the terminal showed them. New setting
  `ansiLogViewer.wrapColumn` sets that width by hand (`0` = detect,
  else the window width).
- A cursor jump at the very end of a line no longer adds an empty row.
- Wrapped lines lined up 1px short of the gutter; fixed.

## 0.12.1

- Choosing *Text Editor* in VS Code's editor picker while the viewer is
  open now sticks, like the *Edit as Text* button, instead of flipping
  straight back to the viewer.
- The header strip no longer repeats the file path, which the tab and
  breadcrumbs already show.

## 0.12.0

- Live reload: viewers update when the file changes, appending new
  lines incrementally and following the end of the file when scrolled
  to the bottom. Setting `ansiLogViewer.autoReload` (default `true`).
- The viewer is now a custom editor: its tab has the standard file
  context menu (Copy Path, Reveal in File Explorer, ...), breadcrumbs,
  and is restored after a restart.
- The header strip shows the file's full path.
- Toggling line wrap no longer re-renders the file.

## 0.11.0

- 256-color and truecolor (`38;5;n`, `38;2;r;g;b`, and the colon
  forms) for foreground, background and underline.
- More text styles: dim, inverse, hidden, strikethrough, overline,
  double/curly/dotted/dashed underline.
- Carriage return, backspace, tabs and in-line cursor movement and
  erasing are laid out like a terminal does, so padded columns line up
  and progress bars show their final state.
- Window titles, hyperlinks, cursor visibility, screen clears and other
  non-printing sequences no longer show up as garbage.

## 0.10.0 — first release of abel1502's fork

- New setting `ansiLogViewer.autoPreview.markdown` (default `false`):
  Markdown files no longer switch to the preview automatically unless
  you turn it on.
- New setting `ansiLogViewer.autoPreview.logs` (default `true`):
  turn off the automatic ANSI viewer for `.log`/`.ansi`/`.ans` files.
- Published as `abel1502.ansi-log-viewer-fork`; command and view IDs
  renamed so it does not clash with the original extension.

## 0.9.2 and earlier

Released by nerdfever as
[ANSI Log Viewer](https://github.com/nerdfever/ansi-viewer).
