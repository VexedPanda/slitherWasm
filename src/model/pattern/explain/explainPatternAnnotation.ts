import { TEdge } from '../../board/core/TEdge.ts';
import { TFace } from '../../board/core/TFace.ts';
import { TVertex } from '../../board/core/TVertex.ts';
import { AnnotatedPattern, PatternAnnotation } from '../../data/core/TAnnotation.ts';
import { TSector } from '../../data/sector-state/TSector.ts';

import { Vector2 } from 'scenerystack/dot';

import _ from '../../../workarounds/_.ts';

/**
 * Plain-language explanation of a pattern hint: what it starts from, what it concludes, and why.
 *
 * The "why" is found by re-deriving the hint's conclusions from its starting facts with a small set of standard
 * Slitherlink deductions (cell counts, corners, colours, sectors, small loops), keeping only the steps the conclusions
 * depend on. Anything those deductions can't reach is reported as such (e.g. rules that rely on the puzzle having a
 * single solution), rather than given a made-up reason.
 */
export type PatternExplanation = {
  // What the hint starts from
  given: string[];
  // What the hint adds to the puzzle
  conclusions: string[];
  // Why the conclusions follow, in order
  reasoning: string[];
  // Whether the reasoning derives every conclusion
  complete: boolean;
};

// A cell of the puzzle, or null for the outside of the puzzle (which counts as outside the loop)
type Cell = TFace | null;
type EdgeValue = 'line' | 'x';

type Fact =
  | { kind: 'edge'; edge: TEdge; value: EdgeValue; premises: number[]; step: number | null }
  | { kind: 'colour'; a: Cell; b: Cell; same: boolean; premises: number[]; step: number | null }
  | { kind: 'sector'; sector: TSector; allowed: number[]; premises: number[]; step: number | null };

// A colour relation between two cells, and why it holds (a given colour fact, or the edge between them)
type ColourLink = { a: Cell; b: Cell; same: boolean; fact: number };

const DIRECTION_NAMES = ['right', 'top-right', 'top', 'top-left', 'left', 'bottom-left', 'bottom', 'bottom-right'];
const RELATIVE_PHRASES = [
  'to the right of',
  'above and to the right of',
  'above',
  'above and to the left of',
  'to the left of',
  'below and to the left of',
  'below',
  'below and to the right of',
];
const POSITION_ADJECTIVES = [
  'right',
  'upper-right',
  'upper',
  'upper-left',
  'left',
  'lower-left',
  'lower',
  'lower-right',
];
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const numberWord = (n: number): string => NUMBER_WORDS[n] ?? `${n}`;

// The 8-way direction of a vector in view coordinates (y down), 0 = right, counterclockwise
const getDirectionIndex = (vector: Vector2): number => {
  const angle = Math.atan2(-vector.y, vector.x);
  return (((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8) as number;
};

const joinList = (items: string[], conjunction = 'and'): string => {
  if (items.length <= 1) {
    return items.join('');
  } else if (items.length === 2) {
    return `${items[0]} ${conjunction} ${items[1]}`;
  } else {
    return `${items.slice(0, -1).join(', ')}, ${conjunction} ${items[items.length - 1]}`;
  }
};

const getSubsets = <T>(items: T[], size: number): T[][] =>
  size === 0 ?
    [[]]
  : items.flatMap((item, i) => getSubsets(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]));

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const linesPhrase = (n: number): string => (n === 1 ? 'one line' : `${numberWord(n)} lines`);

const sectorAllowedPhrase = (allowed: number[]): string => {
  const set = new Set(allowed);
  if (set.size === 1 && set.has(1)) {
    return 'exactly one of them has a line';
  } else if (set.size === 1 && set.has(0)) {
    return 'neither of them has a line';
  } else if (set.size === 1 && set.has(2)) {
    return 'both of them have lines';
  } else if (!set.has(0) && set.has(1) && set.has(2)) {
    return 'at least one of them has a line';
  } else if (set.has(0) && set.has(1) && !set.has(2)) {
    return 'at most one of them has a line';
  } else if (set.has(0) && !set.has(1) && set.has(2)) {
    return 'either both or neither of them have lines';
  } else {
    return 'they can have any number of lines';
  }
};

/**
 * Names cells, edges and corners relative to a numbered cell near the hint (e.g. "the cell above the 1", "the top edge
 * of the 1"), so they can be found from the text alone.
 */
class Namer {
  private readonly cellNames = new Map<TFace, string>();
  private readonly clueFaces: TFace[];
  // The numbered cell other cells are named relative to
  public readonly anchor: TFace | null;
  public readonly cellSpacing: number;
  private readonly center: Vector2;

  public constructor(
    private readonly faceValues: Map<TFace, number>,
    mentionedFaces: TFace[],
    focus: Vector2,
  ) {
    this.clueFaces = [...faceValues.keys()];

    // Typical distance between neighbouring cell centers
    const spacings = mentionedFaces.flatMap((face) =>
      face.edges.flatMap((edge) => {
        const other = edge.getOtherFace(face);
        return other ? [face.viewCoordinates.distance(other.viewCoordinates)] : [];
      }),
    );
    this.cellSpacing = spacings.length ? spacings.reduce((a, b) => a + b, 0) / spacings.length : 1;

    this.center =
      mentionedFaces.length ?
        mentionedFaces
          .reduce((sum, face) => sum.plus(face.viewCoordinates), new Vector2(0, 0))
          .timesScalar(1 / mentionedFaces.length)
      : focus;

    // Numbered cells are named by their number ("the 1"), with a position if several share it ("the upper 2")
    for (const face of this.clueFaces) {
      const value = faceValues.get(face)!;
      const same = this.clueFaces.filter((other) => faceValues.get(other) === value);
      if (same.length === 1) {
        this.cellNames.set(face, `the ${value}`);
      } else {
        const center = same
          .reduce((sum, other) => sum.plus(other.viewCoordinates), new Vector2(0, 0))
          .timesScalar(1 / same.length);
        const offset = face.viewCoordinates.minus(center);
        this.cellNames.set(
          face,
          offset.magnitude < 1e-6 ?
            `the middle ${value}`
          : `the ${POSITION_ADJECTIVES[getDirectionIndex(offset)]} ${value}`,
        );
      }
    }
    this.makeUnique(this.clueFaces);

    // The numbered cell closest to the hint's changes
    this.anchor =
      this.clueFaces.length ?
        this.clueFaces.reduce((best, face) =>
          face.viewCoordinates.distance(focus) < best.viewCoordinates.distance(focus) ? face : best,
        )
      : null;

    const otherFaces = mentionedFaces.filter((face) => !this.cellNames.has(face));
    for (const face of otherFaces) {
      this.cellNames.set(face, this.getRelativeName(face));
    }
    this.makeUnique(otherFaces);
  }

  private getRelativeName(face: TFace): string {
    if (this.anchor) {
      const offset = face.viewCoordinates.minus(this.anchor.viewCoordinates);
      const phrase = RELATIVE_PHRASES[getDirectionIndex(offset)];
      const steps = Math.round(offset.magnitude / this.cellSpacing);
      const anchorName = this.cellNames.get(this.anchor)!;
      return steps >= 2 ?
          `the cell ${numberWord(steps)} cells ${phrase} ${anchorName}`
        : `the cell ${phrase} ${anchorName}`;
    } else {
      const offset = face.viewCoordinates.minus(this.center);
      return offset.magnitude < this.cellSpacing / 3 ?
          'the middle cell'
        : `the ${POSITION_ADJECTIVES[getDirectionIndex(offset)]} cell`;
    }
  }

  // If two cells ended up with the same name, number them
  private makeUnique(faces: TFace[]): void {
    const byName = new Map<string, TFace[]>();
    for (const face of faces) {
      const name = this.cellNames.get(face)!;
      byName.set(name, [...(byName.get(name) ?? []), face]);
    }
    for (const [name, group] of byName) {
      if (group.length > 1) {
        group.forEach((face, i) => this.cellNames.set(face, `${name} (${numberWord(i + 1)})`));
      }
    }
  }

  public cell(cell: Cell): string {
    if (cell === null) {
      return 'the outside of the puzzle';
    }
    if (!this.cellNames.has(cell)) {
      this.cellNames.set(cell, this.getRelativeName(cell));
    }
    return this.cellNames.get(cell)!;
  }

  // The face an edge or corner is described from: a numbered cell, else the one nearest the anchor
  private pickFace(faces: TFace[], subject?: TFace | null): TFace {
    if (subject && faces.includes(subject)) {
      return subject;
    }
    const clue = faces.find((face) => this.faceValues.has(face));
    if (clue) {
      return clue;
    }
    const target = this.anchor ? this.anchor.viewCoordinates : this.center;
    return faces.reduce((best, face) =>
      face.viewCoordinates.distance(target) < best.viewCoordinates.distance(target) ? face : best,
    );
  }

  public edge(edge: TEdge, subject?: TFace | null): string {
    const face = this.pickFace(edge.faces, subject);
    const midpoint = edge.start.viewCoordinates.average(edge.end.viewCoordinates);
    const direction = DIRECTION_NAMES[getDirectionIndex(midpoint.minus(face.viewCoordinates))];
    return `the ${direction} edge of ${this.cell(face)}`;
  }

  public edges(edges: TEdge[], subject?: TFace | null): string {
    // A numbered cell's own edges together, e.g. "the 1's top and right edges"
    if (subject && this.faceValues.has(subject)) {
      return this.ownEdges(edges, subject, `${this.cell(subject)}'s`);
    }
    // Group the edges of each numbered cell ("the 1's top and right edges"), and name the rest individually
    const groups = new Map<TFace, TEdge[]>();
    const parts: string[] = [];
    for (const edge of edges) {
      const face = this.pickFace(edge.faces, subject);
      if (this.faceValues.has(face)) {
        if (!groups.has(face)) {
          groups.set(face, []);
          parts.push(`group:${groups.size - 1}`);
        }
        groups.get(face)!.push(edge);
      } else {
        parts.push(this.edge(edge, subject));
      }
    }
    const groupNames = [...groups].map(([face, faceEdges]) => this.ownEdges(faceEdges, face, `${this.cell(face)}'s`));
    return joinList(parts.map((part) => (part.startsWith('group:') ? groupNames[Number(part.slice(6))] : part)));
  }

  // Edges of `face` grouped as "<owner> top and right edges" (others named in full)
  public ownEdges(edges: TEdge[], face: TFace, owner: string): string {
    const own = edges.filter((edge) => face.edges.includes(edge));
    const others = edges.filter((edge) => !face.edges.includes(edge));
    const directions = own.map((edge) => {
      const midpoint = edge.start.viewCoordinates.average(edge.end.viewCoordinates);
      return DIRECTION_NAMES[getDirectionIndex(midpoint.minus(face.viewCoordinates))];
    });
    const parts = [
      ...(own.length ? [`${owner} ${joinList(directions)} ${own.length === 1 ? 'edge' : 'edges'}`] : []),
      ...others.map((edge) => this.edge(edge)),
    ];
    return joinList(parts);
  }

  public ownCorner(vertex: TVertex, face: TFace, owner: string): string {
    const direction = DIRECTION_NAMES[getDirectionIndex(vertex.viewCoordinates.minus(face.viewCoordinates))];
    return `${owner} ${direction} corner`;
  }

  public corner(vertex: TVertex, subject?: TFace | null): string {
    const face = this.pickFace(vertex.faces, subject);
    const direction = DIRECTION_NAMES[getDirectionIndex(vertex.viewCoordinates.minus(face.viewCoordinates))];
    return `the ${direction} corner of ${this.cell(face)}`;
  }

  public sectorEdges(sector: TSector): string {
    const face = sector.face;
    return face ?
        `${this.edge(sector.edge, face)} and ${this.edge(sector.next.edge, face)}`
      : `${this.edge(sector.edge)} and ${this.edge(sector.next.edge)}`;
  }
}

const getSectorAllowed = (pattern: AnnotatedPattern, sector: TSector): number[] | null => {
  let allowed = [0, 1, 2];
  let constrained = false;
  if (pattern.sectorsNotZero.includes(sector)) {
    allowed = allowed.filter((n) => n !== 0);
    constrained = true;
  }
  if (pattern.sectorsNotOne.includes(sector)) {
    allowed = allowed.filter((n) => n !== 1);
    constrained = true;
  }
  if (pattern.sectorsNotTwo.includes(sector)) {
    allowed = allowed.filter((n) => n !== 2);
    constrained = true;
  }
  if (pattern.sectorsOnlyOne.includes(sector)) {
    allowed = allowed.filter((n) => n === 1);
    constrained = true;
  }
  return constrained ? allowed : null;
};

const getPatternSectors = (pattern: AnnotatedPattern): TSector[] => [
  ...new Set([
    ...pattern.sectorsNotZero,
    ...pattern.sectorsNotOne,
    ...pattern.sectorsNotTwo,
    ...pattern.sectorsOnlyOne,
  ]),
];

// Pairwise colour relations described by a pattern's colour features
const getColourRelations = (pattern: AnnotatedPattern): { a: Cell; b: Cell; same: boolean }[] =>
  pattern.faceColorDuals.flatMap((dual) => [
    ...dual.primaryFaces.slice(1).map((face) => ({ a: dual.primaryFaces[0], b: face, same: true })),
    ...dual.secondaryFaces.slice(1).map((face) => ({ a: dual.secondaryFaces[0], b: face, same: true })),
    ...(dual.primaryFaces.length && dual.secondaryFaces.length ?
      [{ a: dual.primaryFaces[0], b: dual.secondaryFaces[0], same: false }]
    : []),
  ]);

const explanationCache = new WeakMap<PatternAnnotation, PatternExplanation>();

export const explainPatternAnnotation = (annotation: PatternAnnotation): PatternExplanation => {
  let explanation = explanationCache.get(annotation);
  if (!explanation) {
    explanation = computeExplanation(annotation);
    explanationCache.set(annotation, explanation);
  }
  return explanation;
};

const computeExplanation = (annotation: PatternAnnotation): PatternExplanation => {
  const input = annotation.input;
  const output = annotation.output;

  const faceValues = new Map<TFace, number>();
  for (const { face, value } of input.faceValues) {
    if (face && value !== null) {
      faceValues.set(face, value);
    }
  }

  const inputColourRelations = getColourRelations(input);
  const inputSectors = getPatternSectors(input);

  // What the hint changes on the board
  const newLineEdges = [...annotation.affectedEdges].filter((edge) => output.blackEdges.includes(edge));
  const newXEdges = [...annotation.affectedEdges].filter((edge) => output.redEdges.includes(edge));
  const newSectors = [...annotation.affectedSectors].filter((sector) => getSectorAllowed(output, sector) !== null);

  const mentionedFaces = [
    ...new Set(
      [
        ...faceValues.keys(),
        ...inputColourRelations.flatMap((relation) => [relation.a, relation.b]),
        ...getColourRelations(output).flatMap((relation) => [relation.a, relation.b]),
        ...[...input.blackEdges, ...input.redEdges, ...newLineEdges, ...newXEdges].flatMap((edge) => edge.faces),
        ...[...inputSectors, ...newSectors].flatMap((sector) => (sector.face ? [sector.face] : [])),
        ...annotation.affectedFaces,
      ].filter((face): face is TFace => !!face),
    ),
  ];

  const changedEdges = [...newLineEdges, ...newXEdges, ...newSectors.flatMap((s) => [s.edge, s.next.edge])];
  const focus =
    changedEdges.length ?
      changedEdges
        .reduce(
          (sum, edge) => sum.plus(edge.start.viewCoordinates.average(edge.end.viewCoordinates)),
          new Vector2(0, 0),
        )
        .timesScalar(1 / changedEdges.length)
    : mentionedFaces.length ? mentionedFaces[0].viewCoordinates
    : new Vector2(0, 0);

  const namer = new Namer(faceValues, mentionedFaces, focus);

  const describeColourRelation = (a: Cell, b: Cell, same: boolean): string =>
    same ?
      `${namer.cell(a)} and ${namer.cell(b)} are the same colour`
    : `${namer.cell(a)} and ${namer.cell(b)} are different colours`;

  /*
   * Facts: what's given, and what's derived (with the facts each derivation used)
   */
  const facts: Fact[] = [];
  // A step's text can depend on which of its facts end up being used (so unused side results aren't mentioned)
  type StepText = string | ((usedFacts: Set<number>) => string);
  const steps: { text: StepText; premises: number[] }[] = [];
  const edgeFacts = new Map<TEdge, number>();
  const colourLinks: ColourLink[] = [];
  const sectorFacts = new Map<TSector, number>();
  let contradiction = false;
  // A rule broken while following an assumption (see explainByContradiction), and the facts that break it
  let broken: { text: string; premises: number[] } | null = null;

  const addEdgeFact = (edge: TEdge, value: EdgeValue, premises: number[], step: number | null): void => {
    const existing = edgeFacts.get(edge);
    if (existing !== undefined) {
      if ((facts[existing] as { value: EdgeValue }).value !== value) {
        contradiction = true;
        // Kept (but not as the edge's value) so the clash can be explained
        const id = facts.push({ kind: 'edge', edge, value, premises, step }) - 1;
        broken ??= {
          text: `${namer.edge(edge)} would need to both have a line and not have one`,
          premises: [existing, id],
        };
      }
      return;
    }
    const id = facts.push({ kind: 'edge', edge, value, premises, step }) - 1;
    edgeFacts.set(edge, id);
    // An edge with a line separates different colours, an X separates matching ones
    colourLinks.push({ a: edge.forwardFace, b: edge.reversedFace, same: value === 'x', fact: id });
  };

  const addStep = (text: StepText, premises: number[]): number => steps.push({ text, premises }) - 1;

  // How two cells' colours relate (and through which facts), if known
  const findColourRelation = (from: Cell, to: Cell): { same: boolean; path: ColourLink[] } | null => {
    if (from === to) {
      return { same: true, path: [] };
    }
    const visited = new Map<Cell, { same: boolean; path: ColourLink[] }>([[from, { same: true, path: [] }]]);
    const queue: Cell[] = [from];
    while (queue.length) {
      const cell = queue.shift()!;
      const current = visited.get(cell)!;
      for (const link of colourLinks) {
        const other =
          link.a === cell ? link.b
          : link.b === cell ? link.a
          : undefined;
        if (other === undefined || visited.has(other)) {
          continue;
        }
        const next = { same: current.same === link.same, path: [...current.path, link] };
        if (other === to) {
          return next;
        }
        visited.set(other, next);
        queue.push(other);
      }
    }
    return null;
  };

  // "the 1 and the cell above it are different colours (there's a line between them)", spelling out each link
  const describeColourPath = (from: Cell, to: Cell, relation: { same: boolean; path: ColourLink[] }): string => {
    const getLinkReason = (link: ColourLink): string => {
      const fact = facts[link.fact];
      return (
        fact.kind !== 'edge' ? ''
        : fact.value === 'line' ? " (there's a line between them)"
        : " (there's no line between them)"
      );
    };
    const describeLink = (link: ColourLink, a: Cell, b: Cell): string =>
      `${describeColourRelation(a, b, link.same)}${getLinkReason(link)}`;

    if (relation.path.length === 1) {
      return describeLink(relation.path[0], from, to);
    }

    const parts: string[] = [];
    let cell = from;
    for (const link of relation.path) {
      const next = link.a === cell ? link.b : link.a;
      parts.push(describeLink(link, cell, next));
      cell = next;
    }
    return `${describeColourRelation(from, to, relation.same)}, since ${joinList(parts)}`;
  };

  /*
   * Given facts
   */
  const given: string[] = [];

  // The numbers, and where the others are relative to the one the rest of the text is described from
  const anchor = namer.anchor;
  if (anchor) {
    given.push(
      `${capitalize(joinList([...faceValues.keys()].map((face) => namer.cell(face))))} ${faceValues.size === 1 ? 'is a clue' : 'are clues'}.`,
    );
    for (const face of faceValues.keys()) {
      if (face !== anchor) {
        const offset = face.viewCoordinates.minus(anchor.viewCoordinates);
        const steps = Math.round(offset.magnitude / namer.cellSpacing);
        given.push(
          `${capitalize(namer.cell(face))} is ${steps >= 2 ? `${numberWord(steps)} cells ` : ''}${RELATIVE_PHRASES[getDirectionIndex(offset)]} ${namer.cell(anchor)}.`,
        );
      }
    }
  }
  if (input.blackEdges.length) {
    given.push(`Lines on ${namer.edges(input.blackEdges)}.`);
  }
  if (input.redEdges.length) {
    given.push(`No lines (X) on ${namer.edges(input.redEdges)}.`);
  }
  for (const relation of inputColourRelations) {
    given.push(`${capitalize(describeColourRelation(relation.a, relation.b, relation.same))}.`);
  }
  for (const sector of inputSectors) {
    given.push(`Of ${namer.sectorEdges(sector)}, ${sectorAllowedPhrase(getSectorAllowed(input, sector)!)}.`);
  }

  for (const edge of input.blackEdges) {
    addEdgeFact(edge, 'line', [], null);
  }
  for (const edge of input.redEdges) {
    addEdgeFact(edge, 'x', [], null);
  }
  for (const relation of inputColourRelations) {
    const id =
      facts.push({ kind: 'colour', a: relation.a, b: relation.b, same: relation.same, premises: [], step: null }) - 1;
    colourLinks.push({ a: relation.a, b: relation.b, same: relation.same, fact: id });
  }
  for (const sector of inputSectors) {
    const id =
      facts.push({ kind: 'sector', sector, allowed: getSectorAllowed(input, sector)!, premises: [], step: null }) - 1;
    sectorFacts.set(sector, id);
  }

  /*
   * Conclusions
   */
  const conclusions: string[] = [];
  if (newLineEdges.length) {
    conclusions.push(`Lines on ${namer.edges(newLineEdges)}.`);
  }
  if (newXEdges.length) {
    conclusions.push(`No lines (X) on ${namer.edges(newXEdges)}.`);
  }
  const newColourRelations = getColourRelations(output).filter((relation) => {
    const known = findColourRelation(relation.a, relation.b);
    return (
      !known &&
      (annotation.affectedFaces.size === 0 ||
        [relation.a, relation.b].some((face) => face && annotation.affectedFaces.has(face)))
    );
  });
  for (const relation of newColourRelations) {
    conclusions.push(`${capitalize(describeColourRelation(relation.a, relation.b, relation.same))}.`);
  }
  for (const sector of newSectors) {
    conclusions.push(`Of ${namer.sectorEdges(sector)}, ${sectorAllowedPhrase(getSectorAllowed(output, sector)!)}.`);
  }

  /*
   * Deductions
   */
  const relevantFaces = mentionedFaces;
  const relevantEdges = [...new Set(relevantFaces.flatMap((face) => face.edges))];
  const relevantVertices = [...new Set(relevantEdges.flatMap((edge) => edge.vertices))];

  const getEdgeValue = (edge: TEdge): EdgeValue | null => {
    const id = edgeFacts.get(edge);
    return id === undefined ? null : (facts[id] as { value: EdgeValue }).value;
  };

  const edgeTargetsReached = () =>
    newLineEdges.every((edge) => getEdgeValue(edge) === 'line') &&
    newXEdges.every((edge) => getEdgeValue(edge) === 'x');

  const colourTargetsReached = () =>
    newColourRelations.every((relation) => findColourRelation(relation.a, relation.b)?.same === relation.same);

  const sectorTargetReached = (sector: TSector): boolean => {
    const a = getEdgeValue(sector.edge);
    const b = getEdgeValue(sector.next.edge);
    if (a === null || b === null) {
      return false;
    }
    const count = (a === 'line' ? 1 : 0) + (b === 'line' ? 1 : 0);
    return getSectorAllowed(output, sector)!.includes(count);
  };

  const allTargetsReached = () =>
    edgeTargetsReached() && colourTargetsReached() && newSectors.every(sectorTargetReached);

  // Ways two of a cell's undecided edges are tied together, and how many lines the pair can have between them
  type PairConstraint = { edges: [TEdge, TEdge]; counts: number[]; text: string; premises: number[] };
  const getPairConstraints = (face: TFace, unknown: TEdge[]): PairConstraint[] => {
    const constraints: PairConstraint[] = [];
    const name = namer.cell(face);

    // Colours of the cells on the other side of the two edges
    for (let i = 0; i < unknown.length; i++) {
      for (let j = i + 1; j < unknown.length; j++) {
        const pair: [TEdge, TEdge] = [unknown[i], unknown[j]];
        const [a, b] = pair.map((edge) => edge.getOtherFace(face));
        const relation = findColourRelation(a, b);
        if (relation && relation.path.length) {
          constraints.push({
            edges: pair,
            counts: relation.same ? [0, 2] : [1],
            text:
              relation.same ?
                `${describeColourPath(a, b, relation)}, so ${name} is either the same colour as both or different from both: ${namer.edges(pair, face)} either both have lines or neither does.`
              : `${describeColourPath(a, b, relation)}. ${capitalize(name)} must match one of them and differ from the other, so exactly one of ${namer.edges(pair, face)} has a line.`,
            premises: relation.path.map((link) => link.fact),
          });
        }
      }
    }

    // Corners where the cell's two edges are the only undecided ones
    for (const vertex of face.vertices) {
      const pair = unknown.filter((edge) => edge.vertices.includes(vertex));
      if (pair.length !== 2) {
        continue;
      }
      const others = vertex.edges.filter((edge) => !pair.includes(edge));
      if (others.some((edge) => getEdgeValue(edge) === null)) {
        continue;
      }
      const otherLines = others.filter((edge) => getEdgeValue(edge) === 'line');
      const premises = others.map((edge) => edgeFacts.get(edge)!);
      const corner = namer.corner(vertex, face);
      if (otherLines.length === 0) {
        constraints.push({
          edges: [pair[0], pair[1]],
          counts: [0, 2],
          text:
            others.length ?
              `Every other edge at ${corner} has an X, so a line can only pass through it using both ${namer.edges(pair, face)}: they either both have lines or neither does.`
            : `A line through ${corner} would have to use both ${namer.edges(pair, face)}, so they either both have lines or neither does.`,
          premises,
        });
      } else if (otherLines.length === 1) {
        constraints.push({
          edges: [pair[0], pair[1]],
          counts: [1],
          text: `The line on ${namer.edge(otherLines[0])} has to continue past ${corner}, and the only ways on are ${namer.edges(pair, face)}, so exactly one of them has a line.`,
          premises,
        });
      }
    }

    // Sectors (the cell's two edges at a corner)
    for (const [sector, id] of sectorFacts) {
      if (sector.face !== face) {
        continue;
      }
      const pair: [TEdge, TEdge] = [sector.edge, sector.next.edge];
      if (!pair.every((edge) => unknown.includes(edge))) {
        continue;
      }
      const allowed = (facts[id] as { allowed: number[] }).allowed;
      constraints.push({
        edges: pair,
        counts: allowed,
        text: `Of ${namer.edges(pair, face)}, ${sectorAllowedPhrase(allowed)}.`,
        premises: [id],
      });
    }

    // Simplest reasons first: corners and sectors, then colours by how many steps they take to show
    return _.sortBy(
      constraints,
      (constraint) => constraint.premises.length + (constraint.text.includes('colour') ? 1 : 0),
    );
  };

  // Edges with the same value in every way of giving `needed` lines to `edges` that fits the constraints (null if none)
  const getForcedEdges = (
    edges: TEdge[],
    needed: number,
    constraints: PairConstraint[],
  ): Map<TEdge, EdgeValue> | null => {
    let solutions = 0;
    const lineCounts = new Map<TEdge, number>(edges.map((edge) => [edge, 0]));
    for (let bits = 0; bits < 1 << edges.length; bits++) {
      const hasLine = (edge: TEdge) => (bits & (1 << edges.indexOf(edge))) !== 0;
      if (edges.filter(hasLine).length !== needed) {
        continue;
      }
      if (!constraints.every((c) => c.counts.includes(c.edges.filter(hasLine).length))) {
        continue;
      }
      solutions++;
      edges.forEach((edge) => hasLine(edge) && lineCounts.set(edge, lineCounts.get(edge)! + 1));
    }
    if (!solutions) {
      return null;
    }
    const forced = new Map<TEdge, EdgeValue>();
    for (const [edge, count] of lineCounts) {
      if (count === 0) {
        forced.set(edge, 'x');
      } else if (count === solutions) {
        forced.set(edge, 'line');
      }
    }
    return forced;
  };

  // Each deduction applies once and returns whether it found something new
  const deductions: (() => boolean)[] = [
    // A numbered cell with all its lines (or all its X's)
    () => {
      for (const [face, value] of faceValues) {
        const lines = face.edges.filter((edge) => getEdgeValue(edge) === 'line');
        const xs = face.edges.filter((edge) => getEdgeValue(edge) === 'x');
        const unknown = face.edges.filter((edge) => getEdgeValue(edge) === null);
        if (!unknown.length) {
          continue;
        }
        const premises = [...lines, ...xs].map((edge) => edgeFacts.get(edge)!);
        if (lines.length === value) {
          const step = addStep(
            value === 0 ?
              `${capitalize(namer.cell(face))} is a 0, so none of its edges can have lines.`
            : `${capitalize(namer.cell(face))} already has its ${linesPhrase(value)}, so ${namer.ownEdges(unknown, face, 'its')} can't have lines.`,
            premises,
          );
          unknown.forEach((edge) => addEdgeFact(edge, 'x', premises, step));
          return true;
        }
        if (lines.length + unknown.length === value) {
          const step = addStep(
            `${capitalize(namer.cell(face))} needs ${linesPhrase(value)}${xs.length ? ` and ${namer.ownEdges(xs, face, 'its')} ${xs.length === 1 ? 'has an X' : "have X's"}` : ''}, so ${namer.ownEdges(unknown, face, 'its')} must have lines.`,
            premises,
          );
          unknown.forEach((edge) => addEdgeFact(edge, 'line', premises, step));
          return true;
        }
      }
      return false;
    },

    // A corner (dot) of the loop: two lines can't be joined by a third, and a line can't end
    () => {
      for (const vertex of relevantVertices) {
        const lines = vertex.edges.filter((edge) => getEdgeValue(edge) === 'line');
        const xs = vertex.edges.filter((edge) => getEdgeValue(edge) === 'x');
        const unknown = vertex.edges.filter((edge) => getEdgeValue(edge) === null);
        if (!unknown.length) {
          continue;
        }
        if (lines.length === 2) {
          const premises = lines.map((edge) => edgeFacts.get(edge)!);
          const step = addStep(
            `${capitalize(namer.edges(lines))} already meet at ${namer.corner(vertex)} and the loop can't branch, so ${namer.edges(unknown)} can't have lines.`,
            premises,
          );
          unknown.forEach((edge) => addEdgeFact(edge, 'x', premises, step));
          return true;
        }
        if (unknown.length === 1 && lines.length === 1) {
          const premises = [...lines, ...xs].map((edge) => edgeFacts.get(edge)!);
          const step = addStep(
            `The line on ${namer.edge(lines[0])} has to continue past ${namer.corner(vertex)}, and ${namer.edge(unknown[0])} is the only way it can go, so it has a line.`,
            premises,
          );
          addEdgeFact(unknown[0], 'line', premises, step);
          return true;
        }
        if (unknown.length === 1 && lines.length === 0 && xs.length) {
          const premises = xs.map((edge) => edgeFacts.get(edge)!);
          const step = addStep(
            `Every other edge at ${namer.corner(vertex)} has an X, so a line on ${namer.edge(unknown[0])} would dead-end there. It can't have a line.`,
            premises,
          );
          addEdgeFact(unknown[0], 'x', premises, step);
          return true;
        }
      }
      return false;
    },

    // Colours to edges: matching colours have no line between them, different colours do
    () => {
      for (const edge of relevantEdges) {
        if (getEdgeValue(edge) !== null) {
          continue;
        }
        const relation = findColourRelation(edge.forwardFace, edge.reversedFace);
        if (relation) {
          const premises = relation.path.map((link) => link.fact);
          const step = addStep(
            `${capitalize(describeColourPath(edge.forwardFace, edge.reversedFace, relation))}, so ${namer.edge(edge)} ${relation.same ? "can't have a line" : 'must have a line'}.`,
            premises,
          );
          addEdgeFact(edge, relation.same ? 'x' : 'line', premises, step);
          return true;
        }
      }
      return false;
    },

    // Sectors: a constraint on the two edges of a cell at one corner
    () => {
      for (const [sector, id] of sectorFacts) {
        const allowed = (facts[id] as { allowed: number[] }).allowed;
        const edges = [sector.edge, sector.next.edge];
        const values = edges.map(getEdgeValue);
        const knownIndex = values.findIndex((value) => value !== null);
        if (knownIndex < 0 || values.every((value) => value !== null)) {
          continue;
        }
        const knownLines = values[knownIndex] === 'line' ? 1 : 0;
        const possible = (['line', 'x'] as EdgeValue[]).filter((value) =>
          allowed.includes(knownLines + (value === 'line' ? 1 : 0)),
        );
        if (possible.length === 1) {
          const known = edges[knownIndex];
          const unknown = edges[1 - knownIndex];
          const premises = [id, edgeFacts.get(known)!];
          const step = addStep(
            `Of ${namer.sectorEdges(sector)}, ${sectorAllowedPhrase(allowed)}. ${capitalize(namer.edge(known, sector.face))} ${knownLines ? 'has a line' : "doesn't"}, so ${namer.edge(unknown, sector.face)} ${possible[0] === 'line' ? 'must have a line' : "can't have a line"}.`,
            premises,
          );
          addEdgeFact(unknown, possible[0], premises, step);
          return true;
        }
      }
      return false;
    },

    // A numbered cell whose undecided edges are tied together in pairs (by colours, corners or sectors): try every
    // way of giving it its number of lines, using as few of those pairings as needed
    () => {
      for (const [face, value] of faceValues) {
        const lines = face.edges.filter((edge) => getEdgeValue(edge) === 'line');
        const xs = face.edges.filter((edge) => getEdgeValue(edge) === 'x');
        const unknown = face.edges.filter((edge) => getEdgeValue(edge) === null);
        if (unknown.length < 2) {
          continue;
        }
        const needed = value - lines.length;
        const name = namer.cell(face);

        const constraints = getPairConstraints(face, unknown);
        if (!constraints.length) {
          continue;
        }

        // Smallest set of constraints that forces some edges
        for (let size = 1; size <= Math.min(3, constraints.length); size++) {
          for (const subset of getSubsets(constraints, size)) {
            const forced = getForcedEdges(unknown, needed, subset);
            if (!forced || !forced.size) {
              continue;
            }

            const premises = [
              ...[...lines, ...xs].map((edge) => edgeFacts.get(edge)!),
              ...subset.flatMap((constraint) => constraint.premises),
            ];
            const forcedLines = [...forced].filter(([, v]) => v === 'line').map(([edge]) => edge);
            const forcedXs = [...forced].filter(([, v]) => v === 'x').map(([edge]) => edge);

            const countText =
              lines.length ?
                `${capitalize(name)} needs ${linesPhrase(value)} and already has ${numberWord(lines.length)}`
              : `${capitalize(name)} needs ${linesPhrase(value)}`;
            const results = [
              ...(forcedLines.length ?
                [`${namer.edges(forcedLines, face)} must have ${forcedLines.length === 1 ? 'a line' : 'lines'}`]
              : []),
              ...(forcedXs.length ?
                [`${namer.edges(forcedXs, face)} can't have ${forcedXs.length === 1 ? 'a line' : 'lines'}`]
              : []),
            ];
            const onlyLine =
              value === 1 && !lines.length && subset.length === 1 && subset[0].counts.join() === '1' ?
                `That is the only line ${name} can have, so ${joinList(results)}.`
              : `${countText}, so ${joinList(results)}.`;

            const step = addStep(
              `${subset.map((constraint) => capitalize(constraint.text)).join(' ')} ${onlyLine}`,
              premises,
            );
            forced.forEach((v, edge) => addEdgeFact(edge, v, premises, step));
            return true;
          }
        }
      }
      return false;
    },
    // A numbered cell, case by case: each way of giving it its lines either breaks the loop at one of its corners (three
    // lines meeting, or a line ending), or not; whatever all the remaining ways agree on follows
    () => {
      for (const [face, value] of faceValues) {
        const lines = face.edges.filter((edge) => getEdgeValue(edge) === 'line');
        const unknown = face.edges.filter((edge) => getEdgeValue(edge) === null);
        const needed = value - lines.length;
        if (unknown.length < 2 || needed <= 0 || needed >= unknown.length || unknown.length > 8) {
          continue;
        }

        type Case = { lineEdges: TEdge[]; failure: string | null; implied: Map<TEdge, EdgeValue> };
        const cases: Case[] = [];
        for (let bits = 0; bits < 1 << unknown.length; bits++) {
          const lineEdges = unknown.filter((_edge, i) => (bits & (1 << i)) !== 0);
          if (lineEdges.length !== needed) {
            continue;
          }
          const caseValue = (edge: TEdge): EdgeValue | null =>
            unknown.includes(edge) ?
              lineEdges.includes(edge) ?
                'line'
              : 'x'
            : getEdgeValue(edge);

          let failure: string | null = null;
          const implied = new Map<TEdge, EdgeValue>();
          for (const vertex of face.vertices) {
            const vertexLines = vertex.edges.filter((edge) => caseValue(edge) === 'line');
            const open = vertex.edges.filter((edge) => caseValue(edge) === null);
            if (vertexLines.length > 2) {
              failure = `three lines would meet at ${namer.ownCorner(vertex, face, 'its')}`;
              break;
            }
            if (vertexLines.length === 1 && !open.length) {
              failure = `a line would dead-end at ${namer.ownCorner(vertex, face, 'its')}`;
              break;
            }
            if (vertexLines.length === 2) {
              open.forEach((edge) => implied.set(edge, 'x'));
            } else if (vertexLines.length === 1 && open.length === 1) {
              implied.set(open[0], 'line');
            }
          }
          cases.push({ lineEdges, failure, implied });
        }

        const remaining = cases.filter((c) => !c.failure);
        if (!remaining.length || remaining.length === cases.length) {
          continue;
        }

        // What every remaining case agrees on (the cell's own edges, and edges its corners force)
        const forced = new Map<TEdge, EdgeValue>();
        const candidates = new Set([...unknown, ...remaining.flatMap((c) => [...c.implied.keys()])]);
        for (const edge of candidates) {
          const values = remaining.map((c) =>
            unknown.includes(edge) ?
              c.lineEdges.includes(edge) ?
                'line'
              : 'x'
            : (c.implied.get(edge) ?? null),
          );
          if (values[0] !== null && values.every((v) => v === values[0]) && getEdgeValue(edge) === null) {
            forced.set(edge, values[0]);
          }
        }
        if (!forced.size) {
          continue;
        }

        const name = namer.cell(face);
        // Describe each case by the edges it leaves out, or by the ones it uses, whichever is shorter
        const byMissing = unknown.length - needed < needed;
        const caseEdges = (c: Case) =>
          byMissing ? unknown.filter((edge) => !c.lineEdges.includes(edge)) : c.lineEdges;
        const describeCase = (c: Case): string =>
          `${byMissing ? 'without' : 'only'} ${namer.ownEdges(caseEdges(c), face, 'its')}`;
        // Several cases at once: "using only its top and bottom, or right and left edges"
        const describeCases = (group: Case[]): string => {
          if (group.length === 1) {
            return describeCase(group[0]);
          }
          const directions = group.map((c) =>
            namer
              .ownEdges(caseEdges(c), face, '')
              .trim()
              .replace(/ edges?$/, ''),
          );
          return `${byMissing ? 'without' : 'using only'} its ${joinList(directions, 'or')} ${caseEdges(group[0]).length === 1 ? 'edge' : 'edges'}`;
        };
        const premises = face.vertices.flatMap((vertex) =>
          vertex.edges.filter((edge) => getEdgeValue(edge) !== null).map((edge) => edgeFacts.get(edge)!),
        );
        premises.push(...face.edges.filter((edge) => getEdgeValue(edge) !== null).map((edge) => edgeFacts.get(edge)!));

        const failed = cases.filter((c) => c.failure);
        const intro =
          !lines.length && unknown.length === face.edges.length ?
            `${capitalize(name)} needs ${numberWord(needed)} of its ${numberWord(unknown.length)} edges.`
          : `${capitalize(name)} needs ${linesPhrase(needed)}${lines.length ? ' more' : ''} from its ${namer.ownEdges(unknown, face, '').trim()}.`;
        // Cases that fail the same way are described together
        const failureGroups = new Map<string, Case[]>();
        for (const c of failed) {
          failureGroups.set(c.failure!, [...(failureGroups.get(c.failure!) ?? []), c]);
        }
        const caseFailures = [...failureGroups]
          .map(([failure, group]) => `${capitalize(describeCases(group))}, ${failure}.`)
          .join(' ');
        const left =
          remaining.length === 1 ?
            `That leaves ${describeCase(remaining[0])}`
          : `Either way that's left (${remaining.map(describeCase).join(', or ')})`;

        const uniquePremises = [...new Set(premises)];
        const step = addStep((used) => {
          // Only mention the results that the rest of the explanation uses
          const mentioned = [...forced].filter(([edge]) => used.has(edgeFacts.get(edge)!));
          const shown = mentioned.length ? mentioned : [...forced];
          const shownLines = shown.filter(([, v]) => v === 'line').map(([edge]) => edge);
          const shownXs = shown.filter(([, v]) => v === 'x').map(([edge]) => edge);
          const results = [
            ...(shownLines.length ?
              [`${namer.ownEdges(shownLines, face, 'its')} must have ${shownLines.length === 1 ? 'a line' : 'lines'}`]
            : []),
            ...(shownXs.length ?
              [`${namer.ownEdges(shownXs, face, 'its')} can't have ${shownXs.length === 1 ? 'a line' : 'lines'}`]
            : []),
          ];
          return `${intro} ${caseFailures} ${left}, ${joinList(results)}.`;
        }, uniquePremises);
        forced.forEach((v, edge) => addEdgeFact(edge, v, uniquePremises, step));
        return true;
      }
      return false;
    },

    // A line that would close a loop early
    () => {
      for (const edge of relevantEdges) {
        if (getEdgeValue(edge) !== null) {
          continue;
        }
        // Path of known lines from one end of the edge to the other
        const previous = new Map<TVertex, TEdge | null>([[edge.start, null]]);
        const queue = [edge.start];
        while (queue.length && !previous.has(edge.end)) {
          const vertex = queue.shift()!;
          for (const next of vertex.edges) {
            if (getEdgeValue(next) !== 'line') {
              continue;
            }
            const other = next.getOtherVertex(vertex);
            if (!previous.has(other)) {
              previous.set(other, next);
              queue.push(other);
            }
          }
        }
        if (previous.has(edge.end)) {
          const path: TEdge[] = [];
          let vertex = edge.end;
          while (previous.get(vertex)) {
            const pathEdge = previous.get(vertex)!;
            path.push(pathEdge);
            vertex = pathEdge.getOtherVertex(vertex);
          }
          const premises = path.map((pathEdge) => edgeFacts.get(pathEdge)!);
          const step = addStep(
            `A line on ${namer.edge(edge)} would join up the lines on ${namer.edges(path)} into a small closed loop. There must be just one loop, so it can't have a line.`,
            premises,
          );
          addEdgeFact(edge, 'x', premises, step);
          return true;
        }
      }
      return false;
    },
  ];

  // A rule the current facts break, if any (only possible while following an assumption)
  const findBrokenRule = (includeColours = false): { text: string; premises: number[] } | null => {
    if (broken) {
      return broken;
    }
    const factsOf = (edges: TEdge[]) => edges.map((edge) => edgeFacts.get(edge)!);

    for (const [face, value] of faceValues) {
      const lines = face.edges.filter((edge) => getEdgeValue(edge) === 'line');
      const xs = face.edges.filter((edge) => getEdgeValue(edge) === 'x');
      if (lines.length > value) {
        return { text: `${namer.cell(face)} would have ${linesPhrase(lines.length)}`, premises: factsOf(lines) };
      }
      if (face.edges.length - xs.length < value) {
        return {
          text: `${namer.cell(face)} could have at most ${linesPhrase(face.edges.length - xs.length)}`,
          premises: factsOf(xs),
        };
      }

      // Its undecided edges tied together in pairs so that no way of giving it its number is left
      const unknown = face.edges.filter((edge) => getEdgeValue(edge) === null);
      if (unknown.length >= 2) {
        const constraints = getPairConstraints(face, unknown);
        for (let size = 1; size <= Math.min(2, constraints.length); size++) {
          const subset = getSubsets(constraints, size).find(
            (candidate) => getForcedEdges(unknown, value - lines.length, candidate) === null,
          );
          if (subset) {
            const pairTexts = subset.map((constraint) => {
              const edges = namer.ownEdges(constraint.edges, face, `${namer.cell(face)}'s`);
              const counts = constraint.counts.join();
              return (
                counts === '0,2' ? `${edges} would either both have lines or neither would`
                : counts === '1' ? `exactly one of ${edges} would have a line`
                : `of ${edges}, ${sectorAllowedPhrase(constraint.counts)}`
              );
            });
            return {
              text: `${joinList(pairTexts)}, so ${namer.cell(face)} couldn't have exactly ${linesPhrase(value)}`,
              premises: [...factsOf([...lines, ...xs]), ...subset.flatMap((constraint) => constraint.premises)],
            };
          }
        }
      }
    }

    for (const vertex of relevantVertices) {
      const lines = vertex.edges.filter((edge) => getEdgeValue(edge) === 'line');
      const xs = vertex.edges.filter((edge) => getEdgeValue(edge) === 'x');
      if (lines.length > 2) {
        return { text: `three lines would meet at ${namer.corner(vertex)}`, premises: factsOf(lines.slice(0, 3)) };
      }
      if (lines.length === 1 && xs.length === vertex.edges.length - 1) {
        return {
          text: `the line on ${namer.edge(lines[0])} would dead-end at ${namer.corner(vertex)}`,
          premises: factsOf([...lines, ...xs]),
        };
      }
    }

    for (const [sector, id] of sectorFacts) {
      const values = [sector.edge, sector.next.edge].map(getEdgeValue);
      if (values.every((value) => value !== null)) {
        const count = values.filter((value) => value === 'line').length;
        const allowed = (facts[id] as { allowed: number[] }).allowed;
        if (!allowed.includes(count)) {
          return {
            text: `of ${namer.sectorEdges(sector)}, ${
              count === 1 ? 'one'
              : count === 2 ? 'both'
              : 'neither'
            } would have a line, but ${sectorAllowedPhrase(allowed)}`,
            premises: [id, ...factsOf([sector.edge, sector.next.edge])],
          };
        }
      }
    }

    // Lines closing a loop (which can't be the whole solution while other edges are undecided)
    const lineEdges = [...edgeFacts.keys()].filter((edge) => getEdgeValue(edge) === 'line');
    for (const edge of lineEdges) {
      const previous = new Map<TVertex, TEdge | null>([[edge.start, null]]);
      const queue = [edge.start];
      while (queue.length && !previous.has(edge.end)) {
        const vertex = queue.shift()!;
        for (const next of vertex.edges) {
          const other = next.getOtherVertex(vertex);
          if (next !== edge && getEdgeValue(next) === 'line' && !previous.has(other)) {
            previous.set(other, next);
            queue.push(other);
          }
        }
      }
      if (previous.has(edge.end)) {
        const loop = [edge];
        let vertex = edge.end;
        while (previous.get(vertex)) {
          const loopEdge = previous.get(vertex)!;
          loop.push(loopEdge);
          vertex = loopEdge.getOtherVertex(vertex);
        }
        return { text: `the lines on ${namer.edges(loop)} would close a small separate loop`, premises: factsOf(loop) };
      }
    }

    // Colours that don't add up: two cells that would have to be both the same colour and different colours (only once
    // nothing else follows, since a rule about lines is easier to see)
    if (includeColours) {
      for (let i = 0; i < colourLinks.length; i++) {
        const link = colourLinks[i];
        colourLinks.splice(i, 1);
        const other = findColourRelation(link.a, link.b);
        colourLinks.splice(i, 0, link);
        if (other && other.same !== link.same) {
          return {
            text: `${namer.cell(link.a)} and ${namer.cell(link.b)} would need to be both the same colour and different colours`,
            premises: [link.fact, ...other.path.map((otherLink) => otherLink.fact)],
          };
        }
      }
    }

    return null;
  };

  /**
   * Explains a conclusion the deductions can't reach directly, by contradiction: assume the opposite, follow the same
   * deductions until a rule breaks, then undo the assumption and record the conclusion (with the steps that led to the
   * broken rule). Returns the explanation, if it found one (the caller records the conclusion).
   */
  type Claim = { kind: 'edge'; edge: TEdge; value: EdgeValue } | { kind: 'colour'; a: Cell; b: Cell; same: boolean };
  const explainByContradiction = (claim: Claim): { text: string; premises: number[] } | null => {
    const snapshot = { facts: facts.length, steps: steps.length, colourLinks: colourLinks.length };

    // Assume the opposite
    if (claim.kind === 'edge') {
      addEdgeFact(claim.edge, claim.value === 'line' ? 'x' : 'line', [], null);
    } else {
      const id =
        facts.push({ kind: 'colour', a: claim.a, b: claim.b, same: !claim.same, premises: [], step: null }) - 1;
      colourLinks.push({ a: claim.a, b: claim.b, same: !claim.same, fact: id });
    }
    let found = findBrokenRule();
    for (let iteration = 0; iteration < 200 && !found; iteration++) {
      if (!deductions.some((deduction) => deduction())) {
        found = findBrokenRule(true);
        break;
      }
      found = findBrokenRule();
    }

    let text: string | null = null;
    const basePremises = new Set<number>();
    if (found) {
      // The steps (under the assumption) that the broken rule depends on, and the earlier facts they used
      const usedSteps = new Set<number>();
      const usedFacts = new Set<number>();
      const visit = (factId: number) => {
        if (usedFacts.has(factId)) {
          return;
        }
        usedFacts.add(factId);
        if (factId < snapshot.facts) {
          basePremises.add(factId);
          return;
        }
        const fact = facts[factId];
        if (fact.step !== null && !usedSteps.has(fact.step)) {
          usedSteps.add(fact.step);
          steps[fact.step].premises.forEach(visit);
        }
        fact.premises.forEach(visit);
      };
      found.premises.forEach(visit);

      // Each step briefly, by what it leads to (the reasons are the same few rules as everywhere else), and then the
      // rule that breaks
      const consequences: { value: EdgeValue; edges: TEdge[] }[] = [];
      for (const step of [...usedSteps].sort((a, b) => a - b)) {
        const produced = facts.filter(
          (fact, id) => id >= snapshot.facts && fact.step === step && usedFacts.has(id) && fact.kind === 'edge',
        ) as { edge: TEdge; value: EdgeValue }[];
        for (const value of ['line', 'x'] as EdgeValue[]) {
          const edges = produced.filter((fact) => fact.value === value).map((fact) => fact.edge);
          if (edges.length) {
            // Merge with the previous consequence if it's the same kind
            const last = consequences[consequences.length - 1];
            if (last && last.value === value) {
              last.edges.push(...edges);
            } else {
              consequences.push({ value, edges });
            }
          }
        }
      }
      const consequenceTexts = consequences.map(({ value, edges }) =>
        value === 'line' ?
          `${namer.edges(edges)} would ${edges.length === 1 ? 'have a line' : 'have lines'}`
        : `${namer.edges(edges)} couldn't ${edges.length === 1 ? 'have a line' : 'have lines'}`,
      );
      const assumption =
        claim.kind === 'edge' ?
          `If ${namer.edge(claim.edge)} ${claim.value === 'line' ? 'had no line' : 'had a line'}`
        : `If ${namer.cell(claim.a)} and ${namer.cell(claim.b)} were ${claim.same ? 'different colours' : 'the same colour'}`;
      const result =
        claim.kind === 'edge' ?
          `So it ${claim.value === 'line' ? 'must have a line' : "can't have a line"}.`
        : `So they're ${claim.same ? 'the same colour' : 'different colours'}.`;
      text = `${assumption}, ${joinList([...consequenceTexts, found.text])}. ${result}`;
    }

    // Undo the assumption and everything that followed from it
    facts.length = snapshot.facts;
    steps.length = snapshot.steps;
    colourLinks.length = snapshot.colourLinks;
    for (const map of [edgeFacts, sectorFacts] as Map<unknown, number>[]) {
      for (const [key, id] of map) {
        if (id >= snapshot.facts) {
          map.delete(key);
        }
      }
    }
    contradiction = false;
    broken = null;

    return text ? { text: text, premises: [...basePremises] } : null;
  };

  const runDeductions = () => {
    for (let iteration = 0; iteration < 200 && !contradiction && !allTargetsReached(); iteration++) {
      if (!deductions.some((deduction) => deduction())) {
        break;
      }
    }
  };
  runDeductions();

  // Conclusions the deductions don't reach directly: explain the one with the shortest proof by contradiction, then
  // continue from there (often the rest then follow directly)
  for (let round = 0; round < 20 && !contradiction && !allTargetsReached(); round++) {
    const claims: Claim[] = [
      ...[...newLineEdges, ...newXEdges]
        .filter((edge) => getEdgeValue(edge) === null)
        .map((edge): Claim => ({ kind: 'edge', edge, value: newLineEdges.includes(edge) ? 'line' : 'x' })),
      ...newColourRelations
        .filter((relation) => !findColourRelation(relation.a, relation.b))
        .map((relation): Claim => ({ kind: 'colour', ...relation })),
    ];
    let best: { claim: Claim; text: string; premises: number[] } | null = null;
    for (const claim of claims) {
      const proof = explainByContradiction(claim);
      if (proof && (!best || proof.text.length < best.text.length)) {
        best = { claim, ...proof };
      }
    }
    if (!best) {
      break;
    }
    const step = addStep(best.text, best.premises);
    if (best.claim.kind === 'edge') {
      addEdgeFact(best.claim.edge, best.claim.value, best.premises, step);
    } else {
      const { a, b, same } = best.claim;
      const id = facts.push({ kind: 'colour', a, b, same, premises: best.premises, step }) - 1;
      colourLinks.push({ a, b, same, fact: id });
    }
    runDeductions();
  }

  /*
   * Keep only the steps the conclusions depend on
   */
  const targetFacts: number[] = [];
  const missingConclusions: string[] = [];

  for (const edge of [...newLineEdges, ...newXEdges]) {
    const value = newLineEdges.includes(edge) ? 'line' : 'x';
    if (!contradiction && getEdgeValue(edge) === value) {
      targetFacts.push(edgeFacts.get(edge)!);
    } else {
      missingConclusions.push(namer.edge(edge));
    }
  }
  const colourSteps: number[] = [];
  for (const relation of newColourRelations) {
    const found = contradiction ? null : findColourRelation(relation.a, relation.b);
    if (found && found.same === relation.same) {
      const premises = found.path.map((link) => link.fact);
      targetFacts.push(...premises);
      // (Unless it was shown directly, e.g. by contradiction)
      if (
        found.path.length > 1 ||
        facts[found.path[0].fact].kind !== 'colour' ||
        facts[found.path[0].fact].step === null
      ) {
        colourSteps.push(addStep(`So ${describeColourPath(relation.a, relation.b, found)}.`, premises));
      }
    } else {
      missingConclusions.push(describeColourRelation(relation.a, relation.b, relation.same));
    }
  }
  for (const sector of newSectors) {
    if (!contradiction && sectorTargetReached(sector)) {
      targetFacts.push(edgeFacts.get(sector.edge)!, edgeFacts.get(sector.next.edge)!);
    } else {
      missingConclusions.push(`the constraint on ${namer.sectorEdges(sector)}`);
    }
  }

  const usedSteps = new Set<number>(colourSteps);
  const usedFacts = new Set<number>();
  const visit = (factId: number) => {
    usedFacts.add(factId);
    const fact = facts[factId];
    if (fact.step !== null && !usedSteps.has(fact.step)) {
      usedSteps.add(fact.step);
      steps[fact.step].premises.forEach(visit);
    }
    fact.premises.forEach(visit);
  };
  targetFacts.forEach(visit);
  colourSteps.forEach((step) => steps[step].premises.forEach(visit));

  const reasoning = [...usedSteps]
    .sort((a, b) => a - b)
    .map((step) => {
      const text = steps[step].text;
      return typeof text === 'string' ? text : text(usedFacts);
    });

  const usesColours =
    inputColourRelations.length > 0 ||
    newColourRelations.length > 0 ||
    reasoning.some((text) => text.includes('colour'));
  if (usesColours && reasoning.length) {
    reasoning.unshift(
      'Cells inside the loop are one colour and cells outside it are the other, so a line separates cells of different colours.',
    );
  }

  const complete = missingConclusions.length === 0;
  if (!complete) {
    if (annotation.rule.highlander) {
      reasoning.push(
        `This uses the fact that the puzzle has only one solution: otherwise this area could be finished in two different ways, giving more than one solution. That decides ${joinList(missingConclusions)}.`,
      );
    } else {
      reasoning.push(`(No short explanation found for ${joinList(missingConclusions)}.)`);
    }
  }

  return { given, conclusions, reasoning, complete };
};

// The explanation as plain text (e.g. for screen readers)
export const patternExplanationToText = (explanation: PatternExplanation): string =>
  [
    explanation.given.length ? `Given: ${explanation.given.join(' ')}` : '',
    explanation.conclusions.length ? `Solution: ${explanation.conclusions.join(' ')}` : '',
    explanation.reasoning.length ? `Why: ${explanation.reasoning.join(' ')}` : '',
  ]
    .filter((text) => text)
    .join(' ');
