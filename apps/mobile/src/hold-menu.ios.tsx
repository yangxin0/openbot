// A bot's or a section's menu on an iPhone: the system's own, opened by holding (Link.Menu). A tap follows
// the link, if it has one. The same items as on Android (hold-menu.tsx).

import { Link } from "expo-router";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { Pressable } from "react-native";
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

/**
 * Holding it opens the menu; a tap follows `href`. Without one it is a heading, which a tap leaves as it is.
 * The link hands its press to the row itself (asChild through Link.Trigger): views inside the link's own
 * text never got the tap.
 */
export function HoldMenu({
  href,
  label,
  items,
  children,
  a11yRole,
}: {
  href?: string;
  label: string;
  items: HoldItem[];
  children: ReactNode;
  /** What it is without a link, for VoiceOver: a heading (a section), unless it says otherwise (a fact: "text"). */
  a11yRole?: "header" | "text";
}) {
  return (
    <Link href={(href ?? "/") as never} asChild onPress={href ? undefined : (e) => e.preventDefault()}>
      <Link.Trigger>
        <Pressable accessibilityLabel={label} accessibilityRole={href ? "link" : (a11yRole ?? "header")}>
          {children}
        </Pressable>
      </Link.Trigger>
      <Link.Menu>{items.map(item)}</Link.Menu>
    </Link>
  );
}
