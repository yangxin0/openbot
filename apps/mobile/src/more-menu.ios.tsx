// A small button whose tap opens the system's menu (SwiftUI's Menu): the other ways to answer a card. The
// same items as on Android (more-menu.tsx).

import { Button, Divider, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, font, frame, disabled as off, padding, tint } from "@expo/ui/swift-ui/modifiers";
import { Fragment } from "react";
import { SWIFT_FONT, useColors } from "./theme.ts";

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
 * square, in the muted text's colour (not the system's blue). With `text`, the button is those words instead:
 * a button's (semibold, in a pill its caller draws), or with `plain` a row's value (what is chosen now).
 */
export function MoreMenu({
  label,
  items,
  disabled,
  icon = { ios: "chevron.down", android: "⌄" },
  text,
  plain,
  inside,
}: {
  label: string;
  items: MoreItem[];
  disabled?: boolean;
  icon?: { ios: string; android: string };
  text?: string;
  plain?: boolean;
  /** It sits inside a button, after its word (Allow ⌄): narrow, in that button's text colour. */
  inside?: string;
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
          ...(text && plain
            ? [font({ family: SWIFT_FONT.regular, size: 15 }), tint(c.muted), padding({ vertical: 12 })]
            : text
              ? [font({ family: SWIFT_FONT.semibold, size: 14 }), tint(c.text), padding({ horizontal: 12, vertical: 7 })]
              : inside
                ? [tint(inside), font({ size: 11, weight: "semibold" }), frame({ width: 26, height: 40 })]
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
