# Mixpanel Recipes

Active-user baselines and trigger counts for [`/triage-issues`](../triage-issues/SKILL.md) and [`/triage-telemetry`](../triage-telemetry/SKILL.md). Policy for using them lives in [`triage.md`](triage.md).

The project, events, properties and query bodies are in the private recipe file `mixpanel.md`. [Fetch it](triage.md#private-recipes) before running any Mixpanel query; this file only names the recipes the skills refer to.

- **Partial days:** Today's DAU is a partial day—always compare against the last full weekday.

## Overall and Version Baselines

Overall DAU / WAU / MAU across all versions, DAU for one version, and cumulative users on a version since its release.

## Query Variations

<<<<<<< HEAD
- **Version-specific DAU:** Add a version filter to the query above:
    ```json
    "filters": [
      { "type": "string", "propertyName": "app_version", "operator": "equals", "value": "<version>" }
    ]
    ```
- **Cumulative users since release:** Use `math: "unique"`, `chartType: "bar"`, and an absolute date range (`from` and `to` sit directly on `dateRange`; a nested `range` object is rejected):
    ```json
    "dateRange": { "type": "absolute", "from": "<release date>", "to": "<today>" }
    ```
- **Per-game DAU (for game-specific bugs):** Query event `app_game_launched` with the `app_version` filter, `math: "dau"`, broken down by `game_id` (numeric Nexus `NexusGameId`):
=======
Variations on the baseline query, including **per-game DAU** for the [single-game rate](triage.md#daily-rate-player-impact). Games are keyed by their numeric `NexusGameId`.
>>>>>>> v2.12.0

## Collection Installers

Counts how many users start a collection install per day, overall or per collection. Use this as context for bugs that only occur during collection installation—their [daily rate](triage.md#daily-rate-player-impact) is still scored against overall version DAU.

## Sizing a Bug by Its Trigger

When a bug raises no telemetry error, count the users who met its triggering condition and compare that count against the version's DAU.

- **Policy:** A trigger count measures **exposure, not confirmed harm**, and caps at `P2 Moderate`; see [`triage.md`](triage.md#daily-rate-player-impact).
