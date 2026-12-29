// An isolated test engine can install one numeric observer before startup.
// No model content, provider objects or identifiers cross this boundary.
export const toolModelTiming: {
  observe?: (sample: Readonly<Record<string, number | undefined>>) => void | Promise<void>;
} = {};
