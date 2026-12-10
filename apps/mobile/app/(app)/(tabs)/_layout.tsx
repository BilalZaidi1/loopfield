import { Tabs } from 'expo-router';
import { AppTabBar } from '@/components/TabBar';
import { useFirstRunTour } from '@/features/onboarding/tour';
import { MAIN_TABS } from '@/navigation/tabs';
import { useSession } from '@/state/session';
import { useLayout } from '@/theme/layout';
import { useReducedMotion } from '@/theme/motion';
import { usePalette } from '@/theme/tokens';

/** Main navigation: Home · Progress · Go · Map · Messages (docs/DESIGN.md). Bottom bar on phones, sidebar on wide screens. */
export default function TabsLayout() {
  const p = usePalette();
  const { isWide } = useLayout();
  const reduce = useReducedMotion();
  const { userId } = useSession();
  useFirstRunTour(userId);
  return (
    <Tabs
      tabBar={(props) => <AppTabBar {...props} />}
      screenOptions={{ headerShown: false, tabBarPosition: isWide ? 'left' : 'bottom', sceneStyle: { backgroundColor: p.bg }, animation: reduce ? 'none' : 'fade' }}>
      {MAIN_TABS.map((t) => (
        <Tabs.Screen key={t.name} name={t.name} options={{ title: t.title }} />
      ))}
    </Tabs>
  );
}
