/** Evenly distributes `pulses` over `steps`, starting on a pulse, rotated right by `rotation`. */
export function euclid(pulses: number, steps: number, rotation = 0): boolean[] {
  const k = Math.max(0, Math.min(pulses, steps));
  return Array.from({ length: steps }, (_, i) => {
    const j = (((i - rotation) % steps) + steps) % steps;
    return (j * k) % steps < k;
  });
}
