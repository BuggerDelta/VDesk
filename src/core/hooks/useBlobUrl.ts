import { useEffect, useState } from 'react'
import { db } from '@/core/db/schema'

/** 按 blobId 读取 IndexedDB 中的二进制并生成 object URL（卸载时自动释放） */
export function useBlobUrl(blobId?: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!blobId) {
      setUrl(null)
      return
    }
    let alive = true
    let created: string | null = null
    setUrl(null)
    db.blobs
      .get(blobId)
      .then((row) => {
        if (!alive || !row) return
        created = URL.createObjectURL(row.blob)
        setUrl(created)
      })
      .catch(() => {
        if (alive) setUrl(null)
      })
    return () => {
      alive = false
      if (created) URL.revokeObjectURL(created)
    }
  }, [blobId])

  return url
}

/** 把任意 Blob 转成 object URL（卸载时自动释放） */
export function useObjectUrl(blob: Blob | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!blob) {
      setUrl(null)
      return
    }
    const created = URL.createObjectURL(blob)
    setUrl(created)
    return () => {
      setUrl(null)
      URL.revokeObjectURL(created)
    }
  }, [blob])

  return url
}
