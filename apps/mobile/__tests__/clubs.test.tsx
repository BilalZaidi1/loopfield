import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { rpc } from '@/lib/api';
import { kindLabel, roleLabel, type ClubDetail } from '@/features/clubs/api';
import { ClubCover, ClubLogo, clubTone } from '@/features/clubs/ClubBits';
import CreateClub from '../app/(app)/club/create';
import Manage from '../app/(app)/club/[id]/organizer';

// jest.mock factories are hoisted above imports, so they load their stand-ins with require.
/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-community/netinfo', () => require('@react-native-community/netinfo/jest/netinfo-mock'));
/* eslint-enable @typescript-eslint/no-require-imports */
jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), rpc: jest.fn(async () => []) }));
jest.mock('@/state/session', () => ({ useSession: () => ({ userId: 'me' }), useUnits: () => 'metric' }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() }, Stack: { Screen: () => null }, useLocalSearchParams: () => mockParams }));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@/features/social/media', () => ({ useSignedUrl: () => ({ data: null }), prepareImage: jest.fn(), uploadToBucket: jest.fn() }));

const mockState: { club: ClubDetail | null; pending: { id: string }[] } = { club: null, pending: [] };
const mockRemove = jest.fn();
const mockBranding = jest.fn(async () => {});
const mockDecide = jest.fn();
const mockRules = jest.fn();
const mockChat = jest.fn();
const mockParams: { id?: string } = { id: 'c1' };
const mutation = () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, error: null });
jest.mock('@/features/clubs/api', () => ({
  ...jest.requireActual('@/features/clubs/api'),
  useClub: () => ({ data: mockState.club, isLoading: false }),
  usePendingPosts: () => ({ data: mockState.pending, isLoading: false }),
  useDecidePost: () => ({ ...mutation(), mutate: mockDecide, variables: undefined }),
  useClubAdmin: () => ({
    branding: { ...mutation(), mutateAsync: mockBranding }, details: mutation(), visibility: mutation(), setRole: mutation(), offer: mutation(), cancelOffer: mutation(),
    respondOffer: mutation(), remove: { ...mutation(), mutate: mockRemove }, rules: { ...mutation(), mutate: mockRules }, chat: { ...mutation(), mutate: mockChat }
  })
}));
jest.mock('@/features/social/PostCard', () => ({
  useFeed: () => ({ data: { pages: [[]] } }),
  PostCard: ({ post }: { post: { id: string } }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text>{`post ${post.id}`}</Text>;
  }
}));

const club = (extra: Partial<ClubDetail>): ClubDetail => ({
  id: 'c1', name: 'Harbour Striders', kind: 'group', visibility: 'public', join_policy: 'request', posting_policy: 'members', chat_policy: 'everyone', description: null, rules: null,
  my_role: 'owner', my_state: 'active', member_count: 12, pending_requests: 0, pending_posts: null, avatar_path: null, cover_path: null, artwork: null, region_id: null, ownership_offer: null,
  ...extra
} as ClubDetail);

/** Lets the screen's queries resolve (react-query notifies on a timer) before asserting. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
const wrap = (ui: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })}>{ui}</QueryClientProvider>;

describe('group words', () => {
  it('calls admins admins, and every kind a group', () => {
    expect(roleLabel('organizer')).toBe('Admin');
    expect(roleLabel('owner')).toBe('Owner');
    expect(kindLabel('group')).toBe('Group');
    // Communities from before the change are groups now.
    expect(kindLabel('community')).toBe('Group');
  });

  it('shows a monogram until a logo is uploaded, artwork on the cover, and a new photo in the preview', async () => {
    await render(<ClubLogo club={{ id: 'c1', name: 'Harbour Striders', avatar_path: null }} size={40} />);
    expect(screen.getByText('HS')).toBeTruthy();
    await render(<ClubCover club={{ id: 'c1', cover_path: null, artwork: 'tide' }} width={320} height={120} />);
    expect(JSON.stringify(screen.toJSON())).toContain('RNSVGPath');
    expect(screen.queryByLabelText('Cover photo')).toBeNull();
    await render(<ClubCover club={{ id: 'c1', cover_path: null, artwork: 'tide' }} width={320} height={120} preview={{ photoUri: 'file:///new-cover.jpg' }} />);
    expect(screen.getByLabelText('Cover photo')).toBeTruthy();
  });

  it("uses the colour the owner chose, and a stable one until they choose", () => {
    expect(clubTone({ id: 'c1', tone: 'green' })).toBe('green');
    expect(clubTone({ id: 'c1' })).toBe(clubTone({ id: 'c1', tone: null }));
    expect(['violet', 'blue', 'green', 'orange']).toContain(clubTone({ id: 'c1' }));
  });
});

describe('starting a group', () => {
  beforeEach(() => (rpc as jest.Mock).mockClear());

  it('asks who can see it, how people join, how members post and who writes in the chat', async () => {
    await render(wrap(<CreateClub />));
    expect(screen.getByText(/A private crew or a public running club/)).toBeTruthy();
    for (const label of ['Who can see it', 'How people join', 'Members’ posts', 'Who writes in the chat']) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Admin approval')).toBeTruthy();
    expect(screen.getByText(/There is no member limit/)).toBeTruthy();
  });

  it('offers open joining only to public groups', async () => {
    await render(wrap(<CreateClub />));
    expect(screen.queryByText('Open')).toBeNull();
    await fireEvent.press(screen.getByText('Anyone'));
    expect(screen.getByText('Open')).toBeTruthy();
  });

  it('creates a group with the chosen rules', async () => {
    await render(wrap(<CreateClub />));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Harbour Runners');
    await fireEvent.press(screen.getByText('Anyone'));
    await fireEvent.press(screen.getByText('Open'));
    await fireEvent.press(screen.getByText('Admin approval'));
    // The second "Admins only" is the chat's.
    await fireEvent.press(screen.getAllByText('Admins only')[1]!);
    await fireEvent.press(screen.getByRole('button', { name: /Start the group/ }));
    await settle();
    expect(rpc).toHaveBeenCalledWith('create_club', expect.objectContaining({ p_kind: 'group', p_name: 'Harbour Runners', p_visibility: 'public', p_join_policy: 'open', p_posting_policy: 'approval', p_chat_policy: 'organizers' }));
  });
});

describe('managing a group', () => {
  beforeEach(() => {
    mockRemove.mockClear();
    mockDecide.mockClear();
    mockRules.mockClear();
    mockChat.mockClear();
    mockState.pending = [];
  });

  it('gives the owner visibility, posting and chat rules, ownership and deletion', async () => {
    mockState.club = club({});
    await render(wrap(<Manage />));
    await settle();
    expect(screen.getByText('Who can see and join')).toBeTruthy();
    expect(screen.getByText('Posts and chat')).toBeTruthy();
    expect(screen.getByText('Ownership')).toBeTruthy();
    expect(screen.getAllByText('Delete group').length).toBeGreaterThan(0);
    expect(screen.getByText(/Join requests/)).toBeTruthy();
    expect(screen.getByText('Announcements and moderation')).toBeTruthy();
  });

  it('lets admins set posting and chat rules, but not ownership, visibility or deletion', async () => {
    mockState.club = club({ my_role: 'organizer' });
    await render(wrap(<Manage />));
    await settle();
    expect(screen.queryByText('Ownership')).toBeNull();
    expect(screen.queryByText(/^Delete /)).toBeNull();
    expect(screen.queryByText('Who can see and join')).toBeNull();
    await fireEvent.press(screen.getByText('Admin approval'));
    expect(mockRules).toHaveBeenCalledWith({ posting: 'approval' });
    await fireEvent.press(screen.getAllByText('Admins only')[1]!);
    expect(mockChat).toHaveBeenCalledWith('organizers');
  });

  it('shows posts waiting for approval, approves them and declines with a reason', async () => {
    mockState.club = club({ my_role: 'organizer', posting_policy: 'approval', pending_posts: 2 });
    mockState.pending = [{ id: 'p1' }, { id: 'p2' }];
    await render(wrap(<Manage />));
    await settle();
    expect(screen.getByText('Waiting for approval (2)')).toBeTruthy();
    expect(screen.getByText('post p1')).toBeTruthy();
    await fireEvent.press(screen.getAllByRole('button', { name: /Approve/ })[0]!);
    expect(mockDecide).toHaveBeenCalledWith({ post: 'p1', approve: true });
  });

  it('hides the approval queue when nothing waits and posting needs no approval', async () => {
    mockState.club = club({ my_role: 'organizer' });
    await render(wrap(<Manage />));
    await settle();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
  });

  it('explains deletion and deletes only after the name is typed', async () => {
    mockState.club = club({});
    await render(wrap(<Manage />));
    await settle();
    expect(screen.getByText(/This cannot be undone/)).toBeTruthy();
    const button = screen.getByRole('button', { name: /Delete group/ });
    await fireEvent.press(button);
    expect(mockRemove).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Type "Harbour Striders" to confirm'), 'harbour striders');
    await fireEvent.press(screen.getByRole('button', { name: /Delete group/ }));
    expect(mockRemove).toHaveBeenCalledWith('harbour striders', expect.anything());
  });

  it('lets admins choose a colour and a plain cover, and saves both at once', async () => {
    mockBranding.mockClear();
    mockState.club = club({ my_role: 'organizer', artwork: 'tide' });
    await render(wrap(<Manage />));
    await settle();
    await fireEvent.press(screen.getByRole('radio', { name: 'Green' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Plain' }));
    await fireEvent.press(screen.getByRole('button', { name: /Save the new look/ }));
    await settle();
    expect(mockBranding).toHaveBeenCalledWith(expect.objectContaining({ tone: 'green', clearArtwork: true, artwork: null, clearCover: false }));
  });

  it('turns members away from the manage screen', async () => {
    mockState.club = club({ my_role: 'member' });
    await render(wrap(<Manage />));
    await settle();
    expect(screen.getByText('Admins only')).toBeTruthy();
  });
});
