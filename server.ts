import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelOrCleanupJob,
  createDownloadJob,
  ensureYtDlp,
  getDownloadJob,
  getReadyJobFile,
  inspectVideoUrl,
  schedulePostDeliveryCleanup,
} from './server/extractor.ts';
import { encodeContentDisposition, safeFetch } from './server/security.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Warm up yt-dlp binary in the background on boot
  void ensureYtDlp().catch(() => {
    // Will retry on first user inspection if offline during boot
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/inspect', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      if (!url.trim()) {
        res.status(400).json({ error: 'Please paste a video link first.' });
        return;
      }
      const info = await inspectVideoUrl(url);
      res.json(info);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to analyze this video link.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/thumbnail', async (req, res) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
      const upstream = await safeFetch(rawUrl, {
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      });

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!upstream.ok || !contentType.startsWith('image/')) {
        void upstream.body?.cancel();
        res.status(404).end();
        return;
      }

      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.byteLength > 5 * 1024 * 1024) {
        res.status(413).end();
        return;
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buffer);
    } catch {
      res.status(404).end();
    }
  });

  app.get('/api/preview', async (req, res) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const upstream = await safeFetch(rawUrl, {
        signal: AbortSignal.timeout(15000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {}),
        },
      });

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (
        !upstream.ok ||
        !upstream.body ||
        (!contentType.startsWith('video/') &&
          !contentType.startsWith('audio/') &&
          !contentType.includes('octet-stream'))
      ) {
        res.status(404).end();
        return;
      }

      res.status(upstream.status);
      res.setHeader('Content-Type', contentType.startsWith('video/') || contentType.startsWith('audio/') ? contentType : 'video/mp4');
      for (const header of ['content-length', 'content-range', 'accept-ranges']) {
        const val = upstream.headers.get(header);
        if (val) res.setHeader(header, val);
      }

      const reader = upstream.body.getReader();
      req.on('close', () => {
        void reader.cancel();
      });

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => res.once('drain', resolve));
        }
      }
      res.end();
    } catch {
      if (!res.headersSent) {
        res.status(404).end();
      } else {
        res.end();
      }
    }
  });

  app.post('/api/jobs', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      const formatSelector = typeof req.body?.formatSelector === 'string' ? req.body.formatSelector : 'best';
      const ext = typeof req.body?.ext === 'string' ? req.body.ext : 'mp4';
      const title = typeof req.body?.title === 'string' ? req.body.title : 'clipvault-video';
      const strategy =
        req.body?.strategy === 'direct'
          ? 'direct'
          : req.body?.strategy === 'ffmpeg'
            ? 'ffmpeg'
            : 'ytdlp';
      const directUrl = typeof req.body?.directUrl === 'string' ? req.body.directUrl : undefined;
      const targetHeight = typeof req.body?.targetHeight === 'number' ? req.body.targetHeight : undefined;
      const durationSeconds = typeof req.body?.durationSeconds === 'number' ? req.body.durationSeconds : null;

      const job = await createDownloadJob({
        url,
        formatSelector,
        ext,
        title,
        strategy,
        directUrl,
        targetHeight,
        durationSeconds,
      });

      res.status(201).json(job);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start download.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = getDownloadJob(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Download job not found or expired.' });
      return;
    }
    res.json(job);
  });

  app.get('/api/jobs/:id/file', (req, res) => {
    const fileInfo = getReadyJobFile(req.params.id);
    if (!fileInfo) {
      res.status(404).json({ error: 'Downloaded file is not ready or has expired.' });
      return;
    }

    const totalSize = fileInfo.size;
    res.setHeader('Content-Type', fileInfo.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', encodeContentDisposition(fileInfo.filename));

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
    if (rangeHeader) {
      const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const start = Number.parseInt(match[1], 10);
      const requestedEnd = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;
      const end = Math.min(requestedEnd, totalSize - 1);

      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkSize));

      const stream = fs.createReadStream(fileInfo.filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to read downloaded file chunk.' });
        }
      });
      if (end === totalSize - 1) {
        res.on('finish', () => {
          schedulePostDeliveryCleanup(req.params.id);
        });
      }
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    const stream = fs.createReadStream(fileInfo.filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream downloaded file.' });
      }
    });
    res.on('finish', () => {
      schedulePostDeliveryCleanup(req.params.id);
    });
    stream.pipe(res);
  });

  app.delete('/api/jobs/:id', async (req, res) => {
    const removed = await cancelOrCleanupJob(req.params.id);
    res.json({ ok: removed });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClipVault server listening on http://localhost:${PORT}`);
  });
}

void startServer();
