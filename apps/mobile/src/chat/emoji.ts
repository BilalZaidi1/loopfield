/** Reactions: a quick row and a fuller set. Any single emoji is accepted by the server; text is not. */
/** One row in the message sheet (six fit a small phone with "more" beside them). */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '🏃', '👏'] as const;

export const EMOJI_GROUPS: { title: string; emoji: string[] }[] = [
  { title: 'Running', emoji: ['🏃', '🏃‍♀️', '🏃‍♂️', '👟', '🏅', '🥇', '🥈', '🥉', '🏆', '⏱️', '🗺️', '📍', '⛰️', '🌅', '🌄', '🌧️', '☀️', '💧', '💪', '🦵'] },
  { title: 'Smileys', emoji: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😋', '😜', '🤪', '🤗', '🤔', '🤨', '😐', '😏', '😮', '😯', '😲', '😴', '🥵', '🥶', '😵', '🤯', '😎', '🥳', '😢', '😭', '😤', '😡', '🙄', '😬'] },
  { title: 'Hands', emoji: ['👍', '👎', '👏', '🙌', '🙏', '🤝', '✌️', '🤞', '🤟', '👌', '👊', '✊', '👋', '🫶', '💯'] },
  { title: 'Hearts', emoji: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💖', '💔'] },
  { title: 'Things', emoji: ['🔥', '⚡', '✨', '🎉', '🎊', '🍕', '☕', '🍌', '🥤', '🍺', '🎯', '🚀', '⏰', '📸', '🎵', '👀', '✅', '❌', '❓', '‼️'] }
];

/** True for a short run of non-ASCII characters (what the server accepts as a reaction). */
export function isReaction(s: string): boolean {
  const t = s.trim();
  return t.length > 0 && t.length <= 16 && !/[\u0001-\u007f]/.test(t);
}
