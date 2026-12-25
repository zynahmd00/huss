"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

interface HoldToConfirmButtonProps {
  onConfirm: () => void;
  holdDuration?: number;
  disabled?: boolean;
  className?: string;
  fillClassName?: string;
  title?: string;
  ariaLabel?: string;
  holdingLabel?: string;
  children: ReactNode;
}

export default function HoldToConfirmButton({
  onConfirm,
  holdDuration = 1200,
  disabled = false,
  className = "",
  fillClassName = "bg-rose-500/35",
  title,
  ariaLabel,
  holdingLabel,
  children,
}: HoldToConfirmButtonProps) {
  const [isHolding, setIsHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmedRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    confirmedRef.current = false;
    setIsHolding(false);
  }, []);

  const startHold = useCallback(() => {
    if (disabled || timerRef.current) return;
    confirmedRef.current = false;
    setIsHolding(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      confirmedRef.current = true;
      setIsHolding(false);
      onConfirm();
    }, holdDuration);
  }, [disabled, holdDuration, onConfirm]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        startHold();
      }}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      onBlur={cancelHold}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          startHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          if (!confirmedRef.current) {
            cancelHold();
          } else {
            confirmedRef.current = false;
          }
        }
      }}
      className={`relative overflow-hidden select-none touch-none ${className}`}
    >
      <span
        aria-hidden="true"
        style={{
          transform: isHolding ? "scaleX(1)" : "scaleX(0)",
          transformOrigin: "left center",
          transition: isHolding
            ? `transform ${holdDuration}ms linear`
            : "transform 180ms ease-out",
        }}
        className={`pointer-events-none absolute inset-0 ${fillClassName}`}
      />
      <span className="relative z-10 inline-flex items-center justify-center gap-1.5">
        {isHolding && holdingLabel ? holdingLabel : children}
      </span>
    </button>
  );
}
