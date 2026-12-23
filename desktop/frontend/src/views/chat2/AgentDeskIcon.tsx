/** Agent 从桌后探出头，桌沿也作为脸的下边线。 */
export function AgentDeskIcon({ size = 13, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" className={className} width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 15V9a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v6" />
      <path d="M9.3 9v2m5.4-2v2" />
      <path d="M2 15h20M5 15l-1 5m15-5 1 5" />
    </svg>
  )
}
