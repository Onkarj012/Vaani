import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@renderer/lib/utils";
import { useFieldLabel } from "./field-label";

export interface SelectOption {
  value: string;
  label: string;
  /** Second line, shown in the list and in the closed control. */
  detail?: string;
}

// Renders a custom select menu.
export function Select({
  value,
  onChange,
  options,
  dropUp = false,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  dropUp?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const listboxId = useId();
  const valueId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const label = useFieldLabel(ariaLabel);
  const current = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    const items = listRef.current?.querySelectorAll<HTMLElement>("[role=option]");
    const selected = [...(items ?? [])].find(
      (item) => item.ariaSelected === "true",
    );
    (selected ?? items?.[0])?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      // Escape closes this list only, not the Settings panel around it.
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("[role=option]"),
    ];
    const index = items.findIndex((item) => item === document.activeElement);
    const next = {
      ArrowDown: Math.min(index + 1, items.length - 1),
      ArrowUp: Math.max(index - 1, 0),
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <div className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        {...label}
        aria-labelledby={
          label["aria-labelledby"] && `${label["aria-labelledby"]} ${valueId}`
        }
        aria-label={ariaLabel && `${ariaLabel}, ${current?.label ?? value}`}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-xl border border-line bg-card px-[13px] py-1.5 text-[13px] text-ink hover:border-ink/20 focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      >
        <span id={valueId} className="min-w-0 text-left">
          <span className={cn("block", !current?.detail && "truncate")}>
            {current?.label ?? value}
          </span>
          {current?.detail && (
            <span className="mt-0.5 block text-[11px] text-muted">
              {current.detail}
            </span>
          )}
        </span>
        <ChevronDown
          size={15}
          className={cn(
            "shrink-0 text-muted transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close options"
            className="fixed inset-0 z-20 cursor-default"
            onClick={close}
          />
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            {...label}
            onKeyDown={onListKeyDown}
            className={cn(
              "absolute left-0 z-30 max-h-56 min-w-full w-max max-w-[360px] overflow-y-auto rounded-2xl border border-line bg-bg p-1.5 shadow-card",
              dropUp ? "bottom-full mb-2" : "top-full mt-2",
            )}
          >
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={value === option.value}
                onClick={() => {
                  onChange(option.value);
                  close();
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors hover:bg-surface focus:bg-surface focus:outline-none",
                  value === option.value
                    ? "font-semibold text-accent-ink"
                    : "text-ink",
                )}
              >
                <span>
                  {option.label}
                  {option.detail && (
                    <span className="block text-[11.5px] font-normal text-muted">
                      {option.detail}
                    </span>
                  )}
                </span>
                {value === option.value && (
                  <Check size={14} className="shrink-0" />
                )}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
