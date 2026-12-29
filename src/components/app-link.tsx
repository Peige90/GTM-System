// The app's only <Link> (eslint forbids importing next/link elsewhere): next/link with prefetching off.
// Every page reads the session at request time, so each prefetch is a full server render with database
// reads. A page with ~20 links fired ~20 such renders (~130 database transactions) right after it loaded,
// and a click in that window waited behind them on the 3-connection pool: sidebar navigation p95 was
// 1.1 s on production on 29/12 while a full page load was 0.6 s. With prefetching off a click makes one
// request, the same work as a page load. Segment config `prefetch = "force-disabled"` was tried first: it
// left the runtime-shell prefetches of these session-reading routes in place.
import Link from "next/link";
import type { ComponentProps } from "react";

export type AppLinkProps = Omit<ComponentProps<typeof Link>, "prefetch">;

export default function AppLink(props: AppLinkProps) {
  return <Link {...props} prefetch={false} />;
}
