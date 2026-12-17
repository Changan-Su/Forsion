/** File submissions leave description empty so legacy providers reject instead of dropping files. */
export interface FeedbackSubmission {
  description: string
  fileSubmission?: {
    description: string
    files: Array<{ filename: string; mime_type: string; size: number; data_base64: string }>
  }
  sessionLogJson?: string
  sessionLogName?: string
  expectedAccountId?: string
}
