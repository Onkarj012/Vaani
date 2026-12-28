# Dictation

## How to get to it (user POV)

Click into a text field. Hold the hotkey (`Ctrl+Option+Shift+F9` in Vaani Test), wait for the overlay, speak, and release.

## Driving it

`verify.ts dictation` opens an empty TextEdit file, holds the hotkey, and plays a recorded sentence as the microphone. It then checks that:

- the overlay showed while speaking
- the sentence is in TextEdit exactly once, with every word right
- Vaani reported the text as inserted
- the clipboard holds what it held before
- History saved the same text, and the History page shows it

It also prints the time from release to finished. That number depends on the network, so compare several runs before you call something slower.

## Not covered

- A real microphone, quiet speech, or Bluetooth
- Apps other than TextEdit. Browsers and Electron apps insert text differently
- Toggle mode, cancelling, and sleep or wake during a dictation

## Gotchas

- Groq sometimes rejects a working key, and Vaani then uses OpenRouter. The run still passes, but prints 2 speech requests and takes longer.
- On macOS 27.4 the Accessibility list is called "System & App Protection Override". Add Vaani Test with **+**, then pick **Override System Protections**. If you pick **Choose Apps** and choose none, macOS removes the app again a few seconds later.
