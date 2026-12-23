import type { BuildAction } from "./BuildActionContracts";

export interface SectionProps<Model, Request> {
  model?: Model;
  error?: string;
  loading: boolean;
  active: boolean;
  request: (request: Request) => void;
  actions: readonly BuildAction[];
  runAction: (action: BuildAction) => void;
}
