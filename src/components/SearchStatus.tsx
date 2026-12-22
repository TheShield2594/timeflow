import React from "react";

interface Props {
  query: string;
  count: number;
  /** Singular and plural of what is being searched. */
  noun: readonly [one: string, many: string];
}

/**
 * What a search did, for anyone who can't see the list change (WCAG 4.1.3).
 *
 * Mount it unconditionally: assistive technology only announces a live region
 * that was already there when its text changed (#100), so rendering it with
 * the empty state would announce nothing.
 */
export const SearchStatus: React.FC<Props> = ({ query, count, noun: [one, many] }) => {
  const q = query.trim();
  return (
    <div className="visually-hidden" role="status">
      {q && (count === 0 ? `No ${many} match “${q}”` : `${count} ${count === 1 ? one : many} found`)}
    </div>
  );
};
