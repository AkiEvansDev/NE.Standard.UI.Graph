// The arithmetic of a splitter, apart from the DOM: what a container's track list says, and what it says after a drag.

import { resolveTier } from "../rendering/responsive-tier.ts";
import type { ResponsiveTier } from "../rendering/responsive-tier.ts";

/** One track of a container's template, as the renderer or a previous drag wrote it. */
export type GridTrack = {
    readonly kind: "star" | "px" | "auto";
    /** The star weight, the pixel size, or 0 for a content track. */
    readonly value: number;
    /** The floor the stylesheet holds for a star or content track; a fixed track's is the splitter's alone. */
    readonly min?: number;
    readonly max?: number;
};

/** A track's bounds for the splitter's clamp, from the container's `data-ui-*-limits`. */
export type GridTrackLimit = {
    readonly index: number;
    readonly min?: number;
    readonly max?: number;
};

/** Which tracks a splitter moves: the run before it and the run after it, both as 0-based track indices. */
export type GridSplitRuns = {
    readonly before: readonly number[];
    readonly after: readonly number[];
};

/** A big step, PageUp's or PageDown's: a tenth of the room the bar moves in, never less than an arrow's step. */
export function bigStep(step: number, room: number): number {
    return Math.max(step, Math.round(room / 10));
}

/** Reads a template the renderer (`repeat()`, `minmax()`, `fit-content()`, `auto`, `px`) or a drag wrote; null when unreadable. */
export function parseGridTracks(template: string): GridTrack[] | null {
    const tracks: GridTrack[] = [];

    for (const token of splitTopLevel(template.trim())) {
        const repeat = /^repeat\(\s*(\d+)\s*,(.+)\)$/s.exec(token);

        if (repeat !== null) {
            const inner = parseGridTracks(repeat[2]);

            if (inner === null)
                return null;

            for (let count = Number(repeat[1]); count > 0; count--)
                tracks.push(...inner);

            continue;
        }

        const track = parseGridTrack(token);

        if (track === null)
            return null;

        tracks.push(track);
    }

    return tracks.length === 0 ? null : tracks;
}

function parseGridTrack(token: string): GridTrack | null {
    if (token === "auto" || token === "max-content" || /^minmax\(\s*max-content\s*,\s*auto\s*\)$/.test(token))
        return { kind: "auto", value: 0 };

    const fit = /^fit-content\(\s*([\d.]+)px\s*\)$/.exec(token);

    if (fit !== null)
        return { kind: "auto", value: 0, max: Number(fit[1]) };

    const minmaxAuto = /^minmax\(\s*([\d.]+)px\s*,\s*auto\s*\)$/.exec(token);

    if (minmaxAuto !== null)
        return withMin({ kind: "auto", value: 0 }, Number(minmaxAuto[1]));

    const minmax = /^minmax\(\s*([\d.]+)(?:px)?\s*,\s*([\d.]+)(fr|px)\s*\)$/.exec(token);

    if (minmax !== null)
        return withMin(minmax[3] === "fr" ? { kind: "star", value: Number(minmax[2]) } : { kind: "px", value: Number(minmax[2]) }, Number(minmax[1]));

    const pixels = /^([\d.]+)px$/.exec(token);

    if (pixels !== null)
        return { kind: "px", value: Number(pixels[1]) };

    const stars = /^([\d.]+)fr$/.exec(token);

    if (stars !== null)
        return { kind: "star", value: Number(stars[1]) };

    return null;
}

function withMin(track: GridTrack, min: number): GridTrack {
    return min > 0 ? { ...track, min } : track;
}

/** Tokens at the top level of a template: a space inside `minmax(…)` or `repeat(…)` does not split. */
function splitTopLevel(template: string): string[] {
    const tokens: string[] = [];
    let depth = 0;
    let start = 0;

    for (let index = 0; index < template.length; index++) {
        const character = template[index];

        if (character === "(")
            depth++;
        else if (character === ")")
            depth--;
        else if (character === " " && depth === 0) {
            if (index > start)
                tokens.push(template.slice(start, index));

            start = index + 1;
        }
    }

    if (start < template.length)
        tokens.push(template.slice(start));

    return tokens;
}

/** The template the renderer would write for these tracks; `content` is a bare content track's, `minmax(max-content, auto)` where a sideways table hugs content and stretches into spare room. */
export function formatGridTracks(tracks: readonly GridTrack[], content: "auto" | "max-content" | "minmax(max-content, auto)" = "auto"): string {
    return tracks.map(track => formatGridTrack(track, content)).join(" ");
}

function formatGridTrack(track: GridTrack, content: "auto" | "max-content" | "minmax(max-content, auto)"): string {
    switch (track.kind) {
        case "px":
            return `${formatNumber(track.value)}px`;
        case "star":
            return `minmax(${track.min === undefined ? "0" : `${formatNumber(track.min)}px`}, ${formatNumber(track.value)}fr)`;
        case "auto":
            if (track.min !== undefined)
                return `minmax(${formatNumber(track.min)}px, auto)`;

            return track.max === undefined ? content : `fit-content(${formatNumber(track.max)}px)`;
    }
}

function formatNumber(value: number): string {
    return String(Math.round(value * 1000) / 1000);
}

/** Reads `index:min:max` entries at `tier`, 1-based as the container writes them (`base|tier=limits` when bounds differ by width). */
export function parseGridTrackLimits(text: string | null, tier: ResponsiveTier = "base"): GridTrackLimit[] {
    if (text === null || text.length === 0)
        return [];

    const active = resolveTierTrackLimits(text, tier);

    if (active.length === 0)
        return [];

    const limits: GridTrackLimit[] = [];

    for (const entry of active.split(" ")) {
        const [index, min, max] = entry.split(":");
        const parsedIndex = Number(index);

        if (!Number.isInteger(parsedIndex) || parsedIndex < 1)
            continue;

        limits.push({
            index: parsedIndex - 1,
            ...(min !== undefined && min.length > 0 ? { min: Number(min) } : {}),
            ...(max !== undefined && max.length > 0 ? { max: Number(max) } : {})
        });
    }

    return limits;
}

function resolveTierTrackLimits(text: string, tier: ResponsiveTier): string {
    if (!text.includes("|"))
        return text;

    const segments = text.split("|");
    const byTier = new Map<string, string>([["base", segments[0]]]);

    for (let index = 1; index < segments.length; index++) {
        const segment = segments[index];
        const separator = segment.indexOf("=");

        if (separator > 0)
            byTier.set(segment.slice(0, separator), segment.slice(separator + 1));
    }

    return resolveTier(tier, candidate => byTier.get(candidate)) ?? "";
}

/** Applies the container's limits to the tracks: the attribute is the whole truth, the template only what CSS held. */
export function applyGridTrackLimits(tracks: readonly GridTrack[], limits: readonly GridTrackLimit[]): GridTrack[] {
    const bounded = [...tracks];

    for (const limit of limits) {
        const track = bounded[limit.index];

        if (track === undefined)
            continue;

        bounded[limit.index] = {
            ...track,
            ...(limit.min !== undefined ? { min: limit.min } : {}),
            ...(limit.max !== undefined ? { max: limit.max } : {})
        };
    }

    return bounded;
}

/** The runs a splitter at `index` divides, bounded by the container's edge or the next splitter; null when a run would be empty. */
export function resolveSplitRuns(index: number, splitterIndices: readonly number[], trackCount: number): GridSplitRuns | null {
    let start = 0;
    let end = trackCount;

    for (const other of splitterIndices) {
        if (other < index && other + 1 > start)
            start = other + 1;
        else if (other > index && other < end)
            end = other;
    }

    const before = range(start, index);
    const after = range(index + 1, end);

    return before.length === 0 || after.length === 0 ? null : { before, after };
}

function range(start: number, end: number): number[] {
    const indices: number[] = [];

    for (let index = start; index < end; index++)
        indices.push(index);

    return indices;
}

/** How a boundary moves: the sliver a run is kept out of, and whether a run may go under its tracks' floors. */
export type SplitMove = {
    /** Below this a run folds to nothing or opens to it (`snapSliver`); 0 lets it follow the move all the way, as a splitter's drag does. */
    readonly sliver: number;
    /**
     * A run may go under its floor — a splitter's side, which folds rather than stop there: its floor is then its sliver too, and its
     * tracks hold no floor while under it, or the stylesheet would hold them up.
     */
    readonly passFloors: boolean;
};

/** A boundary move that follows the pointer smoothly and stops at each track's floor. */
const ColumnMove: SplitMove = { sliver: 0, passFloors: false };

/**
 * Moves the boundary between two visible table columns (`before` and `after`) by `delta` pixels within their bounds while holding
 * every other visible column at its laid-out width; null when nothing can move.
 */
export function moveTableColumn(tracks: readonly GridTrack[], sizes: readonly number[], before: number, after: number, limits: readonly GridTrackLimit[], hidden: ReadonlySet<number>, minimumWidth: number, delta: number): GridTrack[] | null {
    const leftSize = sizes[before] ?? 0;
    const rightSize = sizes[after] ?? 0;

    if (leftSize + rightSize <= 0)
        return null;

    const bounded = applyGridTrackLimits(tracks, limits);
    const floors = new Map<number, number>();

    for (const limit of limits) {
        if (limit.min !== undefined)
            floors.set(limit.index, limit.min);
    }

    const leftFloor = Math.max(minimumWidth, floors.get(before) ?? 0);
    const rightFloor = Math.max(minimumWidth, floors.get(after) ?? 0);
    const leftCeiling = bounded[before]?.max ?? Number.POSITIVE_INFINITY;
    const rightCeiling = bounded[after]?.max ?? Number.POSITIVE_INFINITY;
    const lower = Math.max(leftFloor - leftSize, rightSize - rightCeiling);
    const upper = Math.min(leftCeiling - leftSize, rightSize - rightFloor);

    if (lower > upper)
        return null;

    const clamped = Math.min(Math.max(delta, lower), upper);

    if (clamped === 0)
        return null;

    const nextLeft = leftSize + clamped;
    const nextRight = rightSize - clamped;
    const next = [...tracks];
    const leftTrack = tracks[before];
    const rightTrack = tracks[after];

    if (leftTrack.kind !== "star" && rightTrack.kind !== "star") {
        next[before] = pixelTrack(bounded[before], nextLeft);
        next[after] = pixelTrack(bounded[after], nextRight);
        return next;
    }

    const otherStars = otherVisibleStars(tracks, before, after, hidden);
    const activeRate = activePixelsPerStar(tracks, sizes, otherStars);
    const clampedCap = floorPixelsPerStarCap(tracks, sizes, otherStars);

    if (leftTrack.kind === "star" && rightTrack.kind === "star") {
        const ownRate = unclampedStarRate(leftTrack, leftSize) ?? unclampedStarRate(rightTrack, rightSize);

        if (otherStars.length === 0 && ownRate !== null) {
            const totalWeight = leftTrack.value + rightTrack.value > 0 ? leftTrack.value + rightTrack.value : 2;
            const totalSize = nextLeft + nextRight;

            next[before] = starTrack(leftTrack, totalWeight * nextLeft / totalSize, nextLeft);
            next[after] = starTrack(rightTrack, totalWeight * nextRight / totalSize, nextRight);
            return next;
        }

        const rate = activeRate ?? (ownRate !== null && clampedCap !== null ? Math.min(ownRate, clampedCap) : null);

        if (rate !== null && rate > 0) {
            next[before] = starTrack(leftTrack, nextLeft / rate, nextLeft);
            next[after] = starTrack(rightTrack, nextRight / rate, nextRight);
            return next;
        }

        next[before] = pixelTrack(bounded[before], nextLeft);
        next[after] = pixelTrack(bounded[after], nextRight);
        return next;
    }

    if (leftTrack.kind === "star") {
        next[after] = pixelTrack(bounded[after], nextRight);
        next[before] = resizeSingleStarColumn(leftTrack, bounded[before], leftSize, nextLeft, otherStars.length, activeRate, clampedCap);
    }
    else {
        next[before] = pixelTrack(bounded[before], nextLeft);
        next[after] = resizeSingleStarColumn(rightTrack, bounded[after], rightSize, nextRight, otherStars.length, activeRate, clampedCap);
    }

    return next;
}

function pixelTrack(track: GridTrack, value: number): GridTrack {
    return { kind: "px", value, ...bounds(track) };
}

function otherVisibleStars(tracks: readonly GridTrack[], before: number, after: number, hidden: ReadonlySet<number>): number[] {
    const indices: number[] = [];

    for (let index = 0; index < tracks.length; index++) {
        if (index !== before && index !== after && !hidden.has(index) && tracks[index].kind === "star" && tracks[index].value > 0)
            indices.push(index);
    }

    return indices;
}

function activePixelsPerStar(tracks: readonly GridTrack[], sizes: readonly number[], indices: readonly number[]): number | null {
    for (const index of indices) {
        const rate = unclampedStarRate(tracks[index], sizes[index] ?? 0);

        if (rate !== null)
            return rate;
    }

    return null;
}

function floorPixelsPerStarCap(tracks: readonly GridTrack[], sizes: readonly number[], indices: readonly number[]): number | null {
    let cap = Number.POSITIVE_INFINITY;

    for (const index of indices) {
        const weight = tracks[index].value;
        const size = sizes[index] ?? 0;

        if (weight > 0 && size > 0)
            cap = Math.min(cap, size / weight);
    }

    return Number.isFinite(cap) ? cap : null;
}

function unclampedStarRate(track: GridTrack, size: number): number | null {
    return track.kind === "star" && track.value > 0 && size > (track.min ?? 0) + 0.5 ? size / track.value : null;
}

function starTrack(track: GridTrack, weight: number, nextSize: number): GridTrack {
    const min = track.min !== undefined ? Math.min(track.min, nextSize) : undefined;

    return { kind: "star", value: weight, ...(min !== undefined && min > 0 ? { min } : {}), ...(track.max !== undefined ? { max: track.max } : {}) };
}

function resizeSingleStarColumn(track: GridTrack, bounded: GridTrack, size: number, nextSize: number, otherStarCount: number, activeRate: number | null, clampedCap: number | null): GridTrack {
    if (activeRate !== null && activeRate > 0)
        return starTrack(track, nextSize / activeRate, nextSize);

    if (unclampedStarRate(track, size) !== null) {
        if (otherStarCount === 0)
            return starTrack(track, track.value > 0 ? track.value : 1, nextSize);

        if (clampedCap !== null && clampedCap > 0)
            return starTrack(track, Math.max(track.value > 0 ? track.value : 1, nextSize / clampedCap), nextSize);
    }

    return pixelTrack(bounded, nextSize);
}

/** Moves the boundary between the two runs by `delta` pixels, within every track's bounds the move keeps; null when nothing can move. */
export function moveSplit(tracks: readonly GridTrack[], sizes: readonly number[], runs: GridSplitRuns, delta: number, move: SplitMove = ColumnMove): GridTrack[] | null {
    const before = measureRun(tracks, sizes, runs.before);
    const after = measureRun(tracks, sizes, runs.after);

    if (before.total + after.total <= 0)
        return null;

    // The boundary may move as far as the tightest bound on either side allows.
    const lower = Math.max((move.passFloors ? 0 : before.min) - before.total, after.total - after.max);
    const upper = Math.min(before.max - before.total, after.total - (move.passFloors ? 0 : after.min));

    if (lower > upper)
        return null;

    const sliver = (run: RunMeasure): number => move.sliver > 0 && move.passFloors ? Math.max(move.sliver, run.min) : move.sliver;
    const clamped = snapSliver(Math.min(Math.max(delta, lower), upper), delta, before.total, after.total, lower, upper, sliver(before), sliver(after));

    if (clamped === 0)
        return null;

    const next = [...tracks];
    const beforeStars = runs.before.every(index => tracks[index].kind === "star");
    const afterStars = runs.after.every(index => tracks[index].kind === "star");

    if (beforeStars && afterStars) {
        // Both runs are stars: their shared weight is re-divided by the new sizes, so the division survives a resize.
        const weight = sumWeight(runs.before, tracks) + sumWeight(runs.after, tracks);
        const total = before.total + after.total;

        reweight(next, tracks, before, weight * (before.total + clamped) / total);
        reweight(next, tracks, after, weight * (after.total - clamped) / total);
    }
    else {
        // A fixed or content run is written in pixels; a star run beside it keeps its weights and takes what it leaves.
        if (!beforeStars)
            resize(next, before, before.total + clamped);

        if (!afterStars)
            resize(next, after, after.total - clamped);
    }

    if (move.passFloors) {
        dropFloor(next, before, before.total + clamped);
        dropFloor(next, after, after.total - clamped);
    }

    return next;
}

/** A run taken under its floor holds none, or the stylesheet's `minmax` would hold its star tracks up there. */
function dropFloor(next: GridTrack[], run: RunMeasure, total: number): void {
    if (total >= run.min - 0.5)
        return;

    for (const index of run.indices) {
        const { min: _, ...rest } = next[index];

        next[index] = rest;
    }
}

/**
 * Below this a splitter's side folds to nothing when the bar is let go there, and a key's step opens a folded side to it: small, so a
 * narrow side stays the reader's to keep. A side with a floor above it springs back to the floor from between the two.
 */
export const FoldPixels = 48;

/**
 * Keeps either run out of its sliver between nothing and its edge: a move into it goes on to nothing when it shrinks that run, and
 * stops at the edge of it when it grows one, within the bounds the move was clamped to.
 */
function snapSliver(move: number, delta: number, before: number, after: number, lower: number, upper: number, beforeSliver: number, afterSliver: number): number {
    let snapped = move;
    const beforeNext = before + snapped;
    const afterNext = after - snapped;

    if (beforeNext > 0 && beforeNext < beforeSliver)
        snapped = delta < 0 ? -before : beforeSliver - before;
    else if (afterNext > 0 && afterNext < afterSliver)
        snapped = delta > 0 ? after : after - afterSliver;

    return Math.min(Math.max(snapped, lower), upper);
}

/** A run's size, each track's share of it, and the totals the tracks' bounds allow when it is scaled by share. */
type RunMeasure = {
    readonly indices: readonly number[];
    readonly total: number;
    readonly shares: readonly number[];
    readonly min: number;
    readonly max: number;
};

function measureRun(tracks: readonly GridTrack[], sizes: readonly number[], indices: readonly number[]): RunMeasure {
    const total = sum(indices, sizes);

    // A run squeezed to nothing has no proportions left to keep, so it comes back in equal parts.
    const shares = indices.map(index => total > 0 ? sizes[index] / total : 1 / indices.length);
    let min = 0;
    let max = Number.POSITIVE_INFINITY;

    for (let position = 0; position < indices.length; position++) {
        const track = tracks[indices[position]];
        const share = shares[position];

        if (share <= 0)
            continue;

        if (track.min !== undefined)
            min = Math.max(min, track.min / share);

        if (track.max !== undefined)
            max = Math.min(max, track.max / share);
    }

    return { indices, total, shares, min, max: Math.max(min, max) };
}

function reweight(next: GridTrack[], tracks: readonly GridTrack[], run: RunMeasure, weight: number): void {
    const own = sumWeight(run.indices, tracks);

    for (let position = 0; position < run.indices.length; position++) {
        const index = run.indices[position];
        // Weights follow the run's laid-out shares, which is the authored proportion unless a floor has already bent it.
        const share = own > 0 && run.total > 0 ? run.shares[position] : 1 / run.indices.length;

        next[index] = { ...tracks[index], value: weight * share };
    }
}

function resize(next: GridTrack[], run: RunMeasure, total: number): void {
    for (let position = 0; position < run.indices.length; position++) {
        const index = run.indices[position];

        next[index] = { kind: "px", value: total * run.shares[position], ...bounds(next[index]) };
    }
}

function bounds(track: GridTrack): Pick<GridTrack, "min" | "max"> {
    return { ...(track.min !== undefined ? { min: track.min } : {}), ...(track.max !== undefined ? { max: track.max } : {}) };
}

function sum(run: readonly number[], sizes: readonly number[]): number {
    let total = 0;

    for (const index of run)
        total += sizes[index];

    return total;
}

function sumWeight(run: readonly number[], tracks: readonly GridTrack[]): number {
    let total = 0;

    for (const index of run)
        total += tracks[index].value;

    return total;
}

/** The share of the room the run before the boundary holds, in whole percent — what `aria-valuenow` reports. */
export function splitPercent(sizes: readonly number[], runs: GridSplitRuns): number {
    return Math.round(splitShare(sizes, runs) * 100);
}

/** The share of the room a bar divides that the run before it holds, 0 to 1; 0 where there is no room. */
export function splitShare(sizes: readonly number[], runs: GridSplitRuns): number {
    const before = sum(runs.before, sizes);
    const total = before + sum(runs.after, sizes);

    return total <= 0 ? 0 : before / total;
}

/** How far the bar moves for the run before it to hold `share` of the room, in pixels, before any track's bound clamps it. */
export function shareDelta(sizes: readonly number[], runs: GridSplitRuns, share: number): number {
    const before = sum(runs.before, sizes);
    const total = before + sum(runs.after, sizes);

    return total * Math.min(Math.max(share, 0), 1) - before;
}

export { parseShare } from "../extensions/value-readers.ts";

/** Where each of a table's first `pinned` columns sticks: the laid-out widths before it added up, the first at zero. */
export function pinOffsets(sizes: readonly number[], pinned: number): number[] {
    const offsets: number[] = [];

    for (let i = 0, left = 0; i < pinned; i++) {
        offsets.push(left);
        left += Number.isFinite(sizes[i]) ? sizes[i] : 0;
    }

    return offsets;
}

const NoTracks: ReadonlySet<number> = new Set();

/**
 * How far the boundary moves as the bar is let go, as the layout stands: a run left under `fold` pixels folds to nothing, and one left
 * between that and its floor springs back to the floor; 0 when neither run is one.
 */
export function releaseDelta(tracks: readonly GridTrack[], sizes: readonly number[], runs: GridSplitRuns, fold: number): number {
    const before = measureRun(tracks, sizes, runs.before);
    const after = measureRun(tracks, sizes, runs.after);

    if (before.total >= 1 && before.total < fold)
        return -before.total;

    if (after.total >= 1 && after.total < fold)
        return after.total;

    if (before.total >= 1 && before.total < before.min - 0.5)
        return before.min - before.total;

    return after.total >= 1 && after.total < after.min - 0.5 ? after.total - after.min : 0;
}

/**
 * The tracks of each run under `fold` pixels or under its floor: a side a drag has taken that narrow, whose panes are taken away rather
 * than squeezed until the bar is let go — folded then, or given room.
 */
export function narrowRunTracks(tracks: readonly GridTrack[], sizes: readonly number[], runs: GridSplitRuns, fold: number): Set<number> {
    const narrow = new Set<number>();

    for (const indices of [runs.before, runs.after]) {
        const run = measureRun(tracks, sizes, indices);

        if (run.total < Math.max(fold, run.min - 0.5))
            indices.forEach(index => narrow.add(index));
    }

    return narrow;
}

/** The tracks with the hidden columns' at zero and unbounded: a hidden column keeps its track, so every index after it stays true. */
export function zeroTracks(tracks: readonly GridTrack[], hidden: ReadonlySet<number>): GridTrack[] {
    return tracks.map((track, index) => hidden.has(index) ? { kind: "px", value: 0 } : track);
}

/**
 * Whether a child placed from grid line `start` to `end` (computed values: a line, `span N` or `auto`) covers only tracks of no
 * size, or only ones `narrow` names; a child the grid placed by itself (`auto`) is never one.
 */
export function coversNoRoom(start: string, end: string, sizes: readonly number[], narrow: ReadonlySet<number> = NoTracks): boolean {
    const first = Number(start);

    if (!Number.isInteger(first) || first < 1)
        return false;

    const spanned = /^span\s+(\d+)$/.exec(end.trim());
    const line = Number(end);
    const last = spanned !== null ? first + Number(spanned[1]) : Number.isInteger(line) && line > first ? line : first + 1;

    return last - 1 <= sizes.length && sizes.slice(first - 1, last - 1).every((size, offset) => size < 1 || narrow.has(first - 1 + offset));
}
