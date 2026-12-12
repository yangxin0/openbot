// A bot's or a section's menu on Android: the system's own (Jetpack Compose), opened by holding; a tap
// follows the link, if it has one. A menu inside the menu ("Move to") becomes its items, each saying where.

import { Text as ComposeText, DropdownMenu, DropdownMenuItem, Host } from "@expo/ui/jetpack-compose";
import { router } from "expo-router";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import type { HoldItem } from "./hold-items.ts";

type Action = Extract<HoldItem, { onPress: () => void }>;
const flat = (items: HoldItem[], under = ""): Action[] =>
  items.flatMap((i) => ("items" in i ? flat(i.items, `${i.title}: `) : [{ ...i, title: `${under}${i.title}${i.on ? " ✓" : ""}` }]));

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
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole={href ? "link" : (a11yRole ?? "header")}
        accessibilityLabel={label}
        onPress={href ? () => router.push(href as never) : undefined}
        onLongPress={() => setOpen(true)}
        delayLongPress={500}
      >
        {children}
      </Pressable>
      <Host matchContents style={{ position: "absolute", right: 16, top: 8 }}>
        <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)}>
          <DropdownMenu.Trigger>
            <ComposeText> </ComposeText>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {flat(items).map((i) => (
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
