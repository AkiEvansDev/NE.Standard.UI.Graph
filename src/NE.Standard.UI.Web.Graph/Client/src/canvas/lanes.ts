// Lane assignment for stepped edges: edges crossing one gap are bundled into lanes where they share an end, ordered to minimize
// crossings, rather than all turning on one line; an edge with points of its own takes a lane alone. Axes are the sheet's own:
// `along` the layers, `across` within one.

export type LanePoint = { readonly along: number; readonly across: number };

/** One leg of an edge, from one stop to the next; the keys say which legs leave one place and which enter one. */
export type LaneLeg = {
    readonly id: string;
    readonly from: LanePoint;
    readonly to: LanePoint;
    readonly source: string;
    readonly target: string;
    readonly sourceBox?: string;
    readonly targetBox?: string;
    readonly moving?: boolean;
};

export type LaneBox = {
    readonly id?: string;
    readonly alongStart: number;
    readonly alongEnd: number;
    readonly acrossStart: number;
    readonly acrossEnd: number;
    readonly centered?: boolean;
};

export type LaneOptions = {
    /** How far apart two lanes stand, where the gap has the room. */
    readonly spacing?: number;
    /** How far a lane keeps from the nodes either side of the gap. */
    readonly margin?: number;
    /** Node boxes in `along`/`across` coordinates so vertical trunks clear wider siblings in either layer. */
    readonly boxes?: readonly LaneBox[];
};

/** The least run along the layers a leg needs to turn inside it; a shorter one is the drawing's own business. */
export const LeastRun = 48;
/** How far apart two lanes stand, and how far a lane keeps from the nodes either side, where the gap has the room. */
export const LaneSpacing = 14;
export const LaneMargin = 14;
/** Every order is tried up to this many lanes — 720 of them; past it the lanes keep the order their sources stand in. */
const MostOrdered = 6;

type Bundle = {
    readonly legs: LaneLeg[];
    min: number;
    max: number;
    /** Where the bundle's sources stand on average: the order lanes start in, and the one ties are broken by. */
    mean: number;
};

/**
 * Where each bent leg turns along the layers, by leg id; a straight leg, or one too short to turn, has none. A leg turns half way
 * along its run, and only legs whose uprights come within a lane of each other are set apart around there — so moving one node
 * moves only the turns of the wires near it.
 */
export function assignLanes(legs: readonly LaneLeg[], options: LaneOptions = {}): Map<string, number> {
    const spacing = options.spacing ?? LaneSpacing;
    const margin = options.margin ?? LaneMargin;
    const boxes = options.boxes ?? [];
    const bent = legs
        .filter(leg => Math.abs(leg.from.across - leg.to.across) > 0.5 && leg.to.along - leg.from.along >= LeastRun)
        .sort((left, right) => left.from.along - right.from.along || left.from.across - right.from.across);
    const leaving = leavingCounts(bent);
    const lanes = new Map<string, number>();

    for (const gap of gapsOf(bent, boxes, leaving, spacing, margin)) {
        const bundles = order(bundlesOf(gap.legs, leaving));
        const { middle, step } = placement(gap, bundles.length, spacing, margin);

        bundles.forEach((bundle, index) => {
            for (const leg of bundle.legs)
                lanes.set(leg.id, middle + (index - (bundles.length - 1) / 2) * step);
        });
    }

    return lanes;
}

/** Legs set apart together: their shared bundle keys, raw and obstacle-trimmed corridor bounds, across span, and lane reach. */
type Gap = {
    legs: LaneLeg[];
    keys: Set<string>;
    moving: boolean;
    rawLow: number;
    rawHigh: number;
    low: number;
    high: number;
    top: number;
    bottom: number;
    from: number;
    to: number;
};

/** Every leg on its own, then joined with any sharing a bundle or coming within a lane of its uprights, until none would. */
function gapsOf(bent: readonly LaneLeg[], boxes: readonly LaneBox[], leaving: ReadonlyMap<string, number>, spacing: number, margin: number): Gap[] {
    const boxesById = new Map<string, LaneBox>();

    for (const box of boxes) {
        if (box.id !== undefined)
            boxesById.set(box.id, box);
    }

    const gaps = bent.map(leg => reach({
        legs: [leg],
        keys: new Set([bundleKey(leg, leaving)]),
        moving: leg.moving === true,
        rawLow: leg.from.along,
        rawHigh: leg.to.along,
        low: leg.from.along,
        high: leg.to.along,
        top: Math.min(leg.from.across, leg.to.across),
        bottom: Math.max(leg.from.across, leg.to.across),
        from: 0,
        to: 0
    }, boxes, boxesById, spacing, margin));

    // Each set takes in every other its uprights would meet, looking again after each, since a joined set reaches further; one it
    // has done with meets none, and a later set that grows into it takes it in on its own turn. No scan starts over from the first.
    for (let first = 0; first < gaps.length; first++) {
        for (let second = 0; second < gaps.length; second++) {
            if (second === first || !meet(gaps[first], gaps[second], spacing))
                continue;

            join(gaps[first], gaps[second], boxes, boxesById, spacing, margin);
            gaps.splice(second, 1);

            if (second < first)
                first--;

            second = -1;
        }
    }

    return gaps;
}

/**
 * Whether two sets share one gap: legs of the same fork or merge bundle always join across differing node widths when their corridors
 * overlap; distinct bundles join when their uprights stand level and would turn within a lane of each other. Moving legs stay apart
 * from stationary ones while a drag is in flight so unrelated wires never shift under the pointer.
 */
function meet(one: Gap, other: Gap, spacing: number): boolean {
    if (one.moving !== other.moving)
        return false;

    if (Math.max(one.low, other.low) >= Math.min(one.high, other.high))
        return false;

    if (sharesBundle(one, other))
        return true;

    return one.top <= other.bottom + spacing && other.top <= one.bottom + spacing
        && !passesBy(one, other)
        && one.from < other.to + spacing && other.from < one.to + spacing;
}

function sharesBundle(one: Gap, other: Gap): boolean {
    const [smaller, larger] = one.keys.size <= other.keys.size ? [one.keys, other.keys] : [other.keys, one.keys];

    for (const key of smaller) {
        if (larger.has(key))
            return true;
    }

    return false;
}

/**
 * Whether two sets only kiss at one level, one leaving that level up or down and the other arriving at it from the other side:
 * one's flat run lies before the turn and its upright on one side of the level, the other's upright on the other side and its flat
 * run after the turn, so they can share the middle of the gap without a single shared segment.
 */
function passesBy(one: Gap, other: Gap): boolean {
    if (one.legs.length !== 1 || other.legs.length !== 1)
        return false;

    const first = one.legs[0];
    const second = other.legs[0];
    const seam = Math.abs(one.bottom - other.top) < 0.5 ? one.bottom : Math.abs(other.bottom - one.top) < 0.5 ? other.bottom : null;

    if (seam === null)
        return false;

    return (Math.abs(first.from.across - seam) < 0.5 && Math.abs(second.to.across - seam) < 0.5)
        || (Math.abs(first.to.across - seam) < 0.5 && Math.abs(second.from.across - seam) < 0.5);
}

function join(into: Gap, other: Gap, boxes: readonly LaneBox[], boxesById: ReadonlyMap<string, LaneBox>, spacing: number, margin: number): void {
    into.legs.push(...other.legs);

    for (const key of other.keys)
        into.keys.add(key);

    into.rawLow = Math.max(into.rawLow, other.rawLow);
    into.rawHigh = Math.min(into.rawHigh, other.rawHigh);
    into.top = Math.min(into.top, other.top);
    into.bottom = Math.max(into.bottom, other.bottom);
    reach(into, boxes, boxesById, spacing, margin);
}

/** Narrows a set's corridor past wider column-mate siblings overlapping its vertical span, then sets where its lanes reach. */
function reach(gap: Gap, boxes: readonly LaneBox[], boxesById: ReadonlyMap<string, LaneBox>, spacing: number, margin: number): Gap {
    let sourceLow = gap.rawLow;
    let targetHigh = gap.rawHigh;

    if (boxes.length > 0) {
        const sourceRefs = endpointBoxes(gap.legs, boxes, boxesById, true);
        const targetRefs = endpointBoxes(gap.legs, boxes, boxesById, false);

        if (sourceRefs.length > 0 || targetRefs.length > 0) {
            for (const box of boxes) {
                if (box.acrossEnd <= gap.top + 0.5 || box.acrossStart >= gap.bottom - 0.5)
                    continue;

                if (box.alongEnd > sourceLow && box.alongEnd < gap.rawHigh && sharesColumn(box, sourceRefs))
                    sourceLow = box.alongEnd;

                if (box.alongStart < targetHigh && box.alongStart > gap.rawLow && sharesColumn(box, targetRefs))
                    targetHigh = box.alongStart;
            }
        }
    }

    if (sourceLow < targetHigh) {
        gap.low = sourceLow;
        gap.high = targetHigh;
    }
    else {
        gap.low = gap.rawLow;
        gap.high = gap.rawHigh;
    }

    const count = gap.keys.size;
    const { middle, step } = placement(gap, count, spacing, margin);
    const half = (count - 1) / 2 * step;

    gap.from = middle - half;
    gap.to = middle + half;

    return gap;
}

function endpointBoxes(legs: readonly LaneLeg[], boxes: readonly LaneBox[], boxesById: ReadonlyMap<string, LaneBox>, sourceSide: boolean): LaneBox[] {
    const found: LaneBox[] = [];

    for (const leg of legs) {
        const id = sourceSide ? leg.sourceBox : leg.targetBox;
        let match: LaneBox | undefined;

        if (id !== undefined) {
            match = boxesById.get(id);
        }
        else if (leg.moving !== true) {
            const point = sourceSide ? leg.from : leg.to;

            match = boxes.find(box =>
                point.across >= box.acrossStart - 0.5
                && point.across <= box.acrossEnd + 0.5
                && Math.abs((sourceSide ? box.alongEnd : box.alongStart) - point.along) <= 2);
        }

        if (match !== undefined && !found.includes(match))
            found.push(match);
    }

    return found;
}

function sharesColumn(candidate: LaneBox, references: readonly LaneBox[]): boolean {
    const candidateCenter = (candidate.alongStart + candidate.alongEnd) / 2;

    for (const reference of references) {
        if (Math.abs(candidate.alongStart - reference.alongStart) <= 1)
            return true;

        if ((candidate.centered === true || reference.centered === true)
            && Math.abs(candidateCenter - (reference.alongStart + reference.alongEnd) / 2) <= 1)
            return true;
    }

    return false;
}

/**
 * Where a set's lanes stand: centered in the clear corridor between the widest node on the source side and the nearest on the target
 * side, as far apart as that corridor allows.
 */
function placement(gap: Gap, count: number, spacing: number, margin: number): { middle: number; step: number } {
    const room = Math.max(0, gap.high - gap.low - margin * 2);
    const step = count > 1 ? Math.min(spacing, room / (count - 1)) : 0;

    return { middle: (gap.low + gap.high) / 2, step };
}

/**
 * A lane per point several legs leave together, and then per point the rest enter: legs that share a point share its line, and
 * legs a node sets apart along its side — a card's — each keep their own.
 */
function bundlesOf(legs: readonly LaneLeg[], leaving: ReadonlyMap<string, number>): Bundle[] {
    const groups = new Map<string, LaneLeg[]>();

    for (const leg of legs) {
        const key = bundleKey(leg, leaving);
        const group = groups.get(key);

        if (group === undefined)
            groups.set(key, [leg]);
        else
            group.push(leg);
    }

    return [...groups.values()].map(group => {
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        let sum = 0;

        for (const leg of group) {
            min = Math.min(min, leg.from.across, leg.to.across);
            max = Math.max(max, leg.from.across, leg.to.across);
            sum += leg.from.across;
        }

        return { legs: group, min, max, mean: sum / group.length };
    });
}

/** How many legs leave each point. */
function leavingCounts(legs: readonly LaneLeg[]): Map<string, number> {
    const leaving = new Map<string, number>();

    for (const leg of legs) {
        const from = pointsOf(leg).from;

        leaving.set(from, (leaving.get(from) ?? 0) + 1);
    }

    return leaving;
}

/** The lane a leg shares: its point of leaving when others leave there too, else its point of entering. */
function bundleKey(leg: LaneLeg, leaving: ReadonlyMap<string, number>): string {
    const points = pointsOf(leg);

    return (leaving.get(points.from) ?? 0) > 1 ? points.fromLane : points.toLane;
}

/** Where on its nodes a leg leaves and enters them, to the pixel, and the lane keys either point gives it. */
type LegPoints = { readonly from: string; readonly to: string; readonly fromLane: string; readonly toLane: string };

// A leg's points by the leg, written once a leg rather than once each time two sets join.
const legPoints = new WeakMap<LaneLeg, LegPoints>();

function pointsOf(leg: LaneLeg): LegPoints {
    let points = legPoints.get(leg);

    if (points === undefined) {
        const from = `${leg.source}@${Math.round(leg.from.across)}`;
        const to = `${leg.target}@${Math.round(leg.to.across)}`;

        points = { from, to, fromLane: `from:${from}`, toLane: `to:${to}` };
        legPoints.set(leg, points);
    }

    return points;
}

/** The lanes in the order that crosses least, first to last along the layers; among equals, the order their sources stand in. */
function order(bundles: Bundle[]): Bundle[] {
    const standing = [...bundles].sort((left, right) => left.mean - right.mean || left.min - right.min);

    if (standing.length < 2 || standing.length > MostOrdered)
        return standing;

    // What two lanes cost each other depends only on which stands first, so it is counted once a pair rather than once an order:
    // this runs on every draw, a drag's frames among them.
    const pairs = standing.map(earlier => standing.map(later => (earlier === later ? 0 : crossings(earlier, later))));
    const cost = (order: readonly number[]): number => {
        let count = 0;

        for (let first = 0; first < order.length; first++) {
            for (let second = first + 1; second < order.length; second++)
                count += pairs[order[first]][order[second]];
        }

        return count;
    };

    let best = standing.map((_, index) => index);
    let least = cost(best);

    for (const candidate of permutations(best)) {
        const count = cost(candidate);

        if (count < least) {
            best = candidate;
            least = count;
        }
    }

    return best.map(index => standing[index]);
}

/** Counts the crossings of two lanes, one before the other: the earlier's flat runs cross the later's upright on the way out, and the later's cross the earlier's on the way in. */
function crossings(earlier: Bundle, later: Bundle): number {
    let count = 0;

    for (const leg of earlier.legs)
        count += inside(leg.to.across, later) ? 1 : 0;

    for (const leg of later.legs)
        count += inside(leg.from.across, earlier) ? 1 : 0;

    return count;
}

function inside(across: number, bundle: Bundle): boolean {
    return across > bundle.min + 0.5 && across < bundle.max - 0.5;
}

function* permutations<TItem>(items: readonly TItem[]): Generator<TItem[]> {
    if (items.length <= 1) {
        yield [...items];
        return;
    }

    for (let index = 0; index < items.length; index++) {
        for (const rest of permutations([...items.slice(0, index), ...items.slice(index + 1)]))
            yield [items[index], ...rest];
    }
}
