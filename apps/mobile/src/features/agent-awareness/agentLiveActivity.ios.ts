import AgentActivity, { type AgentActivityProps } from "../../widgets/AgentActivity";
import { appLinkPrefix } from "../../lib/appScheme";

export function dismissEndedAgentLiveActivities() {
  AgentActivity.dismissEnded();
}

export function getAgentLiveActivities() {
  return AgentActivity.getInstances();
}

export function startAgentLiveActivity(props: AgentActivityProps, staleDate?: Date) {
  return AgentActivity.start({ ...props, appLinkPrefix: appLinkPrefix() }, undefined, staleDate);
}
