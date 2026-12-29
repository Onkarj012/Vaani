import { createContext, useContext } from "react";

export interface FieldLabel {
  labelId: string;
  descriptionId?: string;
}

/** Set by a settings row so the control inside it is announced by the row's visible text. */
export const FieldLabelContext = createContext<FieldLabel | null>(null);

// ARIA attributes for a control: its own label when given, else the row's text.
export function useFieldLabel(ariaLabel?: string) {
  const field = useContext(FieldLabelContext);
  if (ariaLabel || !field) return { "aria-label": ariaLabel };
  return {
    "aria-labelledby": field.labelId,
    "aria-describedby": field.descriptionId,
  };
}
