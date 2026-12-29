import { useFieldLabel } from "./field-label"
import { cn } from "@renderer/lib/utils"

// Renders a labelled on or off switch.
export function Toggle({
  checked,
  onChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
  "aria-label"?: string
}) {
  const label = useFieldLabel(ariaLabel)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      {...label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-6 w-10 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-40",
        checked ? "bg-accent" : "bg-line shadow-[inset_0_0_0_1.5px_var(--color-control)]"
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-[0_1px_3px_#0003] transition-transform",
          checked && "translate-x-[16px]"
        )}
      />
    </button>
  )
}
