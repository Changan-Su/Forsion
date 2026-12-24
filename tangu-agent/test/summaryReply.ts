/** What a summary model that follows the request sends back: the sections of the built-in prompt, inside the tags the engine asks for. */
export const summaryReply = (goal: string): string => `<context_summary>\n## Goal\n${goal}\n\n## Next steps\nContinue.\n</context_summary>`;
