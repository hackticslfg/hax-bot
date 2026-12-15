import { requireNativeView, requireOptionalNativeModule } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { type Edge, edgeStrengths, edgeWash } from "./edge-blur";
import { withAlpha } from "./palette";
import { useTheme } from "./theme";

/**
 * The soft edges' blur: iOS only. The one switch for it: off, a conversation keeps only the wash under the bar, and the
 * field's box its own ground.
 */
export const EDGE_BLUR = Platform.OS === "ios" && requireOptionalNativeModule("ChatEdge") !== null;

const Material = EDGE_BLUR
  ? requireNativeView<ViewProps & { dark: boolean; strengths: number[] }>("ChatEdge", "ChatEdgeView")
  : null;
const Anchor =
  EDGE_BLUR && Number.parseInt(String(Platform.Version), 10) >= 26
    ? requireNativeView<ViewProps>("ChatEdge", "ChatScrollAnchor")
    : null;

/** Keep the list's native scroll edge from ending at the navigation bar, halfway through the name pill. */
export const chatScrollAnchor = Anchor ? (
  <Anchor pointerEvents="none" collapsable={false} style={{ position: "absolute", width: 0, height: 0 }} />
) : null;

/** `AccessibilityInfo.isReduceTransparencyEnabled` (iOS), kept up to date. */
function useReducedTransparency(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    let alive = true;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((v) => {
        if (alive) setReduced(v);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceTransparencyChanged", setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/**
 * Where a conversation goes under the floating bar or the field (`edge`): it blurs more and more toward the screen's
 * edge (`edgeStrengths`) under a wash of the page's `color` (`edgeWash`), as the system's soft edge does under its own
 * bars, so a message passing there dissolves instead of being cut by a ruler. Sized and placed by `style`; never in
 * the way of a touch. `wash: false` over a background, whose own band (`WallpaperBand`) is the wash. The wash alone on
 * Android, on builds without the native view and with Reduce Transparency.
 */
export const EdgeBlur = memo(function EdgeBlur({
  edge,
  color,
  hold,
  wash = true,
  style,
}: {
  edge: Edge;
  color: string;
  /** How far from the edge the wash stays strong, as a share of the band (`edgeWash`). */
  hold: number;
  wash?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { scheme } = useTheme();
  const reduced = useReducedTransparency();
  const strengths = useMemo(() => edgeStrengths(edge, hold), [edge, hold]);
  const { alphas, locations } = edgeWash(edge, hold);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.band, style]}
    >
      {Material && !reduced ? (
        <Material dark={scheme === "dark"} strengths={strengths} style={StyleSheet.absoluteFill} />
      ) : null}
      {wash ? (
        <LinearGradient
          colors={[withAlpha(color, alphas[0]), withAlpha(color, alphas[1]), withAlpha(color, alphas[2])]}
          locations={locations}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  band: { position: "absolute", left: 0, right: 0, overflow: "hidden" },
});
