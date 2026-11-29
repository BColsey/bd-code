import type { SVGProps } from "react";

// BD Code's wordmark as the brand kit draws it (wordmark/wordmark-dark.svg): six stroked paths
// in a 92:20 box. The kit's rules forbid editing the paths or the stroke.
export function M3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="-2 2 92 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M0 4v16M0 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0" />
      <path d="M24 4v16M24 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0" />
      <path d="M44.2 11.2A5 5 0 1 0 44.2 18.8" />
      <path d="M50 15a5 5 0 1 0 10 0a5 5 0 1 0 -10 0" />
      <path d="M74 4v16M74 15a5 5 0 1 0 -10 0a5 5 0 1 0 10 0" />
      <path d="M78 15h10a5 5 0 1 0 -1.17 3.21" />
    </svg>
  );
}
