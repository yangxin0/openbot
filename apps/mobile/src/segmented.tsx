// A choice of a few on Android: Material's segmented buttons (Jetpack Compose). The same choices as on an
// iPhone (segmented.ios.tsx).

import { Text as ComposeText, Host, SegmentedButton, SingleChoiceSegmentedButtonRow } from "@expo/ui/jetpack-compose";
import { View } from "react-native";

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  wide,
}: {
  label: string;
  options: readonly { value: T; title: string }[];
  value: T;
  onChange: (value: T) => void;
  wide?: boolean;
}) {
  return (
    <View accessibilityLabel={label} style={wide ? { alignSelf: "stretch" } : undefined}>
      <Host matchContents={wide ? { vertical: true } : true}>
        <SingleChoiceSegmentedButtonRow>
          {options.map((o) => (
            <SegmentedButton key={o.value} selected={o.value === value} onClick={() => onChange(o.value)}>
              <SegmentedButton.Label>
                <ComposeText>{o.title}</ComposeText>
              </SegmentedButton.Label>
            </SegmentedButton>
          ))}
        </SingleChoiceSegmentedButtonRow>
      </Host>
    </View>
  );
}
