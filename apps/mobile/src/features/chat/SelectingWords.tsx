import { useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { PressScale, Text, useTheme, useToast } from "@/ui";
import { os } from "@/ui/Text";
import { variantMetrics } from "@/ui/type-scale";
import { useColors } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { CHAT_TEXT_MAX_SCALE } from "./logic";
import { useRowLook } from "./look";
import { useRowEnv } from "./row-env";
import { SelectingContext, type SelectingStore, selectableText, useSelectingNow } from "./selecting";

const noop = () => {};
const BODY = variantMetrics(os, "body");

/**
 * A message's words open to select, in their place in the conversation ("Select text"): the same size and color
 * as they read, everything selected at first, the system's handles to narrow it. A field with no keyboard whose words
 * always come back (a paste or a cut keeps nothing), its own menu hidden: the bar over the field copies and quotes
 * (`SelectingBar`). Leaving it (the field, the bar's "Done") puts the message back as it reads.
 */
export function SelectingWords({ id, body, ink }: { id: string; body: string; ink?: string | undefined }) {
  const store = useContext(SelectingContext);
  const { t } = useRowEnv();
  const c = useColors();
  const look = useRowLook();
  const text = useMemo(() => selectableText(body), [body]);
  return (
    <TextInput
      value={text}
      onChangeText={noop}
      showSoftInputOnFocus={false}
      contextMenuHidden
      multiline
      scrollEnabled={false}
      autoFocus
      selectTextOnFocus
      autoCorrect={false}
      spellCheck={false}
      autoCapitalize="none"
      accessibilityLabel={t("channel.selectText")}
      maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
      onSelectionChange={(e) => {
        const { start, end } = e.nativeEvent.selection;
        store?.pick(id, text.slice(Math.min(start, end), Math.max(start, end)).trim());
      }}
      onBlur={() => store?.end(id)}
      style={[styles.words, BODY, look.text, { color: ink ?? c.ink }]}
    />
  );
}

/**
 * Over the field while a message's words are open to select: "Copy" and "Quote" what is selected (a quote at the
 * field's caret, `useChatSend`'s `quoteText`), and "Done". Each puts the message back as it reads.
 */
export function SelectingBar({
  store,
  onQuote,
}: {
  store: SelectingStore;
  onQuote: (text: string, messageId: string) => void;
}) {
  const now = useSelectingNow(store);
  const { t } = useTranslation();
  const toast = useToast();
  const { colors, shadows, reducedMotion } = useTheme();
  if (!now) return null;
  const { id, picked } = now;
  const copy = () => {
    void copyText(picked, { confirm: () => toast({ title: t("contextMenu.textCopied"), icon: "copy" }) }).then(
      (ok) => ok || toast({ title: t("mobile.app.failed"), icon: "x" }),
    );
    store.end();
  };
  const quote = () => {
    onQuote(picked, id);
    store.end();
  };
  return (
    <Animated.View
      entering={reducedMotion ? undefined : FadeIn.duration(160)}
      exiting={reducedMotion ? undefined : FadeOut.duration(120)}
      pointerEvents="box-none"
      style={styles.at}
    >
      {/* Raised over the conversation, as the field under it. */}
      <View style={[styles.bar, { backgroundColor: colors.raised, boxShadow: `${shadows.e2}, ${shadows.top}` }]}>
        <BarItem label={t("contextMenu.copy")} onPress={copy} disabled={!picked} />
        <View style={[styles.sep, { backgroundColor: colors.separator }]} />
        <BarItem label={t("contextMenu.quote")} onPress={quote} disabled={!picked} />
        <View style={[styles.sep, { backgroundColor: colors.separator }]} />
        <BarItem label={t("channel.selectDone")} onPress={() => store.end()} strong />
      </View>
    </Animated.View>
  );
}

function BarItem({
  label,
  onPress,
  disabled = false,
  strong = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  strong?: boolean;
}) {
  return (
    <PressScale
      to={0.94}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.item, disabled && styles.off]}
      contentStyle={styles.itemContent}
    >
      <Text variant="body" tone="ink" style={strong ? styles.strong : undefined}>
        {label}
      </Text>
    </PressScale>
  );
}

const BAR = 44;

const styles = StyleSheet.create({
  // The field's own box: no inset of its own, so the words stand exactly where they read.
  words: {
    padding: 0,
    margin: 0,
    paddingTop: 0,
    paddingBottom: 0,
    ...(Platform.OS === "android" ? { textAlignVertical: "top" as const } : null),
  },
  at: { alignSelf: "center", marginBottom: 8 },
  bar: { flexDirection: "row", alignItems: "center", height: BAR, borderRadius: BAR / 2, paddingHorizontal: 4 },
  item: { height: BAR, minWidth: 64, paddingHorizontal: 16 },
  itemContent: { alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.4 },
  strong: { fontWeight: "600" },
  sep: { width: StyleSheet.hairlineWidth, height: 20 },
});
