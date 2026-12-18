import React, { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import type { MediaFileDTO } from '../../shared/contracts';
import { api } from '../services/api';

interface SafeMediaProps {
  media: MediaFileDTO;
}

export const SafeMedia: React.FC<SafeMediaProps> = ({ media }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);

    api
      .fetchMediaBlobUrl(media.id)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setBlobUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [media.id]);

  if (failed) {
    return (
      <div className="text-xs text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/60 rounded px-2 py-1">
        Anexo indisponível ({media.originalName})
      </div>
    );
  }

  if (!blobUrl) {
    return (
      <div className="h-24 w-44 rounded bg-zinc-200/70 dark:bg-zinc-800/70 animate-pulse" />
    );
  }

  if (media.mimeType.startsWith('image/')) {
    return (
      <a href={blobUrl} target="_blank" rel="noreferrer" className="block">
        <img
          src={blobUrl}
          alt={media.originalName}
          className="max-h-60 max-w-full rounded border border-zinc-200 dark:border-zinc-700 object-contain"
        />
      </a>
    );
  }

  if (media.mimeType.startsWith('video/')) {
    return (
      <video
        controls
        src={blobUrl}
        className="max-h-60 max-w-full rounded border border-zinc-200 dark:border-zinc-700"
      />
    );
  }

  if (media.mimeType.startsWith('audio/')) {
    return <audio controls src={blobUrl} className="max-w-full" />;
  }

  return (
    <a
      href={blobUrl}
      download={media.originalName}
      className="inline-flex items-center gap-2 px-3 py-2 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
    >
      <FileText className="w-4 h-4 shrink-0 text-zinc-500" />
      <span className="truncate max-w-[180px]">{media.originalName}</span>
      <span className="font-mono text-zinc-500 tabular-nums">
        {(media.sizeBytes / 1024).toFixed(0)} KB
      </span>
    </a>
  );
};
