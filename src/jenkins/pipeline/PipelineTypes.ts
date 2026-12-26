interface PipelineTiming {
  startTimeMillis?: number;
  endTimeMillis?: number;
  queueDurationMillis?: number;
  pauseDurationMillis?: number;
  execDurationMillis?: number;
}
export interface PipelineRun extends PipelineTiming {
  durationMillis?: number;
  status?: string;
  stages: PipelineStage[];
  /** A malformed stage list may have omitted observations. */
  incomplete?: boolean;
}

export interface PipelineStage extends PipelineTiming {
  missingName?: boolean;
  key: string;
  nodeId?: string;
  execNode?: string;
  name: string;
  status?: string;
  durationMillis?: number;
  steps: PipelineStep[];
  parallelBranches: PipelineStage[];
}

export interface PipelineStep extends PipelineTiming {
  /** Execution endpoints reported below this step, including repeated IDs. */
  descendantNodeIds?: string[];
  key: string;
  nodeId?: string;
  execNode?: string;
  name: string;
  status?: string;
  durationMillis?: number;
}
