'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { addBrowserLine, notifyQuoteChanged } from '@/lib/browser-cart'
import type { BasketLine } from '@/lib/lines'

const POLL_INTERVAL_MS = 1000
/** The API keeps the analysis status for 12 minutes after the upload. */
const POLL_LIMIT_MS = 12 * 60 * 1000

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const PART_EXTENSIONS = ['.stl', '.step', '.stp', '.iges', '.igs', '.3mf', '.x_t', '.sldprt']

/** iOS greys out CAD files listed in `accept`, so there the picker takes any file and `isPartFile` is the only filter. */
const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

const isPartFile = (name: string) => PART_EXTENSIONS.some(extension => name.toLowerCase().endsWith(extension))

/**
 * Uploads part files through this storefront's server, then waits for the analysis.
 * The new line goes into this browser's copy of the quote (src/lib/browser-cart.ts).
 */
export function Uploader({ maximumMegabytes, remaining }: { maximumMegabytes: number; remaining: number }) {
  const router = useRouter()
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [accept, setAccept] = useState(PART_EXTENSIONS.join(','))

  useEffect(() => {
    if (isIos()) setAccept('*/*')
  }, [])

  async function uploadOne(file: File) {
    if (file.size > maximumMegabytes * 1024 * 1024) throw new Error(`${file.name} is larger than ${maximumMegabytes} MB.`)

    setMessage(`Uploading ${file.name}…`)
    const body = new FormData()
    body.append('file', file)
    const upload = await fetch('/api/parts', { method: 'POST', body })
    if (!upload.ok) throw new Error((await upload.json().catch(() => null))?.message ?? 'The upload failed.')
    const { analysisId } = (await upload.json()) as { analysisId: string }

    setMessage(`Analysing ${file.name}…`)
    const started = Date.now()
    while (Date.now() - started < POLL_LIMIT_MS) {
      await wait(POLL_INTERVAL_MS)
      const poll = await fetch(`/api/parts/${analysisId}`)
      const { status, message, cartId, line } = (await poll.json()) as {
        status: 'pending' | 'ready' | 'failed'
        message?: string
        cartId?: string
        line?: BasketLine
      }
      if (status === 'ready') {
        // The browser keeps the line: a guest cannot read the Phasio cart back.
        if (cartId && line) addBrowserLine(cartId, line)
        return
      }
      if (status === 'failed') throw new Error(message ?? `The analysis of ${file.name} failed.`)
    }
    throw new Error(`The analysis of ${file.name} took too long.`)
  }

  async function onFiles(files: FileList | null) {
    if (!files?.length) return
    const unsupported = Array.from(files).filter(file => !isPartFile(file.name))
    if (unsupported.length) {
      setMessage(`This file type is not supported: ${unsupported.map(file => file.name).join(', ')}`)
      return
    }
    if (files.length > remaining) {
      setMessage(remaining > 0 ? `You can add ${remaining} more part${remaining > 1 ? 's' : ''} to this quote.` : 'This quote is full. Remove a part first.')
      return
    }
    setBusy(true)
    try {
      for (const file of Array.from(files)) await uploadOne(file)
      setMessage(null)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The upload failed.')
    } finally {
      setBusy(false)
      notifyQuoteChanged()
      router.refresh()
    }
  }

  return (
    <div className="card">
      <label>
        Add part files (STL, STEP, IGES, 3MF, X_T, SLDPRT)
        <input
          type="file"
          multiple
          disabled={busy}
          accept={accept}
          onChange={event => {
            void onFiles(event.target.files)
            event.target.value = ''
          }}
        />
      </label>
      {message && <p className="muted">{message}</p>}
    </div>
  )
}
