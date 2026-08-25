export const SEGMENT_COUNT = 10;
export const SEGMENT_ANGLE = 360 / SEGMENT_COUNT;

/** Angle (degrees, clockwise from the fixed top pointer) of a segment's center before any wheel rotation is applied. */
export function getSegmentMidAngle(segmentNumber: number): number {
  return segmentNumber * SEGMENT_ANGLE + SEGMENT_ANGLE / 2;
}

interface SpinTargetOptions {
  currentRotation: number;
  winningNumber: number;
  minFullTurns?: number;
  maxFullTurns?: number;
}

/**
 * Computes the absolute rotation (degrees) the wheel group must be set to so the
 * given winning segment's center ends up aligned under the fixed top pointer.
 * Always returns a value greater than currentRotation (spin continues forward,
 * never backward) while landing on the exact same angle modulo 360 every time.
 */
export function calculateSpinTargetRotation({
  currentRotation,
  winningNumber,
  minFullTurns = 6,
  maxFullTurns = 9,
}: SpinTargetOptions): number {
  // winningNumber is 1-indexed (1-10); segment geometry below is 0-indexed.
  const midAngle = getSegmentMidAngle(winningNumber - 1);
  const targetMod = (360 - midAngle) % 360;
  const currentMod = ((currentRotation % 360) + 360) % 360;
  const deltaToTarget = (targetMod - currentMod + 360) % 360;
  const fullTurns = Math.floor(Math.random() * (maxFullTurns - minFullTurns + 1)) + minFullTurns;

  return currentRotation + fullTurns * 360 + deltaToTarget;
}
