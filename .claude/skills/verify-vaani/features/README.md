# Feature map

"By hand" means `verify.ts` does not cover it yet. Do it in Vaani Test (`scripts/test-app.sh start`) and capture the proof yourself.

| Feature | How a user reaches it | What proves it works | Check |
|---|---|---|---|
| [Dictation](dictation.md) | Hold the hotkey in any text field, speak, release | The words appear once at the cursor | `dictation` |
| History | Sidebar → History | The dictation is listed with the inserted text | `dictation` |
| Snippets | Sidebar → Snippets, then say the trigger while dictating | The snippet's text is inserted, not the trigger | `page Snippets` opens the page. Expansion by hand |
| Dictionary | Sidebar → Dictionary, then dictate the word | The corrected spelling is inserted | `page Dictionary` opens the page. Correction by hand |
| Paste latest | `Ctrl+Option+Shift+V` in a text field | The last dictation appears again | By hand |
| Settings | Settings in the sidebar | The change is still there after a restart | By hand |
