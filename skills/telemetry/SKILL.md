---
name: telemetry
description: Open the Antigravity Telemetry Monitor auxiliary pane to inspect real-time context window usage, token generation speed (tok/s, TTFT), cache hit rate, multi-day model analytics, and quota pools.
---

# Telemetry Monitor (`/telemetry`)

This plugin provides an interactive Web UI sidecar panel (`agy-telemetry-monitor/telemetry-hud`) mounted in Antigravity's Auxiliary Side Pane.

## How to respond when invoked

1. Surface the one-click pill to toggle the Telemetry Monitor panel in the auxiliary pane:

   [Telemetry Monitor](sidecar://agy-telemetry-monitor/telemetry-hud/)

2. If the user also asks for an inline text summary of current session telemetry or multi-day cache hit rate in chat, you can query the local modules directly with `node` from the plugin's `sidecars/telemetry-hud/lib/` directory (`telemetry.mjs`, `stats.mjs`, `quota.mjs`).
