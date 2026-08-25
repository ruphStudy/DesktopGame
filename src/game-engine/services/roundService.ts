import type { RoundStatus, GameEntry, GameWinner } from "../types/gameTypes";
import { generateEntryId, calculateTotalPoints } from "../utils/gameUtils";

// Re-exported (not duplicated) so callers can get the round/entry API surface
// from one module.
export { calculateTotalPoints };

export interface GameRoundState {
  status: RoundStatus;
  entries: GameEntry[];
  winningSelection: number | null;
  winners: GameWinner[];
}

export function createNewRoundState(): GameRoundState {
  return { status: "OPEN", entries: [], winningSelection: null, winners: [] };
}

export function lockRound(state: GameRoundState): GameRoundState {
  return { ...state, status: "LOCKED" };
}

/** Folds an already-computed result into round state (does not itself compute
 * winners — reuse `calculateWinners` from gameUtils for that). */
export function completeRound(
  state: GameRoundState,
  winningSelection: number,
  winners: GameWinner[],
): GameRoundState {
  return { ...state, status: "COMPLETED", winningSelection, winners };
}

export function canMutateEntries(status: RoundStatus): boolean {
  return status === "OPEN";
}

export function getEntryCount<T>(entries: T[]): number {
  return entries.length;
}

export interface CreateEntryInput {
  playerName: string;
  selection: number | null;
  points: number;
  existingEntryCount: number;
}

export type CreateEntryResult =
  | { ok: true; entry: GameEntry }
  | { ok: false; error: "SELECTION_REQUIRED" | "INVALID_POINTS" };

/**
 * Builds a validated GameEntry. Mirrors Spinner's original entry-creation
 * rules exactly: a selection must be chosen, points must be a finite number
 * >= 1 (matches the existing UI's "Enter valid points." rule), a blank name
 * auto-generates "Player N", and each entry gets a fresh id + timestamp.
 */
export function createEntry(input: CreateEntryInput): CreateEntryResult {
  if (input.selection === null) {
    return { ok: false, error: "SELECTION_REQUIRED" };
  }

  if (!Number.isFinite(input.points) || input.points < 1) {
    return { ok: false, error: "INVALID_POINTS" };
  }

  const trimmedName = input.playerName.trim();

  return {
    ok: true,
    entry: {
      id: generateEntryId(),
      playerName: trimmedName || `Player ${input.existingEntryCount + 1}`,
      selection: input.selection,
      points: Math.floor(input.points),
      createdAt: Date.now(),
    },
  };
}

export function removeEntry<T extends { id: string }>(
  entries: T[],
  entryId: string,
  status: RoundStatus,
): T[] {
  if (!canMutateEntries(status)) return entries;
  return entries.filter((entry) => entry.id !== entryId);
}

export function clearEntries<T>(entries: T[], status: RoundStatus): T[] {
  if (!canMutateEntries(status)) return entries;
  return [];
}
