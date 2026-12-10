/**
 * The Map tab's panel can be swiped down to a one-line dock so the map has the screen, and tapped or swiped
 * back up (owner's request, 10 Dec).
 */
import { fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import type { GestureResponderEvent } from 'react-native';
import { MapDock } from '@/features/map/MapDock';
import { panelAfterSwipe, panelLess, panelMore, SWIPE_DISTANCE, usePanelDrag } from '@/features/map/panel';

const plain = { detail: false, reclaiming: false };

describe('where a swipe leaves the panel', () => {
  it('folds down a size at a time to the dock, and opens up a size at a time to the full panel', () => {
    expect(panelAfterSwipe('full', 60, 0, plain).panel).toBe('summary');
    expect(panelAfterSwipe('summary', 60, 0, plain).panel).toBe('dock');
    expect(panelAfterSwipe('dock', 60, 0, plain).panel).toBe('dock');
    expect(panelAfterSwipe('dock', -60, 0, plain).panel).toBe('summary');
    expect(panelAfterSwipe('summary', -60, 0, plain).panel).toBe('full');
    expect(panelAfterSwipe('full', -60, 0, plain).panel).toBe('full');
  });

  it('counts a long drag or a quick flick, never a short slow one', () => {
    expect(panelAfterSwipe('summary', SWIPE_DISTANCE, 0, plain).panel).toBe('dock');
    expect(panelAfterSwipe('summary', 20, 0.8, plain).panel).toBe('dock');
    expect(panelAfterSwipe('dock', -15, -0.9, plain).panel).toBe('summary');
    expect(panelAfterSwipe('summary', 30, 0.1, plain).panel).toBe('summary');
    expect(panelAfterSwipe('summary', -30, -0.1, plain).panel).toBe('summary');
  });

  it('closes a cell or route on show before folding, and leaves the panel alone while reclaiming', () => {
    expect(panelAfterSwipe('dock', 60, 0, { detail: true, reclaiming: false })).toEqual({ panel: 'dock', closeDetail: true });
    expect(panelAfterSwipe('summary', -60, 0, { detail: true, reclaiming: false })).toEqual({ panel: 'summary', closeDetail: false });
    expect(panelAfterSwipe('summary', 80, 1, { detail: false, reclaiming: true })).toEqual({ panel: 'summary', closeDetail: false });
  });

  it('steps one size for the grabber and its screen-reader actions', () => {
    expect([panelMore('dock'), panelMore('summary'), panelMore('full')]).toEqual(['summary', 'full', 'full']);
    expect([panelLess('full'), panelLess('summary'), panelLess('dock')]).toEqual(['summary', 'dock', 'dock']);
  });
});

describe('dragging the panel', () => {
  const at = (x: number, y: number, t: number) => ({ nativeEvent: { pageX: x, pageY: y, timestamp: t } }) as unknown as GestureResponderEvent;

  it('leaves taps and sideways moves to the buttons under the finger', async () => {
    const { result } = await renderHook(() => usePanelDrag(jest.fn(), true));
    const h = result.current.handlers;
    expect(h.onStartShouldSetResponderCapture!(at(100, 500, 0))).toBe(false);
    expect(h.onMoveShouldSetResponderCapture!(at(102, 506, 16))).toBe(false);
    expect(h.onMoveShouldSetResponderCapture!(at(160, 520, 32))).toBe(false);
  });

  it('takes a clear vertical drag and reports how far and how fast it went', async () => {
    const onRelease = jest.fn();
    const { result } = await renderHook(() => usePanelDrag(onRelease, true));
    const h = result.current.handlers;
    h.onStartShouldSetResponderCapture!(at(100, 500, 0));
    expect(h.onMoveShouldSetResponderCapture!(at(102, 520, 16))).toBe(true);
    expect(h.onResponderTerminationRequest!(at(102, 520, 16))).toBe(false);
    h.onResponderMove!(at(102, 540, 32));
    h.onResponderMove!(at(102, 580, 48));
    h.onResponderRelease!(at(102, 580, 60));
    expect(onRelease).toHaveBeenCalledWith(80, 2.5);
  });

  it('gives no speed to a finger that rested before lifting, and nothing to a drag cut short', async () => {
    const onRelease = jest.fn();
    const { result } = await renderHook(() => usePanelDrag(onRelease, true));
    const h = result.current.handlers;
    h.onStartShouldSetResponderCapture!(at(100, 500, 0));
    h.onResponderMove!(at(100, 530, 16));
    h.onResponderRelease!(at(100, 530, 400));
    expect(onRelease).toHaveBeenLastCalledWith(30, 0);
    h.onStartShouldSetResponderCapture!(at(100, 500, 1000));
    h.onResponderMove!(at(100, 600, 1016));
    h.onResponderTerminate!(at(100, 600, 1020));
    expect(onRelease).toHaveBeenLastCalledWith(0, 0);
  });

  it('takes nothing while switched off (reclaiming)', async () => {
    const { result } = await renderHook(() => usePanelDrag(jest.fn(), false));
    const h = result.current.handlers;
    h.onStartShouldSetResponderCapture!(at(100, 500, 0));
    expect(h.onMoveShouldSetResponderCapture!(at(100, 600, 16))).toBe(false);
  });
});

describe('the dock', () => {
  it('shows what is in view on one line and opens the panel when tapped', async () => {
    const onOpen = jest.fn();
    await render(<MapDock mine={249} rivals={12} unavailable={0} loading={false} available zoomIn={false} onOpen={onOpen} />);
    const dock = screen.getByRole('button', { name: 'In view: 249 yours, 12 rivals, 0 unavailable. Show the panel' });
    expect(screen.getByText('249')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    fireEvent.press(dock);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('says when it is loading or the view is too large, instead of showing zeros', async () => {
    const { rerender } = await render(<MapDock mine={0} rivals={0} unavailable={0} loading available zoomIn={false} onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'In view: loading territory. Show the panel' })).toBeTruthy();
    await rerender(<MapDock mine={0} rivals={0} unavailable={0} loading={false} available zoomIn onOpen={() => {}} />);
    expect(screen.getByText('Zoom in to load territory')).toBeTruthy();
    expect(screen.queryByText('0')).toBeNull();
  });
});
