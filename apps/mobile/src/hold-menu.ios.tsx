// A bot's or a section's menu on an iPhone: the system's own, opened by holding (Link.Menu). A tap follows
// the link, if it has one. The same items as on Android (hold-menu.tsx).

import { Link } from "expo-router";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import type { HoldItem } from "./hold-items.ts";

/** The menu's own elements, made directly: Link.Menu reads its children's types, and finds nothing inside a component of ours. */
function item(i: HoldItem) {
  if ("items" in i)
    return (
      <Link.Menu key={i.title} title={i.title} icon={i.icon as SFSymbol}>
        {i.items.map(item)}
      </Link.Menu>
    );
  return (
    <Link.MenuAction key={i.title} title={i.title} icon={i.icon as SFSymbol} destructive={i.destructive} isOn={i.on} onPress={i.onPress} />
  );
}

/** Holding it opens the menu; a tap follows `href`. Without one it is a heading, which a tap leaves as it is. */
export function HoldMenu({ href, label, items, children }: { href?: string; label: string; items: HoldItem[]; children: ReactNode }) {
  return (
    <Link
      href={(href ?? "/") as never}
      accessibilityLabel={label}
      accessibilityRole={href ? "link" : "header"}
      onPress={href ? undefined : (e) => e.preventDefault()}
    >
      <Link.Trigger>{children}</Link.Trigger>
      <Link.Menu>{items.map(item)}</Link.Menu>
    </Link>
  );
}
