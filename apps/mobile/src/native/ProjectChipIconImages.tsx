import type { ProjectIconColor } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { useRef, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import Svg, { Rect, Text } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { lucideIconByName } from "../lib/lucideIconByName";
import { countGlyphs, projectIconColorClassNames, type ProjectChipGlyph } from "../lib/projectIcon";

const TILE_SIZE = 48;

interface PendingTile {
  readonly key: string;
  readonly glyph: ReturnType<typeof decodeGlyphKey>;
  readonly promise: Promise<string>;
  readonly resolve: (uri: string) => void;
  readonly reject: () => void;
}

const tiles = new Map<string, PendingTile>();
let pendingTiles: ReadonlyArray<PendingTile> = [];
const listeners = new Set<() => void>();

export function projectGlyphKey(glyph: ProjectChipGlyph): string {
  switch (glyph.kind) {
    case "emoji":
      return JSON.stringify([glyph.kind, glyph.emoji]);
    case "monogram":
      return JSON.stringify([glyph.kind, glyph.text, glyph.color]);
    case "lucide":
      return JSON.stringify([glyph.kind, glyph.name, glyph.color]);
  }
}

function decodeGlyphKey(key: string) {
  const [kind, value, color] = JSON.parse(key) as
    | ["emoji", string]
    | ["monogram" | "lucide", string, ProjectIconColor];
  switch (kind) {
    case "emoji":
      return { kind, emoji: value } as const;
    case "monogram":
      return { kind, text: value, color } as const;
    case "lucide": {
      const icon = lucideIconByName(value);
      if (!icon) throw new Error(`Unknown Lucide project icon: ${value}`);
      return { kind, icon, color } as const;
    }
  }
}

function rasterize(key: string): Promise<string> {
  const existing = tiles.get(key);
  if (existing) return existing.promise;
  let resolve!: (uri: string) => void;
  let reject!: () => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  const tile = { key, glyph: decodeGlyphKey(key), promise, resolve, reject };
  tiles.set(key, tile);
  pendingTiles = [...pendingTiles, tile];
  queueMicrotask(notify);
  return promise;
}

function finish(tile: PendingTile, base64: string | undefined) {
  if (base64) {
    tile.resolve(`data:image/png;base64,${base64.replace(/\s/g, "")}`);
  } else {
    tile.reject();
  }
  pendingTiles = pendingTiles.filter((pending) => pending !== tile);
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

class ProjectGlyphRasterizeError extends Schema.TaggedError<ProjectGlyphRasterizeError>()(
  "ProjectGlyphRasterizeError",
  { key: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not rasterize the project glyph ${this.key}.`;
  }
}

export const projectGlyphImageAtom = Atom.family((key: string) =>
  Atom.make(
    Effect.tryPromise({
      try: () => rasterize(key),
      catch: (cause) => new ProjectGlyphRasterizeError({ key, cause }),
    }),
  ).pipe(Atom.keepAlive, Atom.withLabel(`mobile-project-glyph-image:${key}`)),
);

export function ProjectChipIconRasterizer() {
  const pending = useSyncExternalStore(subscribe, () => pendingTiles);
  return pending.map((tile) => <GlyphCapture key={tile.key} tile={tile} />);
}

function captureTile(svg: Svg, tile: PendingTile) {
  try {
    svg.toDataURL(
      (base64?: string) => finish(tile, base64),
      Platform.OS === "ios" ? { width: TILE_SIZE, height: TILE_SIZE } : undefined,
    );
  } catch {
    finish(tile, undefined);
  }
}

function GlyphCapture(props: { readonly tile: PendingTile }) {
  const { glyph } = props.tile;
  const started = useRef(false);
  const capture = (svg: Svg | null) => {
    if (!svg || started.current) return;
    started.current = true;
    requestAnimationFrame(() => captureTile(svg, props.tile));
  };
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: -TILE_SIZE * 4, top: 0, opacity: 0 }}
    >
      {glyph.kind === "lucide" ? (
        <LucideTile icon={glyph.icon} color={glyph.color} ref={capture} />
      ) : (
        <Svg ref={capture} width={TILE_SIZE} height={TILE_SIZE}>
          {glyph.kind === "emoji" ? (
            <Text
              x={TILE_SIZE / 2}
              y={TILE_SIZE * 0.8}
              textAnchor="middle"
              fontSize={TILE_SIZE * 0.8}
            >
              {glyph.emoji}
            </Text>
          ) : (
            <MonogramTile text={glyph.text} color={glyph.color} />
          )}
        </Svg>
      )}
    </View>
  );
}

function LucideTile({
  icon: Icon,
  color,
  ref,
}: {
  readonly icon: NonNullable<ReturnType<typeof lucideIconByName>>;
  readonly color: ProjectIconColor;
  readonly ref: (svg: Svg | null) => void;
}) {
  const foreground = useResolveClassNames(projectIconColorClassNames(color).text);
  return <Icon ref={ref} size={TILE_SIZE} color={String(foreground.color)} />;
}

function MonogramTile(props: { readonly text: string; readonly color: ProjectIconColor }) {
  const classNames = projectIconColorClassNames(props.color);
  const background = useResolveClassNames(classNames.background);
  const foreground = useResolveClassNames(`font-mono ${classNames.text}`);
  const fontSize = TILE_SIZE * (countGlyphs(props.text) === 1 ? 0.6 : 0.515625);
  return (
    <>
      <Rect
        width={TILE_SIZE}
        height={TILE_SIZE}
        rx={TILE_SIZE * 0.25}
        fill={String(background.backgroundColor)}
      />
      <Text
        x={TILE_SIZE / 2}
        y={TILE_SIZE / 2 + fontSize * 0.36}
        textAnchor="middle"
        fill={String(foreground.color)}
        fontFamily={typeof foreground.fontFamily === "string" ? foreground.fontFamily : undefined}
        fontWeight="700"
        fontSize={fontSize}
      >
        {props.text}
      </Text>
    </>
  );
}
