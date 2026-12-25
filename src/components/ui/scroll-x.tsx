"use client";

// Horizontal scroll box for wide tables with a right-edge shadow while more
// columns are hidden to the right (review G-R design 2-3). No cue when the
// table fits.
import { useEffect, useRef, useState, type ReactNode } from "react";

export function ScrollX({ children, className = "", testId }: { children: ReactNode; className?: string; testId?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, []);
  return (
    <div className="relative">
      <div ref={box} className={`overflow-x-auto ${className}`} data-testid={testId}>
        {children}
      </div>
      {more && (
        <div
          aria-hidden
          data-testid="scroll-cue"
          className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-2xl bg-gradient-to-l from-forest/15 to-transparent"
        />
      )}
    </div>
  );
}
