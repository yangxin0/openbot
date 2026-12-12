// What a hold menu holds (hold-menu.ios.tsx, hold-menu.tsx): actions, and menus of actions.

export type HoldItem =
  | {
      title: string;
      /** An SF Symbol on iOS; Android's menu shows words only. */
      icon: string;
      onPress: () => void;
      destructive?: boolean;
      /** A choice that is on (a tick). */
      on?: boolean;
    }
  | { title: string; icon: string; items: HoldItem[] };
