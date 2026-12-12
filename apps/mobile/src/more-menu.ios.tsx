// A small button whose tap opens the system's menu (SwiftUI's Menu): the other ways to answer a card. The
// same items as on Android (more-menu.tsx).

import { Button, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, frame, disabled as off, tint } from "@expo/ui/swift-ui/modifiers";
import { useColors } from "./theme.ts";

export interface MoreItem {
  title: string;
  onPress: () => void;
}

/** `icon`: an SF Symbol here, a glyph on Android (⌄ for the other ways, + to add). */
/** Its button is 44 points square, in the text's colour (not the system's blue). */
export function MoreMenu({
  label,
  items,
  disabled,
  icon = { ios: "chevron.down", android: "⌄" },
}: {
  label: string;
  items: MoreItem[];
  disabled?: boolean;
  icon?: { ios: string; android: string };
}) {
  const c = useColors();
  return (
    <Host matchContents>
      <Menu
        label=""
        systemImage={icon.ios}
        modifiers={[accessibilityLabel(label), off(!!disabled), tint(c.muted), frame({ width: 44, height: 44 })]}
      >
        {items.map((i) => (
          <Button key={i.title} label={i.title} onPress={i.onPress} />
        ))}
      </Menu>
    </Host>
  );
}
