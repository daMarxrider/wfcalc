/**
 * Marrow (wiki: Damage/Marrow_Damage): the first proc redirects 15% of the damage the player takes
 * to the afflicted enemy, each further proc 5% more, up to 50% at 8 stacks on one enemy. Nothing in
 * the kill changes, so the hit only gets a line saying what the slot buys: the stacks one enemy
 * collects before it dies, from its Marrow procs per second and the time to kill.
 * shortcut: neither the wiki nor the patch notes give a stack duration, so every proc in the kill
 * counts (a never-ending fight counts 8); add a life like Tau's once one is published. The rate is
 * the build's own status chance (no Tau vulnerability boost), and the line shows even when Overguard
 * takes no Marrow procs.
 */
export function marrowNote(procsPerSecond: number, timeToKill: number | null): string {
  const stacks = Math.min(8, Math.floor(procsPerSecond > 0 ? procsPerSecond * (timeToKill ?? Infinity) : 0));
  if (stacks <= 0) return 'Marrow: no proc expected before the kill (15% damage redirection from the first)';
  const cap = stacks < 8 ? ' (50% at 8)' : '';
  return `Marrow: ${String(15 + 5 * (stacks - 1))}% damage redirection at ${String(stacks)} stack${stacks > 1 ? 's' : ''} before the kill${cap}`;
}
