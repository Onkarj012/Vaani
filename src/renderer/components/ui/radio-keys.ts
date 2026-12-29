import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

// Arrow keys for a role="radiogroup": moves focus to the next radio and selects it.
export function onRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const step = STEP[event.key];
  if (!step) return;
  event.preventDefault();
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
  const current = radios.findIndex((radio) => radio.ariaChecked === "true");
  const next = radios[(current + step + radios.length) % radios.length];
  next?.focus();
  next?.click();
}
