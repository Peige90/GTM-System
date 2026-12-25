"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { withParams } from "../links";
import { Icon } from "../ui/icons";

/** Free-text search kept in the URL (`q`), applied 400 ms after typing stops or on Enter. */
export function SearchBox({ value, basePath, query, placeholder }: { value: string; basePath: string; query: string; placeholder: string }) {
  const router = useRouter();
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apply = (v: string) => {
    const q = v.trim();
    if (q === value) return;
    router.push(withParams(query, { q: q ? q : undefined, page: undefined }, basePath), { scroll: false });
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <label className="relative block w-64">
      <span className="sr-only">Search</span>
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cool-gray">
        <Icon name="search" size={16} />
      </span>
      <input
        type="search"
        value={text}
        maxLength={200}
        placeholder={placeholder}
        data-testid="list-search"
        onChange={(e) => {
          setText(e.target.value);
          if (timer.current) clearTimeout(timer.current);
          const v = e.target.value;
          timer.current = setTimeout(() => apply(v), 400);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            if (timer.current) clearTimeout(timer.current);
            apply(text);
          }
        }}
        className="w-full rounded-xl border border-line bg-white py-2 pl-9 pr-3 text-meta text-forest outline-none placeholder:text-cool-gray focus:border-leaf-soft focus:ring-2 focus:ring-mint-line"
      />
    </label>
  );
}
