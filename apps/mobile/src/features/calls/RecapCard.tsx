import type { Message } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, MESSAGE_CARD_X, Text, useTheme, useToast } from "@/ui";
import { ACT_LINE } from "@/ui/ActLine";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { useDirectory } from "../shared/hooks";
import { callMinutes, callRecapOf, mayMakeTasks } from "./logic";
import { useMakeTasks } from "./queries";
import type { CallRecapCard } from "./types";

/** Action items the card lists before "and N more" (the full recap has them all). */
const ITEMS_ON_CARD = 3;
/**
 * An action item: its words (its task and due date under them, muted), and whose it is at the end of its first line,
 * never on a line of its own under the words (the web's `.ac-itemrow`). On the card and on the full recap.
 */
export function ActionItemRow({
  card,
  item,
  big,
}: {
  card: CallRecapCard;
  item: CallRecapCard["actionItems"][number];
  big?: boolean;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const facts = [
    item.taskNumber !== null ? t("mobile.phoneCall.recap.task", { number: item.taskNumber }) : null,
    item.due ? t("mobile.phoneCall.recap.due", { date: item.due }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={styles.item}>
      <View style={styles.itemText}>
        <Text variant={big ? "body" : "subhead"}>{item.text}</Text>
        {facts ? (
          <Text variant="footnote" tone="muted">
            {facts}
          </Text>
        ) : null}
      </View>
      <View style={styles.by}>
        {item.owner ? <Face who={{ type: item.owner.kind, id: item.owner.id }} size={18} live={false} /> : null}
        <Text variant="footnote" tone="muted" style={styles.byName}>
          {ownerName(t, dir.nameOf, card, item)}
        </Text>
      </View>
    </View>
  );
}

/** Faces the card's head shows before "+N". */
const FACES_ON_CARD = 5;

/** Who was in the call, each face over the one before it, cut out of it by a ring of `ground` (what is under them). */
export function RecapFaces({
  card,
  ground,
  size = 22,
  max = FACES_ON_CARD,
}: {
  card: CallRecapCard;
  ground: string;
  size?: number;
  max?: number;
}) {
  const shown = card.participants.slice(0, max);
  const more = card.participants.length - shown.length;
  if (shown.length === 0) return null;
  return (
    <View style={styles.faces} accessible={false}>
      {shown.map((p, i) => (
        <View
          key={`${p.kind}:${p.id}`}
          style={i > 0 ? [styles.over, { borderColor: ground, borderRadius: size / 3 }] : null}
        >
          <Face who={{ type: p.kind, id: p.id }} size={size} live={false} />
        </View>
      ))}
      {more > 0 ? (
        <Text variant="footnote" tone="muted">
          {` +${more}`}
        </Text>
      ) : null}
    </View>
  );
}

/** Recaps opened from their card, for the full recap's screen (it opens from the card, never on its own). */
const opened = new Map<string, CallRecapCard>();
export const recapOpened = (callId: string) => opened.get(callId) ?? null;

/** Who an action item is for, in words. */
export function ownerName(
  t: TFunction,
  nameOf: (who: { type: string; id: string }) => string,
  card: CallRecapCard,
  item: CallRecapCard["actionItems"][number],
) {
  if (!item.owner) return t("mobile.phoneCall.recap.noOwner");
  const named = card.participants.find((p) => p.kind === item.owner?.kind && p.id === item.owner.id)?.name;
  return named || nameOf({ type: item.owner.kind, id: item.owner.id });
}

/**
 * A call's recap in its conversation (ADR 0297, Lodi's message): action items with who they are for first, the call's
 * length and who was in it, "Make tasks" once for everyone, and the whole recap with its transcript a tap away.
 */
export function RecapCard({ message }: { message: Message }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const toast = useToast();
  const posted = callRecapOf(message.meta);
  const make = useMakeTasks(posted?.callId ?? "");
  // "Make tasks" answers with the card as it is now (its task numbers): shown at once, before the message's update.
  const card = (make.data ? callRecapOf({ callRecap: make.data }) : null) ?? posted;
  if (!card) return null;
  const items = card.actionItems.slice(0, ITEMS_ON_CARD);
  const rest = card.actionItems.length - items.length;
  const open = () => {
    opened.set(card.callId, card);
    router.push(`/call-recap/${card.callId}`);
  };
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      {/* The faces end the title's line while both fit (the web's card head), else go under it. */}
      <View style={[ACT_LINE.row, styles.headLine]}>
        <View style={[ACT_LINE.text, styles.head]}>
          <Text variant="cardTitle" numberOfLines={2}>
            {card.title || t("mobile.phoneCall.recap.title")}
          </Text>
          <Text variant="footnote" tone="muted">
            {t("mobile.phoneCall.recap.meta", {
              count: callMinutes(card.durationMs),
              people: card.participants.length,
            })}
          </Text>
        </View>
        <RecapFaces card={card} ground={colors.raised} />
      </View>
      {items.length > 0 ? (
        <View style={styles.items}>
          <Text variant="label" tone="muted">
            {t("mobile.phoneCall.recap.actionItems")}
          </Text>
          {items.map((item) => (
            <ActionItemRow key={item.id} card={card} item={item} />
          ))}
          {rest > 0 ? (
            <Text variant="footnote" tone="muted">
              {t("mobile.phoneCall.recap.more", { count: rest })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {mayMakeTasks(card) ? (
        <Button
          variant="primary"
          wide
          label={t("mobile.phoneCall.recap.makeTasks")}
          loading={make.isPending}
          onPress={() =>
            make.mutate(undefined, {
              onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
            })
          }
        />
      ) : null}
      <Button
        variant={mayMakeTasks(card) ? "text" : "secondary"}
        wide
        label={t("mobile.phoneCall.recap.open")}
        onPress={open}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: SPACE[2],
    marginRight: MESSAGE_CARD_X,
    borderRadius: SPACE[3],
    borderWidth: StyleSheet.hairlineWidth,
    padding: SPACE[4],
    gap: SPACE[3],
  },
  headLine: { alignItems: "center", gap: SPACE[2] },
  head: { gap: SPACE[1] },
  faces: { flexDirection: "row", alignItems: "center" },
  // Each face over the one before it, cut out of it by a ring of the card under them.
  over: { marginLeft: -4, borderWidth: 1.5 },
  items: { gap: SPACE[2] },
  item: { flexDirection: "row", gap: SPACE[3], alignItems: "flex-start" },
  itemText: { flex: 1, minWidth: 0, gap: SPACE[1] },
  by: { flexDirection: "row", alignItems: "center", gap: SPACE[1], maxWidth: "45%", minHeight: 20 },
  byName: { flexShrink: 1 },
});
