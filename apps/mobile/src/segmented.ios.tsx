// A choice of a few (Ask or Allow; soft shapes or the antenna character): the system's segmented control
// (SwiftUI's Picker). The same choices as on Android (segmented.tsx).

import { Host, Picker, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  wide,
}: {
  /** What is chosen, for VoiceOver. */
  label: string;
  options: readonly { value: T; title: string }[];
  value: T;
  onChange: (value: T) => void;
  /** As wide as its place; else as wide as its words. */
  wide?: boolean;
}) {
  return (
    <Host matchContents={wide ? { vertical: true } : true} style={wide ? { alignSelf: "stretch" } : undefined}>
      <Picker
        selection={value}
        onSelectionChange={(v) => onChange(v as T)}
        modifiers={[pickerStyle("segmented"), accessibilityLabel(label)]}
      >
        {options.map((o) => (
          <Text key={o.value} modifiers={[tag(o.value)]}>
            {o.title}
          </Text>
        ))}
      </Picker>
    </Host>
  );
}
