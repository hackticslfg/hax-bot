import { Platform, StyleSheet, View } from "react-native";
import { BarMenu } from "./headerActions";
import type { IconName } from "./Icon";
import { type SFSymbolName, sfSymbolOf } from "./icons.sf";
import { withAlpha } from "./palette";
import { TOUCH } from "./rhythm";
import { useTheme } from "./theme";

/**
 * SwiftUI through Expo UI, for the system's own menu (iOS only: Android opens Material 3's, the bar's `BarMenu`).
 */
const swift = Platform.OS === "ios" ? (require("@expo/ui/swift-ui") as typeof import("@expo/ui/swift-ui")) : null;
const mods =
  Platform.OS === "ios"
    ? (require("@expo/ui/swift-ui/modifiers") as typeof import("@expo/ui/swift-ui/modifiers"))
    : null;

/** One action in a row's menu. */
export interface RowMenuItem {
  label: string;
  /** Our line icon; on iOS its SF Symbol (`sfSymbolOf`), as every icon of the app there. */
  icon: IconName;
  onPress: () => void;
  /** Red, and the system's destructive role on iOS ("Remove from workspace"). */
  destructive?: boolean;
  /**
   * The group it stands in: consecutive actions of one group form a section, with the system's line between sections
   * (what talks to someone above what removes them).
   */
  section?: string;
}

export interface RowMenuProps {
  /** What the button says to a screen reader ("Mais ações para Ana"). */
  label: string;
  /** Over the actions, small and faint, where the system's menu has a title (iOS): whom or what they act on. */
  title?: string;
  items: readonly RowMenuItem[];
  /**
   * As the finger lands on the "…", before the menu shows: to read what an action will need (what goes with a person
   * Remove takes out), so choosing it asks at once.
   */
  onOpen?: () => void;
}

/**
 * The circle the "…" stands in: 32 across, in the 44 target a row's buttons have (`TOUCH`), so it overhangs the
 * circle by 6 on each side.
 */
const CIRCLE = 32;
/** The "…" symbol: 15 points, semibold, so its three dots read at the circle's size as a bar's "…" does at 44. */
const SYMBOL = { size: 15, weight: "semibold" } as const;
/**
 * The circle is the ink this faint, as the system's bordered buttons fill theirs (tertiarySystemFill), in both themes
 * and on every iOS. Not glass: on iOS 26 the glass drew a 44-point bubble with a rim at the end of every row, far
 * louder than the quiet circle the row was drawn with.
 */
const FILL_ALPHA = 0.08;

/** Consecutive items of one section together, in their order. */
function groupsOf(items: readonly RowMenuItem[]) {
  const groups: RowMenuItem[][] = [];
  items.forEach((item, i) => {
    const last = groups[groups.length - 1];
    if (last && i > 0 && items[i - 1]?.section === item.section) last.push(item);
    else groups.push([item]);
  });
  return groups;
}

/**
 * A row's "…", wherever a row has actions on what it shows (a person, an account, a computer): a button that
 * looks like one, a quiet filled circle with the "…" in the middle. A tap opens the system's own menu from it (SwiftUI's `Menu`, the menu a
 * bar's "…" opens), each action with its symbol, the destructive ones red, a line between groups. On Android,
 * Material 3's menu from an icon button, as a bar's "…" opens (`BarMenu`).
 */
export function RowMenu({ label, title, items }: Omit<RowMenuProps, "onOpen">) {
  const { colors, scheme } = useTheme();
  if (items.length === 0) return null;
  if (!swift || !mods) {
    return (
      <View style={styles.android}>
        <BarMenu
          action={{
            icon: "more",
            sf: "ellipsis",
            label,
            menu: items.map((it) => ({
              label: it.label,
              icon: it.icon,
              sf: (sfSymbolOf(it.icon) ?? "circle") as SFSymbolName,
              ...(it.destructive ? { destructive: true } : {}),
            })),
          }}
          onPick={(j) => items[j]?.onPress()}
        />
      </View>
    );
  }
  const { accessibilityLabel, buttonStyle, contentShape, font, foregroundStyle, frame } = mods;
  const { menuIndicator, menuStyle, shapes, background } = mods;
  const groups = groupsOf(items);
  const action = (it: RowMenuItem) => {
    const sf = sfSymbolOf(it.icon);
    return (
      <swift.Button
        key={it.label}
        label={it.label}
        {...(sf ? { systemImage: sf as never } : {})}
        {...(it.destructive ? { role: "destructive" as const } : {})}
        onPress={it.onPress}
      />
    );
  };
  return (
    <View style={styles.ios}>
      <swift.Host style={styles.box} alignment="center" colorScheme={scheme}>
        <swift.Menu
          label={
            <swift.Image
              systemName="ellipsis"
              modifiers={[
                font({ size: SYMBOL.size, weight: SYMBOL.weight }),
                foregroundStyle(colors.ink),
                frame({ width: CIRCLE, height: CIRCLE }),
                background(withAlpha(colors.ink, FILL_ALPHA), shapes.circle()),
                // The whole 44 answers the finger, the circle in its middle.
                frame({ width: TOUCH, height: TOUCH }),
                contentShape(shapes.circle()),
              ]}
            />
          }
          modifiers={[menuStyle("button"), buttonStyle("plain"), menuIndicator("hidden"), accessibilityLabel(label)]}
        >
          {groups.map((group, i) =>
            // The first group carries the menu's title, as the system's menus head their choices.
            i === 0 && title ? (
              <swift.Section key={group[0]?.label} title={title}>
                {group.map(action)}
              </swift.Section>
            ) : (
              <swift.Section key={group[0]?.label}>{group.map(action)}</swift.Section>
            ),
          )}
        </swift.Menu>
      </swift.Host>
    </View>
  );
}

/**
 * The room the "…" takes at a row's end on iOS: its 44 target, overhanging the 32 circle by 6, pulled back by as much
 * at the end, so the circle's edge stands where the row's other marks end (16 from the row's end). A row keeps this
 * room in its line and draws the menu over it from outside its own press (`GroupedRow`).
 */
export const ROW_MENU_ROOM = { width: TOUCH, height: TOUCH, marginRight: -(TOUCH - CIRCLE) / 2 } as const;

const styles = StyleSheet.create({
  box: { width: TOUCH, height: TOUCH },
  ios: { marginRight: ROW_MENU_ROOM.marginRight },
  // Material's icon button (its 48 target around a 24 glyph), pulled back by its 12 at the end, as a list's trailing
  // icon stands.
  android: { marginRight: -12 },
});
