import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { Avatar, Card, ListGroup, Medal, Row, RowFrame, TextField, Txt } from '@/components/ui';
import { enabledProviders } from '@/features/auth/oauth';
import { fmtDay, splitValue } from '@/lib/format';
import { thisWeekByDay, weekKey, type ActivityRow } from '@/features/results/useActivities';
import { ThemeProvider, THEME_STORAGE_KEY } from '@/theme/ThemeProvider';
import { familyForWeight, fonts, radius, spacing, themes, usePalette, useThemeMode } from '@/theme/tokens';

// jest.mock factories are hoisted above imports, so they load their stand-ins with require.
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/state/session', () => ({ useSession: () => ({ userId: null }), useUnits: () => 'metric' }));

function Probe() {
  const p = usePalette();
  const { mode, setMode, scheme } = useThemeMode();
  return (
    <>
      <Text testID="bg">{p.bg}</Text>
      <Text testID="mode">{`${mode}:${scheme}`}</Text>
      <Text testID="to-light" onPress={() => setMode('light')}>light</Text>
    </>
  );
}

describe('theme', () => {
  beforeEach(() => AsyncStorage.clear());

  it('restores the saved choice before rendering and persists a new one', async () => {
    await AsyncStorage.setItem(THEME_STORAGE_KEY, 'dark');
    await render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(await screen.findByTestId('bg')).toHaveTextContent(themes.dark.palette.bg);
    expect(screen.getByTestId('mode')).toHaveTextContent('dark:dark');
    await fireEvent.press(screen.getByTestId('to-light'));
    expect(screen.getByTestId('bg')).toHaveTextContent(themes.light.palette.bg);
    expect(await AsyncStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('ignores unknown saved values and follows the system', async () => {
    await AsyncStorage.setItem(THEME_STORAGE_KEY, 'neon');
    await render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(await screen.findByTestId('mode')).toHaveTextContent(/^system:/);
  });

  it('keeps light and dark designed separately, with readable text on every colour block', () => {
    expect(themes.light.palette.bg).not.toBe(themes.dark.palette.bg);
    expect(themes.light.territory.mineFill).not.toBe(themes.dark.territory.mineFill);
    // Cool blocks carry white text, bright blocks carry ink text.
    expect(themes.light.blocks.violet.fg).toBe('#FFFFFF');
    expect(themes.light.blocks.orange.fg).toBe('#121318');
    expect(themes.dark.blocks.green.fg).toBe('#121318');
  });

  it('maps style weights to real font files so Android never fakes bold', () => {
    expect(familyForWeight('700', false)).toBe(fonts.bold);
    expect(familyForWeight(600, false)).toBe(fonts.semibold);
    expect(familyForWeight('900', true)).toBe(fonts.blackItalic);
    expect(familyForWeight(undefined, false)).toBe(fonts.medium);
  });
});

describe('components', () => {
  it('lets people reveal and hide a password', async () => {
    await render(<TextField label="Password" value="secret-pass" onChangeText={() => {}} secure />);
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeTruthy();
  });

  it('recolours text placed on a colour block', async () => {
    await render(
      <Card tone="violet">
        <Txt>On violet</Txt>
      </Card>
    );
    const style = [screen.getByText('On violet').props.style].flat(5).reduce((a: Record<string, unknown>, s: unknown) => ({ ...a, ...(s as object) }), {});
    expect(style.color).toBe(themes.light.blocks.violet.fg);
  });

  it('shows the real achievement on a medal', async () => {
    await render(<Medal label="5K" />);
    expect(screen.getByText('5K')).toBeTruthy();
  });
});

describe('highlighted rows', () => {
  const light = themes.light.palette;
  const style = (el: { props: { style?: unknown } }) => StyleSheet.flatten(el.props.style as never) ?? {};
  // The band is the row's outer element; the row's content sits in its last child.
  const content = (el: { children: unknown[] }) => el.children[el.children.length - 1] as { props: { style?: unknown } };

  it('runs the band edge to edge across a list group, with the content in line with the other rows', async () => {
    await render(
      <ListGroup>
        <Row rank={1} title="Sara" />
        <Row rank={2} title="You" highlight />
      </ListGroup>
    );
    const plain = screen.getByLabelText('1., Sara');
    const band = screen.getByLabelText('2., You');
    expect(style(plain).backgroundColor).toBeUndefined();
    expect(style(band)).toMatchObject({ backgroundColor: light.primarySoft, marginHorizontal: -spacing.lg, marginTop: -StyleSheet.hairlineWidth });
    expect(style(band).borderRadius).toBeUndefined();
    expect(style(content(band)).marginHorizontal).toBe(spacing.lg);
  });

  it('takes the padding of whatever holds it: a card, a card with its own padding, a panel', async () => {
    await render(
      <>
        <Card><Row title="In a card" highlight /></Card>
        <Card style={{ paddingHorizontal: spacing.md }}><Row title="In a tighter card" highlight /></Card>
        <RowFrame inset={spacing.xxl} fill={light.surface}><Row title="In a panel" highlight /></RowFrame>
      </>
    );
    expect(style(screen.getByLabelText('In a card')).marginHorizontal).toBe(-spacing.xl);
    expect(style(screen.getByLabelText('In a tighter card')).marginHorizontal).toBe(-spacing.md);
    expect(style(screen.getByLabelText('In a panel')).marginHorizontal).toBe(-spacing.xxl);
  });

  it('separates back-to-back highlighted rows with a divider in the card colour', async () => {
    await render(
      <ListGroup>
        <Row title="First unread" highlight onPress={() => {}} />
        <Row title="Second unread" highlight onPress={() => {}} />
      </ListGroup>
    );
    const second = screen.getByRole('button', { name: 'Second unread' });
    expect(style(second.children[0] as never)).toMatchObject({ height: StyleSheet.hairlineWidth, marginHorizontal: spacing.lg, backgroundColor: light.surface });
  });

  it('keeps icon tiles and avatars visible on the band', async () => {
    await render(
      <ListGroup>
        <Row icon="bell" title="Unread" highlight />
        <Row icon="bell" title="Read" />
        <Row title="You" highlight leading={<Avatar name="Alex Demo" size={36} />} />
      </ListGroup>
    );
    type Node = { props: { style?: unknown }; children: (Node | string)[] };
    const all = (n: Node): Node[] => [n, ...n.children.filter((c): c is Node => typeof c !== 'string').flatMap(all)];
    const tile = (label: string) => all(screen.getByLabelText(label) as never).find((n) => style(n).width === 40 && style(n).height === 40)!;
    expect(style(tile('Unread')).backgroundColor).toBe(light.surface);
    expect(style(tile('Read')).backgroundColor).toBe(light.primarySoft);
    // The avatar gets a ring in the card colour outside its own size, so the row does not move.
    const ring = screen.getByText('AD').parent!.parent!;
    expect(style(ring as never)).toMatchObject({ margin: -2, padding: 2, backgroundColor: light.surface });
  });

  it('falls back to a rounded pill where it cannot tell its container', async () => {
    await render(<Row title="Loose" highlight />);
    expect(style(screen.getByLabelText('Loose'))).toMatchObject({ backgroundColor: light.primarySoft, marginHorizontal: -spacing.md, borderRadius: radius.md });
  });
});

describe('formatting and weekly totals', () => {
  it('formats calendar days without shifting them across time zones', () => {
    expect(fmtDay('2026-11-02', { day: 'numeric' })).toBe('2');
    expect(splitValue('12.40 km')).toEqual({ value: '12.40', unit: 'km' });
    expect(splitValue('—')).toEqual({ value: '—', unit: '' });
  });

  it('keys weeks by the local Monday', () => {
    const wed = new Date(2026, 10, 4, 12).getTime(); // Wednesday 4 Nov 2026, local time
    expect(weekKey(wed)).toBe('2026-11-02');
  });

  it('splits this week by day next to the same weekday last week', () => {
    const now = new Date(2026, 10, 4, 18).getTime();
    const run = (d: Date, km: number) => ({ id: String(d.getTime()), started_at: d.toISOString(), distance_m: km * 1000 }) as unknown as ActivityRow;
    const days = thisWeekByDay([run(new Date(2026, 10, 3, 7), 5), run(new Date(2026, 9, 27, 7), 8), run(new Date(2026, 10, 4, 6), 3)], now);
    expect(days).toHaveLength(7);
    expect(days[1]!.distanceM).toBe(5000); // Tuesday this week
    expect(days[1]!.lastWeekM).toBe(8000); // Tuesday last week
    expect(days[2]!.distanceM).toBe(3000);
    expect(days[0]!.distanceM).toBe(0);
  });
});

describe('social sign-in', () => {
  it('offers only providers that are switched on, Apple first on iPhone', () => {
    expect(enabledProviders({ google: true, apple: true, email: true }, 'ios')).toEqual(['apple', 'google']);
    expect(enabledProviders({ google: true, apple: false }, 'android')).toEqual(['google']);
    expect(enabledProviders(undefined, 'web')).toEqual([]);
  });
});
