"use client";

import React, { useEffect, useId, useRef, useState } from "react";

export interface CardMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  /** Keeps the menu open and leaves focus on the item (e.g. "Copied" feedback). */
  keepOpen?: boolean;
}

interface CardActionsMenuProps {
  /** Accessible name for the button, e.g. "More actions for Rain Poem". */
  label: string;
  items: CardMenuItem[];
}

/**
 * A menu button (WAI-ARIA APG pattern): Enter, Space or Down opens it on the first item, Up
 * on the last; Up, Down, Home and End move; Escape closes it and returns to the button; Tab
 * or a click outside closes it.
 */
export function CardActionsMenu({ label, items }: CardActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[focusIndex]?.focus();
  }, [open, focusIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const openAt = (index: number) => {
    setFocusIndex(index);
    setOpen(true);
  };

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };

  const onButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      openAt(0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      openAt(items.length - 1);
    }
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const last = items.length - 1;
    let next: number | null = null;
    if (e.key === "ArrowDown") next = focusIndex >= last ? 0 : focusIndex + 1;
    else if (e.key === "ArrowUp") next = focusIndex <= 0 ? last : focusIndex - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    } else if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    setFocusIndex(next);
  };

  const choose = (item: CardMenuItem) => {
    if (item.keepOpen) {
      item.onSelect();
      return;
    }
    // Close first, so an action that moves focus (Details, Remove) keeps it.
    close(true);
    item.onSelect();
  };

  return (
    <div className="card-menu" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="btn btn-sm btn-ghost card-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title="More actions"
        onClick={() => (open ? close(false) : openAt(0))}
        onKeyDown={onButtonKeyDown}
      >
        More
        <span aria-hidden="true" className="card-menu-caret">▾</span>
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={label} className="card-menu-list" onKeyDown={onMenuKeyDown}>
          {items.map((item, index) => (
            <button
              key={item.id}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={index === focusIndex ? 0 : -1}
              className={`card-menu-item${item.danger ? " card-menu-item-danger" : ""}`}
              onClick={() => choose(item)}
              onFocus={() => setFocusIndex(index)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
