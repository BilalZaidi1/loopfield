import Svg, { Polygon } from 'react-native-svg';

/** A small hexagon in a territory colour: the key for yours, rivals' and unavailable cells. Dashed for unavailable. */
export function Swatch({ color, dashed, size = 26 }: { color: string; dashed?: boolean; size?: number }) {
  return (
    <Svg width={size} height={size * (28 / 26)} style={{ flexShrink: 0 }} viewBox="0 0 26 28" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Polygon points="13,2 24,8 24,20 13,26 2,20 2,8" fill={color} fillOpacity={dashed ? 0.2 : 0.55} stroke={color} strokeWidth={size < 20 ? 2.6 : 2} strokeDasharray={dashed ? '3,2' : undefined} />
    </Svg>
  );
}
