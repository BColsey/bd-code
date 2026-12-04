import type { LiveActivityLayout } from "expo-widgets";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@expo/ui/swift-ui", () => ({
  HStack: "HStack",
  Image: "Image",
  Spacer: "Spacer",
  Text: "Text",
  VStack: "VStack",
  ZStack: "ZStack",
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => {
  const modifier = (value: unknown) => value;
  return {
    accessibilityElement: modifier,
    accessibilityLabel: modifier,
    activityBackgroundTint: modifier,
    font: modifier,
    foregroundStyle: modifier,
    frame: modifier,
    layoutPriority: modifier,
    lineLimit: modifier,
    minimumScaleFactor: modifier,
    padding: modifier,
    resizable: modifier,
    widgetURL: modifier,
    containerBackground: modifier,
  };
});

// Hand back the layout function so the test can render it with a chosen environment.
vi.mock("expo-widgets", () => ({
  createLiveActivity: (_name: string, layout: unknown) => layout,
  createWidget: (_name: string, layout: unknown) => layout,
}));

import AgentActivity, {
  type AgentActivityProps,
  type AgentActivityRowProps,
} from "./AgentActivity";
import AgentActivityWidget from "./AgentActivityWidget";

const render = AgentActivity as unknown as (
  props: AgentActivityProps,
  environment: unknown,
) => LiveActivityLayout;
const renderWidget = AgentActivityWidget as unknown as (
  props: Partial<AgentActivityProps>,
  environment: unknown,
) => unknown;

function row(overrides: Partial<AgentActivityRowProps>): AgentActivityRowProps {
  return {
    environmentId: "env-1",
    threadId: "thread-1",
    projectTitle: "Project",
    threadTitle: "Thread",
    modelTitle: "Model",
    phase: "running",
    status: "Working",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deepLink: "/threads/env-1/thread-1",
    ...overrides,
  };
}

describe("AgentActivity", () => {
  it("drops the agent count from the expanded Dynamic Island once the activity is stale", () => {
    const layout = render(
      {
        title: "Agents",
        subtitle: "",
        activeCount: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        activities: [row({}), row({ threadId: "thread-2", phase: "starting" })],
      },
      {
        colorScheme: "dark",
        isLuminanceReduced: false,
        isLiquidGlassAvailable: false,
        isStale: true,
        widgetRenderingMode: "fullColor",
      },
    );
    const expandedLeading = JSON.stringify(layout.expandedLeading);
    expect(expandedLeading).not.toContain('"children":"2"');
    expect(expandedLeading).toContain('"children":"Out of date"');
  });

  // The extension evaluates a layout without module scope, so the scheme arrives as a prop.
  it("taps through to a thread on the link prefix the app sends, and nowhere without one", () => {
    const props: AgentActivityProps = {
      title: "Agents",
      subtitle: "",
      activeCount: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      activities: [row({})],
    };
    const environment = {
      colorScheme: "dark",
      isLuminanceReduced: false,
      isLiquidGlassAvailable: false,
      isStale: false,
      widgetRenderingMode: "fullColor",
    };
    const without = JSON.stringify(render(props, environment));
    expect(without).not.toContain("://threads/");

    const withPrefix = JSON.stringify(
      render({ ...props, appLinkPrefix: "bdcode://" }, environment),
    );
    expect(withPrefix).toContain('"bdcode://threads/env-1/thread-1"');

    // A protocol-relative or absolute destination from the relay is never a tap target.
    for (const deepLink of ["//evil.example/thread", "https://evil.example/thread"]) {
      const layout = JSON.stringify(
        render(
          { ...props, appLinkPrefix: "bdcode://", activities: [row({ deepLink })] },
          environment,
        ),
      );
      expect(layout).not.toContain("bdcode://");
    }
  });
});

describe("AgentActivityWidget", () => {
  it("taps through to its first row on the link prefix the app sends, and nowhere without one", () => {
    const props: AgentActivityProps = {
      title: "Agents",
      subtitle: "",
      activeCount: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      activities: [row({})],
    };
    const environment = { widgetFamily: "systemSmall", widgetRenderingMode: "fullColor" };
    expect(JSON.stringify(renderWidget(props, environment))).not.toContain("://threads/");
    expect(
      JSON.stringify(renderWidget({ ...props, appLinkPrefix: "bdcode-dev://" }, environment)),
    ).toContain('"bdcode-dev://threads/env-1/thread-1"');
  });
});
