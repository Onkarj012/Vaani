# Overlay save prompts dismiss with Escape and do not treat Enter as save

- rejected: mapping Enter to save while the prompt is focused; a global Escape shortcut that works outside the overlay window
- why: the prompt already takes keyboard focus, so Escape should return the user to what they were doing without saving. Enter stays on the focused button so a key meant for the previous app cannot create a snippet or dictionary rule.
- source: nightshift surprise "overlay prompt keyboard"
- status: active
