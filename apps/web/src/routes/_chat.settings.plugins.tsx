import { createFileRoute } from "@tanstack/react-router";
import { PluginSettings } from "../bd/plugins/PluginSettings";

export const Route = createFileRoute("/_chat/settings/plugins")({ component: PluginSettings });
