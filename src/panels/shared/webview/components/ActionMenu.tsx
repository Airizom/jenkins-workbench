import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "../icons";
import { Button } from "./ui/button";

interface MenuAction {
  id: string;
  label: string;
  disabled?: boolean;
  run: () => void;
}

/** Arrow keys browse commands. Only activating a button runs its command. */
export function ActionMenu({
  label,
  disabled,
  actions
}: {
  label: string;
  disabled: boolean;
  actions: MenuAction[];
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [openAt, setOpenAt] = useState<"first" | "last" | null>(null);
  const open = openAt !== null && !disabled;

  useLayoutEffect(() => {
    const popup = menu.current;
    const button = trigger.current;
    if (disabled) {
      setOpenAt(null);
      return;
    }
    if (!openAt || !popup || !button) return;
    const items = popup.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    const rect = button.getBoundingClientRect();
    const gap = 4;
    const viewport = document.documentElement;
    popup.style.maxWidth = `${Math.max(0, viewport.clientWidth - 2 * gap)}px`;
    const offset = Math.min(0, viewport.clientWidth - rect.left - popup.offsetWidth - gap);
    popup.style.left = `${offset}px`;
    const below = viewport.clientHeight - rect.bottom - gap;
    const above = rect.top - gap;
    popup.style.maxHeight = "";
    const openAbove = popup.offsetHeight > below && above > below;
    popup.style.top = openAbove ? "auto" : "100%";
    popup.style.bottom = openAbove ? "100%" : "auto";
    popup.style.maxHeight = `${Math.max(0, openAbove ? above : below)}px`;
    items[openAt === "last" ? items.length - 1 : 0]?.focus();
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !popup.contains(event.target) &&
        !button.contains(event.target)
      )
        setOpenAt(null);
    };
    const closeOnResize = () => {
      if (popup.contains(document.activeElement)) button.focus();
      setOpenAt(null);
    };
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", closeOnResize);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", closeOnResize);
    };
  }, [disabled, openAt]);

  const closeAndFocusTrigger = () => {
    setOpenAt(null);
    trigger.current?.focus();
  };

  return (
    <div className="relative flex">
      <Button
        ref={trigger}
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpenAt(open ? null : "first")}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpenAt(event.key === "ArrowDown" ? "first" : "last");
          }
        }}
      >
        Actions… <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
      <div
        ref={menu}
        id={menuId}
        role="menu"
        aria-label={label}
        hidden={!open}
        onBlur={(event) => {
          if (
            event.relatedTarget !== trigger.current &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            setOpenAt(null);
        }}
        className="absolute z-50 my-1 w-max overflow-y-auto overscroll-contain rounded-md border border-popover-border bg-dropdown-list p-1 text-dropdown-foreground shadow-widget"
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            closeAndFocusTrigger();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeAndFocusTrigger();
            return;
          }
          if (
            event.key !== "ArrowDown" &&
            event.key !== "ArrowUp" &&
            event.key !== "Home" &&
            event.key !== "End"
          )
            return;
          event.preventDefault();
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
          );
          if (!(event.target instanceof HTMLButtonElement)) return;
          const current = items.indexOf(event.target);
          let next = current + (event.key === "ArrowDown" ? 1 : -1);
          if (event.key === "Home") next = 0;
          if (event.key === "End") next = items.length - 1;
          items[(next + items.length) % items.length]?.focus();
        }}
      >
        {actions.map((action) => (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            key={action.id}
            aria-disabled={action.disabled || undefined}
            className="block w-full rounded px-2 py-1.5 text-left text-xs hover:bg-list-hover hover:text-list-hoverForeground focus:bg-list-hover focus:text-list-hoverForeground focus-ring-inset aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (action.disabled) return;
              closeAndFocusTrigger();
              action.run();
            }}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}
