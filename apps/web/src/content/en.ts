/**
 * Every word on the page. Copy reuses the app's own lines where they exist (welcome screen, tour, help) and every
 * claim matches the app's code; runners, groups, places and times are invented. Game numbers (loop sizes, costs)
 * stay out because the app still marks every threshold as proposed.
 */
export const copy = {
  meta: {
    title: 'Loopfield: Your ground. Your game.',
    description:
      'A social running game where GPS runs fuel territory battles, route titles, training insights and community. Your health data stays on your phone.'
  },
  nav: [
    { id: 'how', label: 'How it works' },
    { id: 'turn', label: 'Territory' },
    { id: 'titles', label: 'Route titles' },
    { id: 'run', label: 'Run smarter' },
    { id: 'clubs', label: 'Groups' },
    { id: 'progress', label: 'Progress' },
    { id: 'privacy', label: 'Privacy' },
    { id: 'faq', label: 'FAQ' }
  ],
  skip: 'Skip to content',
  getApp: 'Get the app',
  joinWaitlist: 'Join the waitlist',

  hero: {
    kicker: 'YOUR GROUND. YOUR GAME.',
    lines: ['Your streets', 'just became a game.'],
    body: 'What if your everyday running routes became a playing field? Loopfield turns your daily runs into a competition for virtual territory and fastest-time titles. Explore your city, challenge other runners and give every run a new purpose.',
    secondary: 'See how it works',
    chips: ['Claim virtual territory', 'Chase route titles', 'Run with friends', 'Health stays private'],
    note: 'Free pilot · iPhone and Android.',
    waitlistNote: 'Coming soon to iPhone and Android.',
    scan: 'Scan to get the app'
  },

  how: {
    kicker: 'How it works',
    lines: ['Every run can', 'change the map.'],
    steps: [
      { title: 'Start a territory run.', body: 'Tap Go, then Start, on your streets, in a park or round the block.' },
      { title: 'Close the loop.', body: 'Finish near where you started. The gap glows orange as you come back.' },
      {
        title: 'The ground turns violet.',
        body: 'When a loop meets the rules, eligible cells inside it can become yours on the shared map.'
      }
    ],
    counterLabel: 'cells'
  },

  turn: {
    kicker: 'PUT YOURSELF ON THE MAP',
    lines: ['What could you claim?'],
    body: 'Draw a loop on the practice board. Close it near your start to see which cells could be claimed.',
    start: 'Press on the board and draw a loop.',
    close: 'Come back to the start to close it.',
    small: 'Bigger. A loop needs ground inside.',
    yours: (n: number) => `${n} cells are yours.`,
    took: (n: number) => String(n) + ' taken from rivals. A later valid loop can take them.',
    grey: 'Grey cells are never awarded.',
    cells: 'cells',
    cta: 'Now try your actual streets.',
    auto: 'Draw one for me',
    again: 'Draw again',
    boardLabel: 'A practice board of hexagon cells. Draw a closed loop to claim the cells inside it.'
  },

  rivals: {
    kicker: 'Rivals',
    lines: ["The map doesn't", 'stay yours.'],
    body: 'Every claimed cell can change hands. A later verified loop can take it; movement points give you a way to reclaim cells you used to hold.',
    facts: [
      { icon: 'hexagon', text: 'Lost cells stay outlined so you can find them.' },
      { icon: 'bolt', text: 'Use movement points to reclaim ground you held before.' },
      { icon: 'compass', text: 'Your explored places stay private, even when territory changes hands.' },
      { icon: 'lock', text: 'Grey and protected zones are never awarded.' }
    ],
    toast: { who: 'Kai', text: (n: number) => `took ${n} of your cells near the canal.`, when: 'now' },
    reclaim: { who: 'You', text: (n: number) => `took ${n} back with movement points.`, when: 'now' }
  },

  titles: {
    kicker: 'Route titles',
    lines: ['Someone has the', 'fastest time. Take it.'],
    body: 'Run a published route in its set direction. The fastest valid time holds the title — a separate competition from territory, so you can chase both.',
    time: { minutes: 11, seconds: 42 },
    chip: 'Title · Riverside 3K',
    trust: 'Attempts are checked for GPS quality and suspicious movement.'
  },

  run: {
    kicker: 'Run smarter',
    lines: ['More to every', 'kilometre.'],
    body: 'Loopfield is built for the whole run, not just the territory it earns. Record your effort, understand your progress and revisit the routes that got you there.',
    features: [
      { icon: 'route', title: 'Track every detail', body: 'Record GPS runs, then review distance, pace, splits, activity history and personalised run highlights.' },
      { icon: 'map', title: 'Plan your next route', body: 'Save routes for your next run, keep route maps available offline and get alerts when you drift off route.' },
      { icon: 'heart', title: 'Understand your training', body: 'See heart-rate zones, effort, training load and estimated race times. Connect Apple Health or Health Connect for private health insights.' },
      { icon: 'compass', title: 'Replay the route', body: 'Relive your own run in 3D, with pace-shaded sections and kilometre markers.' },
      { icon: 'calendar', title: 'Look after your gear', body: 'Track mileage for each shoe pair and get reminders as your shoes approach their target distance.' },
      { icon: 'flag', title: 'Explore beyond territory', body: 'Keep a private record of places you have explored, even when another runner takes the territory.' }
    ],
    privacyNote: 'Health readings and training insights stay on your phone. Training information is not medical advice.'
  },

  clubs: {
    kicker: 'Groups and community',
    lines: ['Bring your crew.', 'Take on the city.'],
    body: 'Follow runners, post updates and 24-hour Stories, and message friends or groups. Start public or private groups, take on group races and events, and share live runs with friends you choose.',
    season: 'Build shared goals, climb group standings and give your crew more reasons to run together.',
    scopes: ['Following', 'Stories', 'Messages', 'Groups', 'Races', 'Live runs'],
    disclaimer: 'Illustrative group names and standings — not live member data.',
    card: {
      name: 'Night Owls RC',
      meta: 'Sample group · Season race',
      standing: '2nd',
      standingLabel: 'this season',
      cells: '1,240',
      cellsLabel: 'cells held',
      chat: [
        { who: 'Mara', text: 'Canal loop at 6? Bring the new folks.' },
        { who: 'Dev', text: 'In. Let’s take the bridge back.' }
      ]
    }
  },

  progress: {
    kicker: 'Progress',
    lines: ['Give every run', 'something to chase.'],
    body: 'Set weekly goals, complete challenges across six categories and earn Bronze-to-Platinum badges. Follow personal bests, training load and effort trends, then compare achievement rankings with friends, your city, country or group.',
    badges: [
      { metal: 'bronze', icon: 'route', label: 'Route' },
      { metal: 'silver', icon: 'calendar', label: 'Streak' },
      { metal: 'gold', icon: 'hexagon', label: 'Ground' },
      { metal: 'platinum', icon: 'trophy', label: 'Titles' }
    ],
    week: {
      label: 'This week',
      total: '23.4',
      unit: 'km',
      runs: (n: number) => `${n} runs`,
      days: [
        { d: 'Mon', v: 5.2 },
        { d: 'Tue', v: 0 },
        { d: 'Wed', v: 6.8 },
        { d: 'Thu', v: 3.1 },
        { d: 'Fri', v: 0 },
        { d: 'Sat', v: 8.3 },
        { d: 'Sun', v: 0 }
      ]
    }
  },

  privacy: {
    kicker: 'Privacy',
    lines: ['Compete openly.', 'Keep your route private.'],
    lead: 'Your running should be yours. Public competition shows results, not your raw GPS trace or private health readings.',
    cards: [
      {
        icon: 'heart',
        title: 'Health stays on your phone.',
        body: 'Apple Health and Health Connect data powers a private dashboard. It is never uploaded or shared, unless you add your average heart rate to a story.'
      },
      { icon: 'eye-off', title: 'No raw traces.', body: 'Other runners see your results, not your GPS trace.' },
      { icon: 'flag', title: 'Start and finish hidden.', body: 'Shared runs are trimmed, so your front door stays private.' },
      { icon: 'calendar', title: 'Public results are delayed.', body: 'Public competition results appear after a delay. Live sharing is separate and only starts when you choose friends to share with.' },
      { icon: 'camera', title: 'Clean photos.', body: 'Location data is removed before a photo uploads.' },
      {
        icon: 'lock',
        title: 'Your audience, your call.',
        body: 'Choose who sees your activities, stories and posts. Follow, mute or block people as needed.'
      }
    ]
  },

  app: {
    kicker: 'The app',
    lines: ['The whole game.', 'Right in your pocket.'],
    screens: [
      { id: 'home', title: 'Home', body: 'Stories, Following and Discover bring your running community together.' },
      { id: 'progress', title: 'Progress', body: 'Goals, challenges, achievements and training insights.' },
      { id: 'record', title: 'Go', body: 'Start a GPS run and follow distance, pace and your route.' },
      { id: 'map', title: 'Map', body: 'See territory, rivals, route titles and your explorations.' },
      { id: 'inbox', title: 'Messages', body: 'Keep up with friends and the groups you run with.' }
    ],
    disclaimer: 'Interface previews use illustrative runners, groups and activity data.'
  },

  final: {
    lines: ['Your city is waiting', 'for its first challengers.'],
    body: 'Make your next run count. Download Loopfield and take your place on the map.',
    waitlistBody: 'Make your next run count. Join the waitlist and be among the first to play.'
  },

  waitlist: {
    title: 'Get the first invite',
    email: 'Email',
    consent: 'Email me when Loopfield launches. Unsubscribe any time.',
    submit: 'Join the waitlist',
    sending: 'Sending…',
    sent: 'Check your inbox: one tap confirms your spot.',
    confirmed: 'You’re on the list. We’ll email you when Loopfield launches.',
    failed: 'That didn’t go through. Try again in a minute.',
    invalid: 'Check the email address.',
    consentNeeded: 'Tick the box so we can email you.',
    closed: 'Sign-ups open soon. Check back in a few days.'
  },

  faq: {
    kicker: 'FAQ',
    title: 'Questions',
    items: [
      {
        id: 'free',
        q: 'Is Loopfield free?',
        a: 'Loopfield is free to play during the pilot. Paid subscriptions are turned off for now.'
      },
      {
        id: 'where',
        q: 'Where can I play?',
        a: 'Loopfield is opening city by city. Join the waitlist and we will email you when it launches in your area.'
      },
      {
        id: 'loop',
        q: 'What counts as a territory loop?',
        a: 'Start a territory run and finish near where you started. Only eligible virtual cells inside a valid loop can be claimed; this is map territory, not ownership of real-world property. Protected areas are never awarded.'
      },
      {
        id: 'private-run',
        q: 'Can I record a run without competing?',
        a: 'Yes. Private runs add to your activity history and can earn movement points, but they do not capture territory or earn route titles.'
      },
      {
        id: 'see',
        q: 'What do other runners see?',
        a: 'They see the territory you claim and the activity details you choose to publish — never your raw GPS trace or private health readings.'
      },
      {
        id: 'live',
        q: 'Can I share a live run?',
        a: 'Live sharing is optional. You choose which friends can see your position, and protected areas stay hidden. Public competition results are delayed.'
      },
      {
        id: 'health',
        q: 'Do I need a watch or a health account?',
        a: 'No. Loopfield records GPS runs on your phone. Apple Health and Health Connect are optional ways to add private health insights; their readings stay on your phone.'
      },
      {
        id: 'training',
        q: 'Does Loopfield give training advice?',
        a: 'It shows effort, training load, heart-rate zones and estimated race times as informational tools, not medical advice.'
      },
      {
        id: 'replay',
        q: 'Can I replay a run?',
        a: 'Yes. Completed runs can be replayed in 3D on your phone, with pace-shaded sections and distance markers.'
      },
      {
        id: 'cheat',
        q: 'Can people cheat?',
        a: 'Runs are checked for GPS quality, suspicious movement and vehicle-speed patterns. Results that need another look can be reviewed.'
      },
      {
        id: 'delete',
        q: 'How do I delete my account?',
        a: 'In the app, go to Settings, then Account and data, then Delete account. You can also ask from our account deletion page.',
        link: { text: 'account deletion page', href: '/delete-account' }
      },
      { id: 'who', q: 'Who can join?', a: 'Loopfield is for adults (18+).' }
    ]
  },

  footer: {
    tagline: 'Run a loop. Claim the ground.',
    iphone: 'Get it for iPhone',
    android: 'Get it for Android',
    links: [
      { href: '/privacy', label: 'Privacy' },
      { href: '/terms', label: 'Terms' },
      { href: '/support', label: 'Support' },
      { href: '/delete-account', label: 'Delete account' },
      { href: '/press', label: 'Press kit' }
    ],
    apple: 'Apple and the Apple logo are trademarks of Apple Inc., registered in the U.S. and other countries.',
    google: 'Google Play and the Google Play logo are trademarks of Google LLC.',
    motionOn: 'Pause motion',
    motionOff: 'Play motion'
  }
} as const;

export type IconName =
  | 'hexagon'
  | 'bolt'
  | 'lock'
  | 'route'
  | 'calendar'
  | 'trophy'
  | 'heart'
  | 'eye-off'
  | 'flag'
  | 'camera'
  | 'arrow-right'
  | 'map'
  | 'record'
  | 'progress'
  | 'clubs'
  | 'chat'
  | 'compass'
  | 'share'
  | 'plus'
  | 'check'
  | 'close'
  | 'home';
