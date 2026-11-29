import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

// BD Code's wordmark as the brand kit draws it (wordmark/wordmark-dark.svg): six stroked paths
// in a 92:20 box. The kit's rules forbid editing the paths or the stroke.
const STROKE_PROPS = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

export function M3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 92 / 20;
  return (
    <Svg
      // oxlint-disable-next-line t3code/no-untranslated-copy -- the wordmark's own name; a brand mark is never translated
      accessibilityLabel="bd code"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="-2 2 92 20"
    >
      <ThemedPath
        {...STROKE_PROPS}
        d="M0 4v16M0 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0"
        color={props.color}
        colorClassName={props.colorClassName}
      />
      <ThemedPath
        {...STROKE_PROPS}
        d="M24 4v16M24 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0"
        color={props.color}
        colorClassName={props.colorClassName}
      />
      <ThemedPath
        {...STROKE_PROPS}
        d="M44.2 11.2A5 5 0 1 0 44.2 18.8"
        color={props.color}
        colorClassName={props.colorClassName}
      />
      <ThemedPath
        {...STROKE_PROPS}
        d="M50 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0"
        color={props.color}
        colorClassName={props.colorClassName}
      />
      <ThemedPath
        {...STROKE_PROPS}
        d="M74 4v16M74 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0"
        color={props.color}
        colorClassName={props.colorClassName}
      />
      <ThemedPath
        {...STROKE_PROPS}
        d="M78 15h10a5 5 0 1 0 -1.17 3.21"
        color={props.color}
        colorClassName={props.colorClassName}
      />
    </Svg>
  );
}
