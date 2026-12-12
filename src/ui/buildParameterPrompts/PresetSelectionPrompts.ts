import * as vscode from "vscode";
import type { ParameterPresetSummary } from "../../storage/JenkinsParameterPresetStore";
import type {
  BuildParameterPromptOptions,
  BuildParameterPromptSelection
} from "./BuildParameterPromptTypes";
import { validatePresetName } from "./presetNameValidation";

type StoredChoice = ParameterPresetSummary & { jobUrl: string };

function formatPresetUpdatedAt(updatedAt: number): string {
  return new Date(updatedAt).toLocaleString();
}

export async function choosePreset(
  options: BuildParameterPromptOptions
): Promise<BuildParameterPromptSelection | undefined> {
  while (true) {
    options.assertCurrent?.();
    const presets: StoredChoice[] = [];
    for (const jobUrl of new Set([options.jobUrl, ...(options.presetJobUrls ?? [])])) {
      const stored = await options.presetStore.listPresets(
        options.environment.scope,
        options.environment.environmentId,
        jobUrl
      );
      presets.push(...stored.map((preset) => ({ ...preset, jobUrl })));
    }

    const picks: Array<
      vscode.QuickPickItem &
        (
          | { action: "manual" }
          | { action: "manage" }
          | { action: "preset"; presetId: string; jobUrl: string }
        )
    > = [
      {
        label: "Manual entry",
        description: "Enter parameter values now",
        action: "manual"
      }
    ];

    for (const preset of presets) {
      picks.push({
        label: `Use preset: ${preset.name}`,
        description: formatPresetUpdatedAt(preset.updatedAt),
        action: "preset",
        presetId: preset.id,
        jobUrl: preset.jobUrl
      });
    }

    if (presets.length > 0) {
      picks.push({
        label: "Manage presets",
        description: "Rename or delete saved presets",
        action: "manage"
      });
    }

    const pick = await vscode.window.showQuickPick(picks, {
      placeHolder: `Build parameters for ${options.jobLabel}`,
      ignoreFocusOut: true,
      matchOnDescription: true
    });

    if (!pick) {
      return undefined;
    }

    if (pick.action === "manual") {
      return {};
    }

    if (pick.action === "manage") {
      await managePresets(options, presets);
      continue;
    }

    const preset = await options.presetStore.getPreset(
      options.environment.scope,
      options.environment.environmentId,
      pick.jobUrl,
      pick.presetId
    );
    if (!preset) {
      void vscode.window.showWarningMessage("The selected preset is no longer available.");
      continue;
    }

    return pick.jobUrl === options.jobUrl ? { preset } : { preset, presetJobUrl: pick.jobUrl };
  }
}

async function managePresets(
  options: BuildParameterPromptOptions,
  presets: StoredChoice[]
): Promise<void> {
  const action = await vscode.window.showQuickPick(
    [
      { label: "Rename preset", action: "rename" as const },
      { label: "Delete preset", action: "delete" as const }
    ],
    {
      placeHolder: "Manage parameter presets",
      ignoreFocusOut: true
    }
  );

  if (!action) {
    return;
  }

  if (action.action === "rename") {
    const target = await selectPresetFromList("Select a preset to rename", presets);
    if (!target) {
      return;
    }

    const name = await vscode.window.showInputBox({
      prompt: "New preset name",
      value: target.name,
      ignoreFocusOut: true,
      validateInput: validatePresetName
    });
    if (!name) {
      return;
    }

    options.assertCurrent?.();
    try {
      const renamed = await options.presetStore.renamePreset(
        options.environment.scope,
        options.environment.environmentId,
        target.jobUrl,
        target.id,
        name,
        options.assertCurrent
      );
      if (renamed) {
        void vscode.window.showInformationMessage(`Renamed preset to "${name.trim()}".`);
      }
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to rename preset.";
      void vscode.window.showErrorMessage(message);
      return;
    }
  }

  const target = await selectPresetFromList("Select a preset to delete", presets);
  if (!target) {
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Delete preset "${target.name}"?`,
    { modal: true },
    "Delete"
  );
  if (confirm !== "Delete") {
    return;
  }

  options.assertCurrent?.();
  const deleted = await options.presetStore.deletePreset(
    options.environment.scope,
    options.environment.environmentId,
    target.jobUrl,
    target.id,
    options.assertCurrent
  );
  if (deleted) {
    void vscode.window.showInformationMessage(`Deleted preset "${target.name}".`);
  }
}

async function selectPresetFromList(
  placeHolder: string,
  presets: StoredChoice[]
): Promise<StoredChoice | undefined> {
  const pick = await vscode.window.showQuickPick(
    presets.map((preset) => ({
      label: preset.name,
      description: formatPresetUpdatedAt(preset.updatedAt),
      preset
    })),
    {
      placeHolder,
      ignoreFocusOut: true,
      matchOnDescription: true
    }
  );
  return pick?.preset;
}
