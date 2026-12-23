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
}

export interface PipelineStage extends PipelineTiming {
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
  key: string;
  nodeId?: string;
  execNode?: string;
  name: string;
  status?: string;
  durationMillis?: number;
}
