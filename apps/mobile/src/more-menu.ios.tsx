// A small button whose tap opens the system's menu (SwiftUI's Menu): the other ways to answer a card. The
// same items as on Android (more-menu.tsx).

import { Button, Divider, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, font, frame, disabled as off, padding, tint } from "@expo/ui/swift-ui/modifiers";
import { Fragment } from "react";
import { FONT, useColors } from "./theme.ts";

export interface MoreItem {
  title: string;
  onPress: () => void;
  /** It deletes or removes something (the system's red). */
  destructive?: boolean;
  /** The choice that is made now (a tick). */
  on?: boolean;
  /** A line before it: it does something else than the items above. */
  apart?: boolean;
}

/**
 * `icon`: an SF Symbol here, a glyph on Android (⌄ for the other ways, + to add). Its button is 44 points
 * square, in the muted text's colour (not the system's blue). With `text`, the button is those words instead.
 */
export function MoreMenu({
  label,
  items,
  disabled,
  icon = { ios: "chevron.down", android: "⌄" },
  text,
}: {
  label: string;
  items: MoreItem[];
  disabled?: boolean;
  icon?: { ios: string; android: string };
  text?: string;
}) {
  const c = useColors();
  return (
    <Host matchContents>
      <Menu
        label={text ?? ""}
        systemImage={text ? undefined : icon.ios}
        modifiers={[
          accessibilityLabel(label),
          off(!!disabled),
          ...(text
            ? [font({ family: FONT.semibold, size: 14 }), tint(c.text), padding({ horizontal: 12, vertical: 6 })]
            : [tint(c.muted), frame({ width: 44, height: 44 })]),
        ]}
      >
        {items.map((i) => (
          <Fragment key={i.title}>
            {i.apart ? <Divider /> : null}
            <Button
              label={i.title}
              systemImage={i.on ? "checkmark" : undefined}
              onPress={i.onPress}
              role={i.destructive ? "destructive" : undefined}
            />
          </Fragment>
        ))}
      </Menu>
    </Host>
  );
}
