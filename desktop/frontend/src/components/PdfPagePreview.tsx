import { useEffect, useRef } from 'react'

export function PdfPagePreview({ bytes, pageNumber = 1, onFail }: { pageNumber?: number; bytes: Uint8Array; onFail: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let cancelled = false
    // 握住 loading task 而不是 doc:还没解析完就走开 / 关面板时 doc 还是 null,只有 task.destroy() 收得掉 worker(Codex 评审)。
    let task: { promise: Promise<any>; destroy(): unknown } | null = null
    void (async () => {
      try {
        const [pdfjs, { default: pdfWorkerUrl }] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ])
        if (cancelled) return
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        task = pdfjs.getDocument({ data: bytes.slice() })
        const doc = await task!.promise
        if (cancelled) return
        const page = await doc.getPage(pageNumber)
        const canvas = ref.current
        if (cancelled || !canvas) return
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const cssW = canvas.parentElement?.clientWidth || 320
        const unit = page.getViewport({ scale: 1 })
        const scale = Math.min(cssW / unit.width, 1600 / unit.height) * dpr
        const viewport = page.getViewport({ scale })
        canvas.width = viewport.width
        canvas.height = viewport.height
        canvas.style.width = `${viewport.width / dpr}px`
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
      } catch { if (!cancelled) onFail() }
    })()
    return () => { cancelled = true; if (task) { try { void task.destroy() } catch { /* ignore */ } } }
  }, [bytes, pageNumber]) // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} className="amx-qf-pv-pdf" />
}
