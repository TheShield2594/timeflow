import React, { forwardRef, useEffect, useId, useRef, useState } from "react";

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** A leading dot in the project's own colour. Colour is data: only pass this
   *  for a value whose colour *means* something (a project), never as decoration. */
  color?: string;
  /** Draws a rule under this option — how a short "recent" block is set apart
   *  from the full list without a heading row, which would break the
   *  option-index arithmetic the keyboard handling relies on. */
  dividerAfter?: boolean;
}

interface DropdownProps<T extends string> {
  options: DropdownOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Names the control for the reader — there is no visible <label> element. */
  ariaLabel: string;
  /** Shown, in the secondary colour, when `value` matches no option. */
  placeholder?: string;
  /** `inline` is a filter that sits in a line of text (Sort ·, Rounding ·);
   *  `chip` is a standalone control the size of the thing beside it. */
  variant?: "inline" | "chip";
  /** Which edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  /** Open downward, or upward when the trigger sits near the bottom (the
   *  floating action bar). */
  direction?: "down" | "up";
  className?: string;
}

/**
 * The app's one dropdown.
 *
 * `SegmentedControl` is still the right control wherever the alternatives are
 * worth showing at rest; this is for the cases where they aren't — a sort key,
 * an export-rounding rule, a project picked from a list too long to lay flat.
 * It is a button and a listbox, not a native <select>, so the open menu can
 * carry a project's colour dot and earn the same material as a sheet. Keyboard
 * and click-outside behave the way a <select> would.
 */
function DropdownInner<T extends string>(
  {
    options,
    value,
    onChange,
    ariaLabel,
    placeholder,
    variant = "inline",
    align = "start",
    direction = "down",
    className = "",
  }: DropdownProps<T>,
  ref: React.ForwardedRef<HTMLButtonElement>,
) {
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(selectedIndex < 0 ? 0 : selectedIndex);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typeahead = useRef({ query: "", at: 0 });
  const baseId = useId();

  // Merge the forwarded ref (TimerPage focuses the trigger on a nonce) with the
  // one we keep for returning focus after a selection.
  const setTriggerRef = (node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) (ref as React.MutableRefObject<HTMLButtonElement | null>).current = node;
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  // Opening lands on the current selection, not the top of the list.
  useEffect(() => {
    if (open) setActiveIndex(selectedIndex < 0 ? 0 : selectedIndex);
  }, [open, selectedIndex]);

  // A native button ignores aria-activedescendant, so a reader can't follow the
  // highlight if focus stays on it. Move DOM focus into the listbox while it is
  // open — the supported model — and hand it back to the trigger on close.
  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.children[activeIndex] as HTMLElement | undefined;
    node?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  // Focus goes back to the trigger from an effect, after the render that shows
  // the new value. Done inline it landed first, and since the trigger is now
  // named from its value, a reader announced the previous selection (#199).
  const refocusTrigger = useRef(false);
  useEffect(() => {
    if (!open && refocusTrigger.current) {
      refocusTrigger.current = false;
      triggerRef.current?.focus();
    }
  }, [open, selected?.label]);

  const commit = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
    refocusTrigger.current = true;
  };

  const openAt = (index: number) => {
    setOpen(true);
    setActiveIndex(index);
  };

  // The trigger only opens — once open, focus is in the listbox below, which
  // owns navigation.
  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAt(selectedIndex < 0 ? 0 : selectedIndex);
    }
  };

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, options.length - 1));
        return;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
        return;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        return;
      case "End":
        event.preventDefault();
        setActiveIndex(options.length - 1);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        commit(activeIndex);
        return;
      case "Escape":
        event.preventDefault();
        setOpen(false);
        refocusTrigger.current = true;
        return;
      case "Tab":
        setOpen(false);
        return;
      default:
        break;
    }

    // Type-ahead: jump the highlight to the next label starting with what was
    // typed, the way a native select does.
    if (event.key.length === 1 && /\S/.test(event.key)) {
      const now = Date.now();
      const state = typeahead.current;
      state.query = now - state.at > 600 ? event.key : state.query + event.key;
      state.at = now;
      const query = state.query.toLowerCase();
      for (let step = 1; step <= options.length; step++) {
        const index = (activeIndex + step) % options.length;
        if (options[index].label.toLowerCase().startsWith(query)) {
          setActiveIndex(index);
          break;
        }
      }
    }
  };

  return (
    <div
      ref={wrapperRef}
      className={`dropdown${className ? ` ${className}` : ""}`}
      data-open={open}
    >
      <button
        ref={setTriggerRef}
        type="button"
        className={`dropdown__trigger dropdown__trigger--${variant}${selected ? "" : " dropdown__trigger--empty"}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        // aria-label would *replace* the button's content as its name, so the
        // picker read "Project" whether or not anything was chosen (#199).
        // Naming it from the label and the value together announces both.
        aria-labelledby={`${baseId}-label ${baseId}-value`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={handleTriggerKeyDown}
      >
        {selected?.color !== undefined && (
          <span className="dot" style={{ "--pc": selected.color } as React.CSSProperties} />
        )}
        <span id={`${baseId}-label`} className="visually-hidden">{ariaLabel}</span>
        <span id={`${baseId}-value`} className="dropdown__value">{selected ? selected.label : placeholder ?? ""}</span>
        <svg
          className="dropdown__chev"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul
          ref={listRef}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel}
          aria-activedescendant={`${baseId}-opt-${activeIndex}`}
          className={`dropdown__menu dropdown__menu--${direction} dropdown__menu--${align}`}
          onKeyDown={handleListKeyDown}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${baseId}-opt-${index}`}
              role="option"
              aria-selected={option.value === value}
              className={`dropdown__option${index === activeIndex ? " dropdown__option--active" : ""}${option.dividerAfter ? " dropdown__option--divided" : ""}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => commit(index)}
            >
              {option.color !== undefined && (
                <span className="dot" style={{ "--pc": option.color } as React.CSSProperties} />
              )}
              <span className="dropdown__option-label">{option.label}</span>
              {option.value === value && (
                <svg
                  className="dropdown__check"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// forwardRef drops the generic, so re-assert it: the exported Dropdown stays
// generic over the option value type while still forwarding a button ref.
export const Dropdown = forwardRef(DropdownInner) as <T extends string>(
  props: DropdownProps<T> & { ref?: React.ForwardedRef<HTMLButtonElement> },
) => React.ReactElement;
