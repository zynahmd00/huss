"use client";

import { useEffect, useRef } from "react";

const MAX_PULL_PX = 32;

function dampOffset(rawDelta: number): number {
  const sign = rawDelta < 0 ? -1 : 1;
  const abs = Math.abs(rawDelta);
  return sign * MAX_PULL_PX * (1 - Math.exp(-abs / 140));
}

export function useElasticOverscroll<
  TScroll extends HTMLElement = HTMLDivElement,
  TContent extends HTMLElement = HTMLDivElement,
>() {
  const scrollRef = useRef<TScroll | null>(null);
  const contentRef = useRef<TContent | null>(null);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    const contentEl = contentRef.current;
    if (!scrollEl) return;

    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let startY: number | null = null;
    let activeEdge: "top" | "bottom" | null = null;
    let pulled = false;

    const applyTransform = (offsetY: number, animateBack: boolean) => {
      const target = contentRef.current;
      if (!target) return;
      target.style.transition = animateBack
        ? "transform 320ms cubic-bezier(0.22, 1, 0.36, 1)"
        : "none";
      target.style.transform =
        offsetY === 0 ? "" : `translate3d(0, ${offsetY.toFixed(2)}px, 0)`;
    };

    const reset = () => {
      if (pulled) {
        applyTransform(0, true);
      }
      startY = null;
      activeEdge = null;
      pulled = false;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const atTop = scrollEl.scrollTop <= 0;
      const atBottom =
        scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 1;
      if (!atTop && !atBottom) return;
      startY = e.touches[0].clientY;
      activeEdge = atTop ? "top" : "bottom";
      pulled = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (startY === null || !activeEdge || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;

      // Re-check boundary dynamically so normal scrolling stays untouched
      if (activeEdge === "top" && dy > 0 && scrollEl.scrollTop <= 0) {
        pulled = true;
        applyTransform(dampOffset(dy), false);
      } else if (
        activeEdge === "bottom" &&
        dy < 0 &&
        scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 1
      ) {
        pulled = true;
        applyTransform(dampOffset(dy), false);
      } else if (pulled) {
        applyTransform(0, false);
        pulled = false;
      }
    };

    scrollEl.addEventListener("touchstart", onTouchStart, { passive: true });
    scrollEl.addEventListener("touchmove", onTouchMove, { passive: true });
    scrollEl.addEventListener("touchend", reset, { passive: true });
    scrollEl.addEventListener("touchcancel", reset, { passive: true });

    return () => {
      scrollEl.removeEventListener("touchstart", onTouchStart);
      scrollEl.removeEventListener("touchmove", onTouchMove);
      scrollEl.removeEventListener("touchend", reset);
      scrollEl.removeEventListener("touchcancel", reset);
      if (contentEl) {
        contentEl.style.transition = "";
        contentEl.style.transform = "";
      }
    };
  }, []);

  return { scrollRef, contentRef };
}
