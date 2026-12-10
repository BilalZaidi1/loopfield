import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Dynamic Expo config. Only EXPO_PUBLIC_* values reach the JavaScript bundle; they are all
 * client-safe identifiers (publishable keys, project keys, public tokens). Secrets live on the server
 * and in EAS build environments, never here.
 *
 * Brand: "Loopfield" is a working codename pending naming/trademark clearance (PRD §22).
 */
const APP_ENV = (process.env.APP_ENV ?? 'development') as 'development' | 'preview' | 'production';
const NAME = process.env.APP_DISPLAY_NAME ?? (APP_ENV === 'production' ? 'Loopfield' : `Loopfield (${APP_ENV})`);
const BUNDLE_ID = process.env.APP_BUNDLE_ID ?? 'dev.loopfield.app';
const SCHEME = process.env.APP_SCHEME ?? 'loopfield';
const suffix = APP_ENV === 'production' ? '' : `.${APP_ENV}`;
// EXPO_GO_UPDATE=1 (only in .eas/workflows/publish-expo-go-update.yml) publishes JavaScript that the Expo Go app
// can open, for testing on a phone without a Loopfield build. Its runtime version is "exposdk:<SDK version>",
// which no Loopfield build has, so installed builds never download it. Every other build and update keeps the
// fingerprint policy, and this switch changes nothing else in the config.
const EXPO_GO_UPDATE = process.env.EXPO_GO_UPDATE === '1';

const HEALTH_CONNECT_READ = [
  'android.permission.health.READ_EXERCISE',
  'android.permission.health.READ_HEART_RATE',
  'android.permission.health.READ_RESTING_HEART_RATE',
  'android.permission.health.READ_HEART_RATE_VARIABILITY',
  'android.permission.health.READ_STEPS',
  'android.permission.health.READ_ACTIVE_CALORIES_BURNED',
  'android.permission.health.READ_SLEEP',
  'android.permission.health.READ_VO2_MAX',
  'android.permission.health.READ_ELEVATION_GAINED',
  'android.permission.health.READ_STEPS_CADENCE',
  // Maps of imported runs (R3): lets Health Connect's settings grant every route at once; otherwise Android asks per route.
  'android.permission.health.READ_EXERCISE_ROUTES'
];

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: NAME,
  slug: 'loopfield',
  owner: process.env.EXPO_OWNER ?? 'bilalzaidi95',
  scheme: SCHEME,
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  runtimeVersion: EXPO_GO_UPDATE ? { policy: 'sdkVersion' } : { policy: 'fingerprint' },
  // Over-the-air JavaScript updates (Expo Update). A build only takes updates published for its own channel and
  // native fingerprint; if none is available, or the download is slow, the bundled code runs.
  updates: { url: `https://u.expo.dev/${process.env.EAS_PROJECT_ID ?? '2734ce29-57cb-4a7e-b82a-58ecbe115a1e'}`, checkAutomatically: 'ON_LOAD', fallbackToCacheTimeout: 0 },
  icon: './assets/icon.png',
  ios: {
    bundleIdentifier: BUNDLE_ID + suffix,
    supportsTablet: false,
    usesAppleSignIn: false,
    infoPlist: {
      NSLocationWhenInUseUsageDescription:
        'Your location records runs you start. Territory and route results use only the competitive interval you explicitly start, and raw traces are never shown to other runners.',
      NSLocationAlwaysAndWhenInUseUsageDescription:
        'Background location keeps recording a run you started while your screen is locked. Recording stops when you finish the run.',
      NSHealthShareUsageDescription:
        'Optional: read workouts, heart rate, steps, calories, sleep, resting heart rate, HRV and VO2 max to show your private health dashboard on this phone. Health data is never uploaded or shared.',
      NSHealthUpdateUsageDescription: 'Optional: save runs you record in this app to Apple Health when you turn on workout export.',
      NSMotionUsageDescription: 'During a run you start, the step count is checked on this phone to tell running from cycling. Steps are never uploaded; only a yes/no flag is sent with the run.',
      NSPhotoLibraryUsageDescription: 'Choose photos and videos to add to a post, a story or a chat. Location metadata is removed before anyone else sees them.',
      NSCameraUsageDescription: 'Take a photo to add to a post, a story or a chat. Location metadata is removed before upload.',
      // bluetooth-central keeps a paired heart-rate strap connected during a run with the screen off (R3).
      UIBackgroundModes: ['location', 'remote-notification', 'bluetooth-central'],
      ITSAppUsesNonExemptEncryption: false,
      // Stops PostHog's native plugin catching notification taps at launch; its push features are off (src/lib/analytics.ts).
      'com.posthog.posthog.CAPTURE_PUSH_NOTIFICATION_OPENED': false
    },
    entitlements: { 'com.apple.developer.healthkit': true, 'com.apple.developer.healthkit.access': [] }
  },
  android: {
    package: (BUNDLE_ID + suffix).replace(/-/g, '_'),
    // The icon, splash and notification icon are drawn from the Loopfield mark by scripts/make-brand-assets.mjs.
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', monochromeImage: './assets/adaptive-icon-monochrome.png', backgroundColor: '#101114' },
    allowBackup: false,
    // Firebase config for push (FCM) arrives as an EAS file variable; without it the app runs with in-app notifications only.
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    permissions: [
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.ACTIVITY_RECOGNITION',
      ...HEALTH_CONNECT_READ,
      'android.permission.health.WRITE_EXERCISE'
    ],
    // Saving cards on Android goes through the share sheet, and photos and videos are chosen in the system picker,
    // so no broad media access is ever requested. The microphone (RECORD_AUDIO) is only for voice notes in chat.
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_MEDIA_AUDIO',
      'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
      'android.permission.ACCESS_MEDIA_LOCATION'
    ]
  },
  plugins: [
    'expo-router',
    // Same ground and mark size as BrandSplash, which takes over from it, so the start-up doesn't change colour.
    ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 200, resizeMode: 'contain', backgroundColor: '#101114' }],
    'expo-sqlite',
    'expo-secure-store',
    ['expo-location', { isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true, isIosBackgroundLocationEnabled: true }],
    ['expo-notifications', { icon: './assets/notification-icon.png', color: '#6762F0', defaultChannel: 'default' }],
    ['expo-image-picker', { photosPermission: 'Choose photos and videos to add to a post, a story or a chat. Location metadata is removed before anyone else sees them.', cameraPermission: 'Take a photo to add to a post, a story or a chat.', microphonePermission: false }],
    // Voice notes in chat: the microphone records only while a note is being recorded; no background audio of any kind.
    ['expo-audio', { microphonePermission: 'Record voice notes to send in chats. Recording only happens while you record a note.', recordAudioAndroid: true, enableBackgroundPlayback: false, enableBackgroundRecording: false }],
    // Chat videos play in the app only (no background playback or picture in picture).
    ['expo-video', { supportsBackgroundPlayback: false, supportsPictureInPicture: false }],
    ['@rnmapbox/maps', {}],
    ['@kingstinct/react-native-healthkit', { NSHealthShareUsageDescription: 'Optional: read health data for your private on-device dashboard. It is never uploaded or shared.', NSHealthUpdateUsageDescription: 'Optional: save runs you record to Apple Health.', background: false }],
    'react-native-health-connect',
    // Heart-rate straps (R3). Scanning is declared as never used for location (Android 12+); before Android 12 the
    // location access the app already asks for to record runs covers it.
    ['react-native-ble-manager', { neverForLocation: true, bluetoothAlwaysPermission: 'Connect to a heart-rate strap you pair, to show your heart rate during runs. Readings stay on this phone.' }],
    // compileSdk 37 is required by Expo SDK 58 modules (React Native 0.88 default); minSdk 28 for Health Connect.
    ['expo-build-properties', { android: { minSdkVersion: 28, compileSdkVersion: 37, targetSdkVersion: 36 }, ios: { deploymentTarget: '16.4' } }],
    'expo-web-browser',
    'expo-localization',
    ['expo-sensors', { motionPermission: 'During a run you start, the step count is checked on this phone to tell running from cycling. Steps are never uploaded; only a yes/no flag is sent with the run.' }],
    ['expo-media-library', { photosPermission: 'Choose photos to add to a post. Location metadata is removed before upload.', savePhotosPermission: 'Save activity cards you create to your photos.', isAccessMediaLocationEnabled: false, granularPermissions: ['photo'] }],
    // Release builds upload their Hermes source maps to PostHog error tracking (Gradle on Android, Xcode on iOS), so
    // JavaScript crash reports show our source files and lines. The upload reads POSTHOG_CLI_PROJECT_ID and
    // POSTHOG_CLI_HOST (eas.json) and POSTHOG_CLI_API_KEY (an Expo environment variable); a release build fails
    // without the key. Debug builds upload nothing. MainActivity is left alone: the onNewIntent patch only serves
    // PostHog's push-tap capture, which is off.
    ['posthog-react-native/expo', { patchMainActivityNewIntent: false }]
  ],
  experiments: { typedRoutes: false },
  extra: {
    appEnv: APP_ENV,
    // Expo project @bilalzaidi95/loopfield. The ID is not a secret; EAS_PROJECT_ID overrides it for other projects.
    eas: { projectId: process.env.EAS_PROJECT_ID ?? '2734ce29-57cb-4a7e-b82a-58ecbe115a1e' }
  }
});
