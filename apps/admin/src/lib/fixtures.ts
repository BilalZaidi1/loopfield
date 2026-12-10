import 'server-only';
import { extraFixture } from './fixtures-extra';

/**
 * Sample data for working on the console's UI without a database: `npm run dev:fixtures`.
 * Only active in `next dev` (never in a production build) and only with CONSOLE_FIXTURES=1.
 */
export const fixturesEnabled = process.env.CONSOLE_FIXTURES === '1' && process.env.NODE_ENV !== 'production';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const me = '0b8c6f1e-3d2a-4e5b-9c7d-1a2b3c4d5e6f';

const loop: [number, number][] = Array.from({ length: 41 }, (_, i) => {
  const t = (i / 40) * Math.PI * 2;
  return [67.0606 + 0.0062 * Math.cos(t) + 0.0015 * Math.cos(3 * t), 24.8138 + 0.0041 * Math.sin(t)];
});

// A start-to-finish stretch along the seafront, with gates across each end.
const stretch: [number, number][] = Array.from({ length: 21 }, (_, i) => [67.0472 + i * 0.0009, 24.8092 + 0.0011 * Math.sin(i / 3) + i * 0.0002]);
const gate = ([lng, lat]: [number, number]): { type: string; coordinates: [number, number][] } => ({ type: 'LineString', coordinates: [[lng, lat - 0.00018], [lng, lat + 0.00018]] });

const configRow = (key: string, value: unknown, label: string, category: string, value_type: string, extra: Record<string, unknown> = {}) => ({
  key, value, is_public: true, description: null, updated_at: ago(60 * 26), label, category, value_type,
  min_value: null, max_value: null, allowed: null, min_role: category === 'switch' ? 'territory_operator' : 'admin', sort: 0, help: null,
  can_edit: true, last_changed_by: null, last_reason: null, last_changed_at: null, ...extra
});

export function fixture(fn: string): unknown {
  switch (fn) {
    case 'ops_whoami':
      return { user_id: me, kind: 'console', name: 'Bilal Zaidi', display_name: 'Bilal Zaidi', handle: null, email: 'bilal@example.test', status: 'active', roles: ['admin'], role_labels: ['Admin'], require_mfa: false,
        permissions: ['moderation', 'integrity', 'routes', 'territory', 'rules.edit', 'rules.apply', 'users.view', 'users.manage', 'support', 'analytics', 'sql', 'config', 'monetization', 'jobs', 'audit', 'staff'] };
    case 'ops_overview':
      return {
        generated_at: new Date().toISOString(),
        settings: { territory_capture_enabled: true, speed_titles_enabled: true, public_publication_enabled: true, photo_uploads_enabled: true, messaging_enabled: true, reclaim_enabled: false, disabled_health_cards: [], paywall_enabled: false, maintenance_mode: { enabled: false, message: null, until: null }, ops_require_mfa: false, min_supported_app_version: '0.1.0',
          route_builder_enabled: true, route_snapping_enabled: true, live_links_enabled: true, running_now_enabled: true, friends_live_enabled: true, gear_enabled: true },
        running: { live_links_now: 7, friends_live_now: 12, route_snap_month: 41_870, route_snap_alert: 50_000, running_now: { enabled: true, min_count: 5, everywhere: 38, computed_at: ago(0.5) } },
        jobs: {
          territory: { queued: 2, running: 1, dead: 0, failed_24h: 0, oldest_ready_at: ago(1) },
          notifications: { queued: 14, running: 2, dead: 3, failed_24h: 5, oldest_ready_at: ago(12) },
          media: { queued: 0, running: 0, dead: 0, failed_24h: 0, oldest_ready_at: null },
          email: { queued: 1, running: 0, dead: 0, failed_24h: 0, oldest_ready_at: ago(0.5) }
        },
        queues: { moderation: { open: 4, urgent: 1, oldest: ago(95) }, integrity: { open: 2, held: 1, oldest: ago(60 * 7) }, appeals: { open: 2, oldest: ago(60 * 20) }, routes: { open: 2, oldest: ago(60 * 53), over_target: 1, target_hours: 48 }, reports_24h: 6, exports: 1, deletions: 0 },
        activity_24h: { runs: 312, claims: 87, sign_ups: 19, posts: 41 },
        totals: { runners: 1284, suspended: 3, clubs: 22, staff: 3 },
        billing: { failed_events_7d: 0 },
        email: { bounced_7d: 2, failed_7d: 0 },
        seasons: [{ competition: 'Karachi', number: 3, status: 'active', starts_at: ago(60 * 24 * 12), ends_at: ahead(60 * 24 * 16) }],
        cron: [
          { job: 'loopfield-jobs', schedule: '* * * * *', active: true, last_status: 'succeeded', last_start: ago(0.4), last_end: ago(0.4) },
          { job: 'loopfield-maintenance', schedule: '* * * * *', active: true, last_status: 'succeeded', last_start: ago(0.6), last_end: ago(0.6) },
          { job: 'loopfield-purge', schedule: '17 3 * * *', active: true, last_status: 'succeeded', last_start: ago(60 * 9), last_end: ago(60 * 9) }
        ]
      };
    case 'ops_config':
      return [
        configRow('territory_capture_enabled', true, 'Land capture', 'switch', 'boolean', { help: 'Off stops new land claims. Private recording keeps working.' }),
        configRow('speed_titles_enabled', true, 'Speed titles', 'switch', 'boolean', { help: 'Off stops new speed titles from being awarded.' }),
        configRow('reclaim_enabled', false, 'Reclaim', 'switch', 'boolean', { help: 'Off stops spending movement points to reclaim land.', last_changed_by: 'Bilal Zaidi', last_reason: 'Pausing reclaim while we fix cell refunds', last_changed_at: ago(42) }),
        configRow('disabled_health_cards', ['training'], 'Suspended health cards', 'switch', 'string_array', {
          allowed: ['heart_rate', 'steps', 'calories', 'sleep', 'resting_hr', 'hrv', 'vo2_max', 'training', 'imported_routes'],
          help: 'Health cards hidden in the app because of a known data-quality fault. Training and maps of imported runs can be hidden here too.' }),
        configRow('route_snapping_enabled', true, 'Path following in the route builder', 'switch', 'boolean', { help: 'Off draws straight lines between points instead of asking Mapbox. Stops path-following costs at once.' }),
        configRow('live_links_enabled', true, 'Live links', 'switch', 'boolean', { help: 'Off stops new live links; links already open end within a minute.' }),
        configRow('route_proposals_a_to_b', false, 'Start-to-finish speed routes', 'tunable', 'boolean', { min_role: 'rules.edit',
          help: 'On lets runners propose part of a run with a separate start and finish; reviewers see a start-to-finish badge. Off allows loops only.' }),
        configRow('route_snap_monthly_alert', 50000, 'Path-following alert (requests per month)', 'system', 'integer', { min_role: 'config', min_value: 0, max_value: 10000000, help: 'The Overview warns when the month’s path-following requests pass this. 0 means no alert.' }),
        configRow('route_review_target_hours', 48, 'Route review target (hours)', 'system', 'integer', { min_role: 'config', min_value: 1, max_value: 336, is_public: false, help: 'Proposals waiting longer than this are highlighted in the review queue and counted on the Overview.' }),
        configRow('movement_points_per_km', 10, 'Movement points per km', 'tunable', 'integer', { min_value: 0, max_value: 100, help: 'Points earned for each verified kilometre.' }),
        configRow('achievement_tier_points', { bronze: 10, silver: 25, gold: 60, platinum: 150 }, 'Achievement points per tier', 'tunable', 'object', { allowed: ['bronze', 'silver', 'gold', 'platinum'] }),
        configRow('min_supported_app_version', '0.1.0', 'Minimum supported version', 'release', 'version', { help: 'Older builds are told to update before uploading runs.' }),
        configRow('maintenance_mode', { enabled: false, message: null, until: null }, 'Maintenance mode', 'release', 'object', { allowed: ['enabled', 'message', 'until'], help: 'Blocks the app behind a maintenance screen with your message (needs app support).' }),
        configRow('paywall_enabled', false, 'Paywall', 'monetization', 'boolean', { help: 'On gates the features listed below behind the premium entitlement.' }),
        configRow('premium_features', [], 'Premium features', 'monetization', 'string_array'),
        configRow('rules_status', 'proposed', 'Rules status', 'system', 'string', { allowed: ['proposed', 'validated'] }),
        configRow('comments_enabled', true, 'Comments', 'switch', 'boolean', { help: 'Off stops new comments. Existing comments stay visible.' }),
        configRow('club_creation_enabled', true, 'Group creation', 'switch', 'boolean', { help: 'Off stops new groups from being created.' }),
        configRow('stories_enabled', true, 'Stories', 'switch', 'boolean', { help: 'Off stops new stories and story replies at once. Stories already up stay until they end; moderators can still remove any. Stories also stop while Photo uploads is off.' }),
        configRow('share_map_min_distance_m', 600, 'Shortest run with a map on share cards (m)', 'sharing', 'integer', { min_value: 300, max_value: 20000, help: 'Shorter runs get a share card without a map. Never below three times the hidden distance, so something is left to draw.' }),
        configRow('share_route_trim_m', 200, 'Hidden at the start and finish (m)', 'sharing', 'integer', { min_value: 100, max_value: 2000, help: 'Metres hidden at each end of a shared route. Lower values reveal more.' }),
        configRow('share_street_map_enabled', true, 'Street map under shared routes', 'sharing', 'boolean', { help: 'Off draws the route on its own. Also a way to cut Mapbox costs.' }),
        configRow('season_late_upload_hours', 24, 'Late uploads accepted for (hours)', 'season', 'integer', { min_value: 1, max_value: 168, help: 'Runs uploaded later than this after they end don’t count. Applies to seasons created after the change.' }),
        configRow('post_max_photos', 5, 'Photos per post', 'limits', 'integer', { min_value: 0, max_value: 10, help: 'Most photos on one post. 0 allows text-only posts.' }),
        configRow('story_hours', 24, 'Story lifetime (hours)', 'limits', 'integer', { min_value: 1, max_value: 48, help: 'How long a new story stays up. Stories already up keep their time.' }),
        configRow('stories_per_day', 20, 'Stories per runner per day', 'limits', 'integer', { min_value: 1, max_value: 100, help: 'Most stories one runner can post in 24 hours.' }),
        configRow('story_caption_max', 200, 'Story caption length (characters)', 'limits', 'integer', { min_value: 20, max_value: 500 }),
        configRow('rate_limits', { post: 8 }, 'Anti-spam limits', 'limits', 'object', { allowed: ['post', 'comment', 'follow', 'report', 'route_proposal', 'support_ticket', 'support_message', 'club_create', 'create_event', 'join_event', 'club_invite', 'club_email_invite', 'activity_link', 'reclaim', 'export', 'story_reply'], help: 'Most actions per runner in each window. Empty fields use the built-in limit.' }),
        configRow('integrity_overrides', { liveWarnSeconds: 45 }, 'Cheat-detection tuning', 'tunable', 'object', { allowed: ['version', 'envelopeMargin', 'isolatedSpikeMaxFixes', 'smoothingFixes', 'liveWarnSeconds', 'liveImpossiblePauseSeconds', 'liveVehiclePauseSeconds', 'liveWindowSeconds', 'stepsMinSpeedMetersPerSecond', 'stepsMinCadence', 'stepsFlagSeconds', 'stepsPauseSeconds'], help: 'Fine-tuning for the speed envelope, live warnings and the step-cadence check. Empty fields use the built-in value.' }),
        configRow('analytics_time_zone', 'Asia/Karachi', 'Reporting time zone', 'system', 'string', { help: 'Analytics days start at midnight in this time zone, for example Asia/Karachi or UTC.' })
      ];
    case 'ops_config_history':
      return [{ id: 3, key: 'reclaim_enabled', old_value: true, new_value: false, reason: 'Pausing reclaim while we fix cell refunds', actor_name: 'Bilal Zaidi', created_at: ago(42) }];
    case 'ops_moderation_queue':
      return [
        { id: '9f1c2d3e-0000-4000-8000-000000000001', object_type: 'post', object_id: '5a1b2c3d-0000-4000-8000-000000000001', priority: 'urgent', status: 'open', report_count: 3, created_at: ago(95), categories: ['harassment'] },
        { id: '9f1c2d3e-0000-4000-8000-000000000002', object_type: 'profile', object_id: '5a1b2c3d-0000-4000-8000-000000000002', priority: 'normal', status: 'open', report_count: 1, created_at: ago(40), categories: ['impersonation'] },
        { id: '9f1c2d3e-0000-4000-8000-000000000003', object_type: 'story', object_id: '5a1b2c3d-0000-4000-8000-000000000003', priority: 'normal', status: 'open', report_count: 2, created_at: ago(25), categories: ['privacy'] }
      ];
    case 'ops_moderation_case':
      return {
        case: { id: '9f1c2d3e-0000-4000-8000-000000000001', object_type: 'post', object_id: '5a1b2c3d-0000-4000-8000-000000000001', subject_user_id: '7c7c7c7c-0000-4000-8000-000000000001', priority: 'urgent', status: 'open', report_count: 3, outcome: null, outcome_reason: null, created_at: ago(95), resolved_at: null },
        object: { body: 'Whoever keeps taking Clifton loops at 5am, we know where you start. Watch out.', audience: 'public', status: 'published', author: '7c7c7c7c-0000-4000-8000-000000000001', media: [] },
        reports: [{ category: 'harassment', details: 'Threatening a runner by location', created_at: ago(95) }, { category: 'violence', details: null, created_at: ago(80) }],
        evidence: null,
        actions: null
      };
    case 'ops_integrity_queue':
      return [{ id: '1e1e1e1e-0000-4000-8000-000000000001', kind: 'loop_claim', object_id: '2f2f2f2f-0000-4000-8000-000000000001', opened_by: 'system', status: 'open', hold: true, created_at: ago(60 * 7), reasons: ['speed_implausible', 'gps_gap'], object_status: 'pending_review' }];
    case 'ops_integrity_detail':
      return {
        case: { id: '1e1e1e1e-0000-4000-8000-000000000001', kind: 'loop_claim', object_id: '2f2f2f2f-0000-4000-8000-000000000001', subject_user_id: '7c7c7c7c-0000-4000-8000-000000000002', opened_by: 'system', status: 'in_review', resolution: null, hold_from_competition: true, notes: null, created_at: ago(60 * 7), resolved_at: null },
        claim: { status: 'pending_review', reasons: ['speed_implausible', 'gps_gap'], rule_version: 'territory-0.3', user_id: '7c7c7c7c-0000-4000-8000-000000000002', area_m2: 182400 },
        attempt: null,
        activity: { sample_count: 1840, usable_sample_count: 1702, gaps: [{ from_s: 812, to_s: 871 }], device: { platform: 'ios', model: 'iPhone15,3' }, distance_m: 6420, elapsed_ms: 1_860_000 },
        appeal: { id: 'a', reason: 'I ran this loop with friends, the gap is a tunnel under the flyover.', status: 'submitted', created_at: ago(60 * 5), response: null }
      };
    case 'ops_appeals_queue':
      return [
        { id: 'ab000000-0000-4000-8000-000000000001', track: 'content', object_type: 'post', object_id: 'x', reason: 'My post was about a route closure, not about any person.', status: 'submitted', response: null, created_at: ago(60 * 20), decided_at: null, user_id: 'u', user_handle: 'saba_runs', integrity_case_id: null },
        { id: 'ab000000-0000-4000-8000-000000000002', track: 'competitive', object_type: 'loop_claim', object_id: 'y', reason: 'I ran this loop with friends, the gap is a tunnel under the flyover.', status: 'submitted', response: null, created_at: ago(60 * 5), decided_at: null, user_id: 'u2', user_handle: 'hamza.k', integrity_case_id: '1e1e1e1e-0000-4000-8000-000000000001' }
      ];
    case 'ops_route_queue':
      return [
        { id: 'cd000000-0000-4000-8000-000000000002', name: 'Seafront promenade', creator_handle: 'trailhawk', length_m: 1980, closed: false, created_at: ago(60 * 53),
          path_geojson: { type: 'LineString', coordinates: stretch }, course_geometry: { corridor_m: 20, start_gate: gate(stretch[0]!), finish_gate: gate(stretch[stretch.length - 1]!) },
          score_founding_run: false, from_m: 1200, to_m: 3180, shape: 'a_to_b', waited_hours: 53.2, over_target: true,
          checks: { length_min_m: 1000, length_max_m: 5000, region: 'Development region (Karachi test area)', protected_areas: 'passed',
            nearby: [{ id: 'k1', name: 'Clifton beach line', distance_m: 42 }], nearby_within_m: 100, target_hours: 48 } },
        { id: 'cd000000-0000-4000-8000-000000000001', name: 'Sea View sunrise loop', creator_handle: 'saba_runs', length_m: 4120, closed: true, created_at: ago(60 * 3),
          path_geojson: { type: 'LineString', coordinates: loop }, course_geometry: { corridor_m: 25 }, score_founding_run: true,
          from_m: null, to_m: null, shape: 'loop', waited_hours: 3, over_target: false,
          checks: { length_min_m: 1000, length_max_m: 5000, region: 'Development region (Karachi test area)', protected_areas: 'passed', nearby: [], nearby_within_m: 100, target_hours: 48 } }
      ];
    case 'ops_end_live_links':
      return { links_ended: 2, friend_sharing_off: true };
    case 'ops_console_users':
      return [
        { user_id: me, name: 'Bilal Zaidi', email: 'bilal@example.test', status: 'active', status_changed_at: null, created_at: ago(60 * 24 * 20), created_by: null,
          roles: ['admin'], mfa_enabled: true, last_sign_in_at: ago(5), password_email_at: null, is_self: true, can_manage: true },
        { user_id: '1b9c6f1e-3d2a-4e5b-9c7d-1a2b3c4d5e70', name: 'Ayesha Khan', email: 'ayesha@example.test', status: 'active', status_changed_at: null, created_at: ago(60 * 24 * 6),
          created_by: 'Bilal Zaidi', roles: ['moderator', 'support'], mfa_enabled: true, last_sign_in_at: ago(60 * 30), password_email_at: null, is_self: false, can_manage: true },
        { user_id: '2b9c6f1e-3d2a-4e5b-9c7d-1a2b3c4d5e71', name: 'Omar Siddiqui', email: 'omar@example.test', status: 'active', status_changed_at: null, created_at: ago(60 * 3),
          created_by: 'Bilal Zaidi', roles: ['analyst'], mfa_enabled: false, last_sign_in_at: null, password_email_at: ago(60 * 3), is_self: false, can_manage: true },
        { user_id: '3b9c6f1e-3d2a-4e5b-9c7d-1a2b3c4d5e72', name: 'Sana Malik', email: 'sana@example.test', status: 'disabled', status_changed_at: ago(60 * 24 * 2), created_at: ago(60 * 24 * 30),
          created_by: 'Bilal Zaidi', roles: ['support'], mfa_enabled: true, last_sign_in_at: ago(60 * 24 * 4), password_email_at: null, is_self: false, can_manage: true }
      ];
    case 'ops_users_search':
      return [{ user_id: 'c1', handle: 'saba_runs', display_name: 'Saba', status: 'active', city_label: 'Karachi', created_at: ago(60 * 24 * 40), matched_by: 'handle' }];
    case 'ops_audit_log':
      return [
        { id: 121, created_at: ago(12), actor_id: me, actor_name: 'Bilal Zaidi', actor_kind: 'staff', action: 'end_live_links', object_type: 'profile', object_id: 'c7', details: { reason: 'Runner reports a stranger has her standing link', links_ended: 1, friend_sharing_off: true } },
        { id: 120, created_at: ago(42), actor_id: me, actor_name: 'Bilal Zaidi', actor_kind: 'staff', action: 'config_changed', object_type: 'app_config', object_id: 'reclaim_enabled', details: { old: true, new: false, reason: 'Pausing reclaim while we fix cell refunds' } },
        { id: 119, created_at: ago(180), actor_id: me, actor_name: 'Bilal Zaidi', actor_kind: 'staff', action: 'role_granted', object_type: 'console_user', object_id: 'b1', details: { role: 'moderator' } },
        { id: 118, created_at: ago(300), actor_id: null, actor_name: null, actor_kind: 'system', action: 'season_started', object_type: 'season', object_id: 's3', details: {} }
      ];
    case 'ops_dead_jobs':
      return [{ id: 5531, queue: 'notifications', kind: 'push_pending', attempts: 8, last_error: 'expo push http 503', updated_at: ago(25) }];
    default:
      return extraFixture(fn);
  }
}
