'use server';

import { revalidatePath } from 'next/cache';
import { rpc } from '@/lib/rpc';
import { runAction, type ActionResult } from '@/lib/errors';

export async function retryTile(tile: string): Promise<ActionResult> {
  return runAction(async () => {
    await rpc('ops_retry_tile', { p_tile: tile });
    revalidatePath('/board');
  }, 'Tile queued again');
}

export async function retryFailedTiles(): Promise<ActionResult> {
  try {
    const n = await rpc<number>('ops_retry_failed_tiles');
    revalidatePath('/board');
    return { ok: true, message: n ? `${n} tile${n === 1 ? '' : 's'} queued again` : 'No tile is failing' };
  } catch (e) {
    return runAction(() => Promise.reject(e));
  }
}

export async function prepareLandTiles(): Promise<ActionResult> {
  try {
    const n = await rpc<number>('ops_prepare_land_tiles');
    revalidatePath('/board');
    return { ok: true, message: n ? `${n} tile${n === 1 ? '' : 's'} under held land waiting for the worker` : 'Every tile under held land is ready' };
  } catch (e) {
    return runAction(() => Promise.reject(e));
  }
}
