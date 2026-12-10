import { Pressable, StyleSheet, View } from 'react-native';
import { Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { fmtCount } from '@/lib/format';
import { Swatch } from '@/features/map/Swatch';
import { spacing, useTheme } from '@/theme/tokens';

/**
 * The Map tab's panel when it is docked: one line with what is in view, so the map has the screen. A tap opens
 * the panel again (so does a swipe up, handled by the panel around it).
 */
export function MapDock({ mine, rivals, unavailable, loading, available, zoomIn, onOpen }: {
  mine: number;
  rivals: number;
  unavailable: number;
  loading: boolean;
  /** False where the map cannot be drawn: the counts are then around your area, not in view. */
  available: boolean;
  /** The view is too large to load territory for. */
  zoomIn: boolean;
  onOpen: () => void;
}) {
  const t = useTheme();
  const p = t.palette;
  const tc = t.territory;
  const where = available ? 'In view' : 'Around you';
  const items = [
    { key: 'mine', label: 'yours', value: mine, color: tc.mineFill, dashed: false },
    { key: 'rivals', label: 'rivals', value: rivals, color: tc.rivalHues[0]!, dashed: false },
    { key: 'off', label: 'unavailable', value: unavailable, color: tc.unavailableFill, dashed: true }
  ];
  const said = zoomIn ? 'zoom in to load territory' : loading ? 'loading territory' : items.map((i) => `${i.value} ${i.label}`).join(', ');
  return (
    <Pressable
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${where}: ${said}. Show the panel`}
      hitSlop={{ top: 4, bottom: 8 }}
      style={({ pressed }) => [styles.dock, { opacity: pressed ? 0.7 : 1 }]}>
      <Txt variant="bodyStrong">{where}</Txt>
      {zoomIn || loading ? (
        <Txt variant="caption" color="textMuted" numberOfLines={1} style={{ flex: 1 }}>{zoomIn ? 'Zoom in to load territory' : 'Loading…'}</Txt>
      ) : (
        <View style={styles.counts}>
          {items.map((i) => (
            <View key={i.key} style={styles.count}>
              <Swatch color={i.color} dashed={i.dashed} size={14} />
              <Txt variant="bodyStrong" tabular numberOfLines={1} style={{ color: i.value ? p.text : p.textSubtle }}>{fmtCount(i.value)}</Txt>
            </View>
          ))}
        </View>
      )}
      <Icon name="chevron-up" color={p.textMuted} size={20} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  dock: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  counts: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.lg },
  count: { flexDirection: 'row', alignItems: 'center', gap: 6 }
});
