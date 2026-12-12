// A small button whose tap opens the system's menu (Jetpack Compose's DropdownMenu): the other ways to
// answer a card. The same items as on an iPhone (more-menu.ios.tsx).

import { Text as ComposeText, DropdownMenu, DropdownMenuItem, Host, TextButton } from "@expo/ui/jetpack-compose";
import { useState } from "react";
import { View } from "react-native";

export interface MoreItem {
  title: string;
  onPress: () => void;
}

/** `icon`: a glyph here, an SF Symbol on an iPhone (⌄ for the other ways, + to add). */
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
  const [open, setOpen] = useState(false);
  // Compose's menu has no label of its own: the view around it says what it is to TalkBack.
  return (
    <View accessible accessibilityRole="button" accessibilityLabel={label}>
      <Host matchContents>
        <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)}>
          <DropdownMenu.Trigger>
            <TextButton onClick={() => !disabled && setOpen(true)}>
              <ComposeText>{icon.android}</ComposeText>
            </TextButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {items.map((i) => (
              <DropdownMenuItem
                key={i.title}
                onClick={() => {
                  setOpen(false);
                  i.onPress();
                }}
              >
                <DropdownMenuItem.Text>
                  <ComposeText>{i.title}</ComposeText>
                </DropdownMenuItem.Text>
              </DropdownMenuItem>
            ))}
          </DropdownMenu.Items>
        </DropdownMenu>
      </Host>
    </View>
  );
}
