# Fonts ship inside the app, and the renderer makes no remote font requests

- rejected: keep the Google Fonts stylesheet and move it after first paint; load fonts from Fontshare or another CDN.
- why: the main window's page load waited for the Google stylesheet, and the hotkey registered only after that load. On a slow or filtered network the hotkey came late, or never arrived.
- source: T3 thread eb346771-064d-4c2d-8eee-93ad91eeb6ab (10WH hunt, claude-startup)
- status: active
