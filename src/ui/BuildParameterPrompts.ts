import * as vscode from "vscode";
import type {
  BuildParameterPromptOptions,
  BuildParameterPromptResult
} from "./buildParameterPrompts/BuildParameterPromptTypes";
import { promptParameterValues } from "./buildParameterPrompts/ParameterValuePrompts";
import { handlePresetSave, selectTriggerMode } from "./buildParameterPrompts/PresetSavePrompts";
import { choosePreset } from "./buildParameterPrompts/PresetSelectionPrompts";

export type { BuildParameterPromptResult } from "./buildParameterPrompts/BuildParameterPromptTypes";

export async function promptForBuildParameters(
  options: BuildParameterPromptOptions
): Promise<BuildParameterPromptResult | undefined> {
  const presetSelection = await choosePreset(options);
  if (!presetSelection) {
    return undefined;
  }

  const prompted = await promptParameterValues(options, presetSelection.preset?.values);
  if (!prompted) {
    return undefined;
  }

  const triggerMode = await selectTriggerMode(presetSelection.preset);
  if (!triggerMode) {
    return undefined;
  }

  if (triggerMode !== "trigger") {
    const saveOptions = presetSelection.presetJobUrl
      ? { ...options, jobUrl: presetSelection.presetJobUrl }
      : options;
    const saved = await handlePresetSave(saveOptions, {
      mode: triggerMode,
      prompted,
      selectedPreset: presetSelection.preset
    });
    if (!saved) {
      const decision = await vscode.window.showWarningMessage(
        "Unable to save parameter preset. Trigger build without saving?",
        "Trigger without saving",
        "Cancel"
      );
      if (decision !== "Trigger without saving") {
        return undefined;
      }
    }
  }

  return {
    payload: prompted.payload,
    allowEmptyParams: true
  };
}
