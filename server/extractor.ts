import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import * as cheerio from 'cheerio';
import { isPathInsideDir, safeFetch, sanitizeFilename, validateExternalUrl } from './security.ts';

const execFileAsync = promisify(execFile);

const BIN_DIR = '/tmp/clipvault-bin';
const YTDLP_PATH = path.join(BIN_DIR, 'yt-dlp');
const DOWNLOAD_ROOT = '/tmp/clipvault-downloads';
const SERVICE_USER_AGENT = 'Mozilla/5.0 (compatible; ClipVault/1.0)';
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let ytDlpEnsurePromise: Promise<string> | null = null;

// Clean up orphaned temporary job directories from previous server runs
void (async () => {
  try {
    const entries = await fsp.readdir(DOWNLOAD_ROOT, { withFileTypes: true });
    const now = Date.now();
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const fullPath = path.join(DOWNLOAD_ROOT, entry.name);
          try {
            const stat = await fsp.stat(fullPath);
            if (now - stat.mtimeMs > 30 * 60 * 1000) {
              await fsp.rm(fullPath, { recursive: true, force: true });
            }
          } catch {
            // Ignore cleanup errors
          }
        }),
    );
  } catch {
    // Directory may not exist yet
  }
})();

export interface QualityOption {
  id: string;
  label: string;
  resolution: string;
  height: number;
  ext: string;
  formatSelector: string;
  filesizeBytes: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  fps: number | null;
  strategy: 'ytdlp' | 'direct' | 'ffmpeg';
  directUrl?: string;
  targetHeight?: number;
  durationSeconds?: number | null;
}

export interface SubtitleTrack {
  lang: string;
  label: string;
  url: string;
  ext: string;
}

export interface PlaylistEntry {
  title: string;
  url: string;
  durationSeconds: number | null;
}

export interface ScannedPageAsset {
  id: string;
  title: string;
  kind: 'video' | 'audio' | 'pdf';
  ext: string;
  url: string;
}

export interface VideoInspectResult {
  kind?: 'video' | 'audio' | 'pdf';
  sourceUrl: string;
  title: string;
  author: string;
  platform: string;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  previewVideoUrl: string | null;
  qualities: QualityOption[];
  subtitles?: SubtitleTrack[];
}

export interface DownloadJobState {
  id: string;
  status: 'preparing' | 'downloading' | 'merging' | 'ready' | 'error' | 'cancelled';
  progress: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedText: string;
  etaText: string;
  filename: string;
  mimeType: string;
  fileSize: number | null;
  error: string | null;
}

interface InternalJob extends DownloadJobState {
  jobDir: string;
  outputFilePath: string | null;
  childProcess: ReturnType<typeof spawn> | null;
  abortController: AbortController | null;
  createdAt: number;
  cleanupTimer: NodeJS.Timeout | null;
}

const jobs = new Map<string, InternalJob>();

const DIRECT_VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv', 'm3u8', 'ts']);
const DIRECT_AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'aac', 'opus']);
const KNOWN_YTDLP_HOSTS = [
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'instagram.com',
  'facebook.com',
  'fb.watch',
  'vimeo.com',
  'twitter.com',
  'x.com',
  'dailymotion.com',
  'dai.ly',
  'reddit.com',
  'redd.it',
  'twitch.tv',
  'streamable.com',
  'soundcloud.com',
  'bilibili.com',
  'loom.com',
  'rumble.com',
  'kick.com',
  'bitchute.com',
  'ok.ru',
  'vk.com',
];

const AD_OR_TRACKER_IFRAME_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googletagmanager.com',
  'googleadservices.com',
  'google-analytics.com',
  'connect.facebook.net',
  'platform.twitter.com',
  'recaptcha.net',
  'hcaptcha.com',
  'challenges.cloudflare.com',
  'disqus.com',
];

export async function ensureYtDlp(): Promise<string> {
  if (ytDlpEnsurePromise) {
    return ytDlpEnsurePromise;
  }

  ytDlpEnsurePromise = (async () => {
    for (const candidate of ['/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp', YTDLP_PATH]) {
      try {
        await fsp.access(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Not available at this candidate
      }
    }

    await fsp.mkdir(BIN_DIR, { recursive: true });
    const response = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp', {
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Failed to fetch video extractor (${response.status})`);
    }

    const tmpPath = `${YTDLP_PATH}.tmp-${crypto.randomUUID()}`;
    const arrayBuffer = await response.arrayBuffer();
    await fsp.writeFile(tmpPath, Buffer.from(arrayBuffer), { mode: 0o755 });
    await fsp.rename(tmpPath, YTDLP_PATH);
    return YTDLP_PATH;
  })();

  try {
    return await ytDlpEnsurePromise;
  } catch (err) {
    ytDlpEnsurePromise = null;
    throw err;
  }
}

function getPlatformName(parsedUrl: URL, extractorKey?: string): string {
  if (extractorKey && extractorKey.toLowerCase() !== 'generic') {
    const cleaned = extractorKey.replace(/Tab$/i, '').replace(/User$/i, '');
    const lower = cleaned.toLowerCase();
    if (lower === 'youtube') return 'YouTube';
    if (lower === 'tiktok') return 'TikTok';
    if (lower === 'instagram') return 'Instagram';
    if (lower === 'facebook') return 'Facebook';
    if (lower === 'twitter') return 'X (Twitter)';
    if (lower === 'vimeo') return 'Vimeo';
    if (lower === 'dailymotion') return 'Dailymotion';
    if (lower === 'reddit') return 'Reddit';
    if (lower === 'twitch') return 'Twitch';
    return cleaned;
  }
  const host = parsedUrl.hostname.replace(/^www\./, '');
  if (host.includes('youtu.be') || host.includes('youtube.com')) return 'YouTube';
  if (host.includes('tiktok.com')) return 'TikTok';
  if (host.includes('instagram.com')) return 'Instagram';
  if (host.includes('facebook.com') || host.includes('fb.watch')) return 'Facebook';
  if (host.includes('twitter.com') || host.includes('x.com')) return 'X (Twitter)';
  if (host.includes('vimeo.com')) return 'Vimeo';
  if (host.includes('drive.google.com')) return 'Google Drive';
  if (host.includes('dropbox.com')) return 'Dropbox';
  return host;
}

function isKnownYtDlpPlatform(parsedUrl: URL): boolean {
  const host = parsedUrl.hostname.toLowerCase();
  return KNOWN_YTDLP_HOSTS.some((known) => host === known || host.endsWith(`.${known}`));
}

function normalizeShareUrl(parsedUrl: URL): URL {
  const host = parsedUrl.hostname.toLowerCase();

  // Google Drive viewer -> direct download endpoint
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const fileMatch = parsedUrl.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    const idParam = parsedUrl.searchParams.get('id');
    const fileId = fileMatch?.[1] || idParam;
    if (fileId) {
      return new URL(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`);
    }
  }

  // Dropbox viewer -> direct raw file download
  if (host.endsWith('dropbox.com')) {
    const rewritten = new URL(parsedUrl.toString());
    rewritten.searchParams.delete('dl');
    rewritten.searchParams.set('raw', '1');
    return rewritten;
  }

  // GitHub /blob/ -> /raw/
  if (host === 'github.com' && /\/blob\//.test(parsedUrl.pathname)) {
    const rewritten = new URL(parsedUrl.toString());
    rewritten.pathname = rewritten.pathname.replace('/blob/', '/raw/');
    return rewritten;
  }

  return parsedUrl;
}

function getExtFromPath(pathname: string): string {
  const match = pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : '';
}

function getMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'mp4':
    case 'm4v':
      return 'video/mp4';
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case 'mkv':
      return 'video/x-matroska';
    case 'ts':
      return 'video/mp2t';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    case 'pdf':
      return 'application/pdf';
    case 'gif':
      return 'image/gif';
    default:
      return 'video/mp4';
  }
}

function detectMagicFormat(buf: Uint8Array): 'pdf' | 'mp4' | 'webm' | 'mp3' | 'm3u8' | 'html' | null {
  if (!buf || buf.length < 4) return null;

  // %PDF-
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
    return 'pdf';
  }

  // MP4 / MOV / M4V: 'ftyp' at offset 4
  if (buf.length >= 8 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    return 'mp4';
  }

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'webm';
  }

  // ID3 or MP3 frame sync
  if (
    (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return 'mp3';
  }

  const headText = Buffer.from(buf.slice(0, Math.min(buf.length, 64)))
    .toString('utf8')
    .trimStart();
  if (headText.startsWith('#EXTM3U')) {
    return 'm3u8';
  }
  if (/^(?:<!doctype\s+html|<html|<head|<meta|<script|<body)/i.test(headText)) {
    return 'html';
  }

  return null;
}

interface ProbeSummary {
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  fps: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
  sizeBytes: number | null;
}

async function probeMediaWithFfprobe(mediaUrl: string, refererUrl?: string): Promise<ProbeSummary | null> {
  try {
    const args: string[] = [];
    if (mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://')) {
      args.push('-user_agent', BROWSER_USER_AGENT);
      args.push('-rw_timeout', '3500000');
      if (refererUrl) {
        args.push('-headers', `Referer: ${refererUrl}\r\n`);
      }
    }
    args.push(
      '-v',
      'quiet',
      '-analyzeduration',
      '1500000',
      '-probesize',
      '524288',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      mediaUrl,
    );

    const { stdout } = await execFileAsync('ffprobe', args, {
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });

    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
      }>;
      format?: {
        duration?: string;
        size?: string;
      };
    };

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');

    let fps: number | null = null;
    if (videoStream?.r_frame_rate && videoStream.r_frame_rate.includes('/')) {
      const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
      if (num > 0 && den > 0) {
        fps = Math.round(num / den);
      }
    }

    const durationRaw = parsed.format?.duration ? Number.parseFloat(parsed.format.duration) : NaN;
    const sizeRaw = parsed.format?.size ? Number.parseInt(parsed.format.size, 10) : NaN;

    return {
      width: typeof videoStream?.width === 'number' ? videoStream.width : null,
      height: typeof videoStream?.height === 'number' ? videoStream.height : null,
      durationSeconds: Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : null,
      fps,
      hasAudio: Boolean(audioStream),
      hasVideo: Boolean(videoStream),
      sizeBytes: Number.isFinite(sizeRaw) && sizeRaw > 0 ? sizeRaw : null,
    };
  } catch {
    return null;
  }
}

function buildDirectAndTranscodeQualities(params: {
  mediaUrl: string;
  ext: string;
  isAudioOnly: boolean;
  filesizeBytes: number | null;
  probe: ProbeSummary | null;
}): QualityOption[] {
  const { mediaUrl, ext, isAudioOnly, filesizeBytes, probe } = params;
  const durationSeconds = probe?.durationSeconds ?? null;
  const sourceHeight = probe?.height ?? (isAudioOnly ? 0 : 720);
  const sourceFps = probe?.fps ?? null;
  const effectiveSize = filesizeBytes ?? probe?.sizeBytes ?? null;
  const isHls = ext === 'm3u8';

  if (isAudioOnly) {
    return [
      {
        id: 'direct-audio',
        label: 'Original Audio Track',
        resolution: 'Audio',
        height: 0,
        ext: ext || 'mp3',
        formatSelector: 'direct',
        filesizeBytes: effectiveSize,
        hasVideo: false,
        hasAudio: true,
        fps: null,
        strategy: 'direct',
        directUrl: mediaUrl,
        durationSeconds,
      },
    ];
  }

  const options: QualityOption[] = [];
  const resLabel =
    sourceHeight >= 2160
      ? '2160p 4K (Original)'
      : sourceHeight >= 1440
        ? '1440p 2K (Original)'
        : sourceHeight >= 1080
          ? '1080p Full HD (Original)'
          : sourceHeight >= 720
            ? '720p HD (Original)'
            : sourceHeight > 0
              ? `${sourceHeight}p (Original)`
              : 'Original Source Quality';

  options.push({
    id: 'direct-original',
    label: resLabel,
    resolution: sourceHeight > 0 ? `${sourceHeight}p` : 'Original',
    height: sourceHeight > 0 ? sourceHeight : 720,
    ext: isHls ? 'mp4' : ext || 'mp4',
    formatSelector: isHls ? 'best' : 'direct',
    filesizeBytes: effectiveSize,
    hasVideo: true,
    hasAudio: probe ? probe.hasAudio : true,
    fps: sourceFps,
    strategy: isHls ? 'ytdlp' : 'direct',
    directUrl: mediaUrl,
    durationSeconds,
  });

  // Add real FFmpeg transcoded lower-resolution options when source is a video file
  const targetHeights = [1080, 720, 480, 360].filter((h) => sourceHeight > h + 40);
  if (targetHeights.length === 0 && sourceHeight >= 720) {
    targetHeights.push(480, 360);
  } else if (targetHeights.length === 0 && sourceHeight >= 480) {
    targetHeights.push(360);
  }

  for (const targetH of targetHeights) {
    const scaleRatio = sourceHeight > 0 ? Math.pow(targetH / sourceHeight, 1.45) : 0.5;
    const estSize = effectiveSize ? Math.max(50_000, Math.round(effectiveSize * scaleRatio)) : null;
    const label =
      targetH === 1080
        ? '1080p Full HD'
        : targetH === 720
          ? '720p HD'
          : targetH === 480
            ? '480p SD'
            : '360p Mobile';

    options.push({
      id: `ffmpeg-${targetH}`,
      label,
      resolution: `${targetH}p`,
      height: targetH,
      ext: 'mp4',
      formatSelector: `ffmpeg-${targetH}`,
      filesizeBytes: estSize,
      hasVideo: true,
      hasAudio: probe ? probe.hasAudio : true,
      fps: sourceFps,
      strategy: 'ffmpeg',
      directUrl: mediaUrl,
      targetHeight: targetH,
      durationSeconds,
    });
  }

  if (!probe || probe.hasAudio) {
    const estAudioSize = durationSeconds ? Math.round((160_000 * durationSeconds) / 8) : null;
    options.push({
      id: 'ffmpeg-audio-mp3',
      label: 'Audio Only (MP3)',
      resolution: 'Audio',
      height: 0,
      ext: 'mp3',
      formatSelector: 'ffmpeg-mp3',
      filesizeBytes: estAudioSize,
      hasVideo: false,
      hasAudio: true,
      fps: null,
      strategy: 'ffmpeg',
      directUrl: mediaUrl,
      durationSeconds,
    });
  }

  options.push({
    id: 'ffmpeg-gif',
    label: 'Animated GIF (Max 15s)',
    resolution: '480p GIF',
    height: 480,
    ext: 'gif',
    formatSelector: 'ffmpeg-gif',
    filesizeBytes: null,
    hasVideo: true,
    hasAudio: false,
    fps: 12,
    strategy: 'ffmpeg',
    directUrl: mediaUrl,
    targetHeight: 480,
    durationSeconds,
  });

  return options;
}

function extractFilenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].replace(/["']/g, '').trim());
    } catch {
      // Fall through to plain filename
    }
  }
  const plainMatch = header.match(/filename="?([^";\r\n]+)"?/i);
  return plainMatch?.[1]?.trim() || null;
}

async function fetchWithBrowserHeaders(
  targetUrl: string,
  timeoutMs: number,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const origin = new URL(targetUrl).origin;
  let res = await safeFetch(targetUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: `${origin}/`,
      ...extraHeaders,
    },
  });

  if (res.status === 401 || res.status === 403) {
    void res.body?.cancel();
    res = await safeFetch(targetUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': SERVICE_USER_AGENT,
        Accept: '*/*',
        ...extraHeaders,
      },
    });
  }

  return res;
}

async function readStreamHeadAndOptionalHtml(
  res: Response,
  shouldReadFullHtml: boolean,
): Promise<{ headBytes: Uint8Array; htmlText: string | null }> {
  if (!res.body) {
    return { headBytes: new Uint8Array(0), htmlText: null };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const maxBytes = shouldReadFullHtml ? 1_500_000 : 1024;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
      if (!shouldReadFullHtml && total >= 64) {
        break;
      }
    }
  } catch {
    // Return what we have
  } finally {
    void reader.cancel();
  }

  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const headBytes = merged.subarray(0, Math.min(merged.length, 512));
  const magic = detectMagicFormat(headBytes);

  if (shouldReadFullHtml || magic === 'html') {
    if (!shouldReadFullHtml && magic === 'html') {
      // We only read first chunk; caller can fetch full HTML if needed
      return { headBytes, htmlText: null };
    }
    return { headBytes, htmlText: merged.toString('utf8').slice(0, 1_500_000) };
  }

  return { headBytes, htmlText: null };
}

function buildGoogleDriveConfirmUrl(html: string, currentUrl: string): string | null {
  try {
    const $ = cheerio.load(html);
    const form = $('#download-form');
    const action = form.attr('action');
    if (action) {
      const confirmUrl = new URL(action, currentUrl);
      form.find('input[type="hidden"]').each((_, el) => {
        const name = $(el).attr('name');
        const value = $(el).attr('value');
        if (name && value !== undefined) {
          confirmUrl.searchParams.set(name, value);
        }
      });
      return confirmUrl.toString();
    }
    const hrefMatch = html.match(/href="([^"]*export=download[^"]*confirm=[^"]+)"/i);
    if (hrefMatch?.[1]) {
      return new URL(hrefMatch[1].replace(/&amp;/g, '&'), currentUrl).toString();
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

interface DirectOrHtmlProbeResult {
  directResult: VideoInspectResult | null;
  prefetchedHtml: string | null;
  finalUrl: string;
}

async function probeDirectOrHtml(
  originalUrl: URL,
  normalizedUrl: URL,
  timeoutMs = 5500,
): Promise<DirectOrHtmlProbeResult> {
  const pathExt = getExtFromPath(normalizedUrl.pathname);
  const looksLikeDirectFile =
    DIRECT_VIDEO_EXTS.has(pathExt) || DIRECT_AUDIO_EXTS.has(pathExt) || pathExt === 'pdf';

  try {
    const res = await fetchWithBrowserHeaders(normalizedUrl.toString(), timeoutMs, {
      Accept: 'text/html,application/xhtml+xml,application/pdf,video/*,audio/*,*/*;q=0.8',
    });

    const finalUrl = res.url || normalizedUrl.toString();
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const contentDisposition = res.headers.get('content-disposition') || '';
    const dispositionFilename = extractFilenameFromDisposition(contentDisposition);

    if (!res.ok) {
      void res.body?.cancel();
      return { directResult: null, prefetchedHtml: null, finalUrl };
    }

    const isExplicitHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');
    const { headBytes, htmlText } = await readStreamHeadAndOptionalHtml(res, isExplicitHtml);
    const magic = detectMagicFormat(headBytes);

    // Handle Google Drive virus-scan large-file confirmation page for PDF/Video
    if (isExplicitHtml && htmlText && new URL(finalUrl).hostname.includes('drive.google.com')) {
      const confirmedDriveUrl = buildGoogleDriveConfirmUrl(htmlText, finalUrl);
      if (confirmedDriveUrl) {
        const retried = await probeDirectOrHtml(originalUrl, new URL(confirmedDriveUrl), timeoutMs);
        if (retried.directResult) return retried;
      }
    }

    const isPdf =
      magic === 'pdf' ||
      contentType.includes('application/pdf') ||
      contentType.includes('application/x-pdf') ||
      (pathExt === 'pdf' && !isExplicitHtml) ||
      Boolean(dispositionFilename && dispositionFilename.toLowerCase().endsWith('.pdf'));

    const isHlsContentType =
      magic === 'm3u8' || contentType.includes('mpegurl') || pathExt === 'm3u8';

    const isMagicVideoOrAudio = magic === 'mp4' || magic === 'webm' || magic === 'mp3';
    const isMediaContentType =
      contentType.startsWith('video/') ||
      contentType.startsWith('audio/') ||
      isHlsContentType ||
      isPdf ||
      isMagicVideoOrAudio ||
      (looksLikeDirectFile && contentType.includes('octet-stream'));

    if (!isMediaContentType && !looksLikeDirectFile) {
      return { directResult: null, prefetchedHtml: htmlText, finalUrl };
    }

    if (isExplicitHtml && magic !== 'pdf' && !isMagicVideoOrAudio) {
      return { directResult: null, prefetchedHtml: htmlText, finalUrl };
    }

    const contentLengthHeader = res.headers.get('content-length');
    const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : null;
    const filesizeBytes = parsedLength && Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;

    const rawSegment =
      dispositionFilename || decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || '');

    if (isPdf) {
      const cleanPdfTitle =
        rawSegment.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'PDF Document';

      return {
        prefetchedHtml: null,
        finalUrl,
        directResult: {
          kind: 'pdf',
          sourceUrl: originalUrl.toString(),
          title: cleanPdfTitle,
          author: originalUrl.hostname.replace(/^www\./, ''),
          platform: 'PDF Document',
          durationSeconds: null,
          thumbnailUrl: null,
          previewVideoUrl: null,
          qualities: [
            {
              id: 'direct-pdf',
              label: 'Original PDF Document',
              resolution: 'PDF',
              height: 0,
              ext: 'pdf',
              formatSelector: 'direct',
              filesizeBytes,
              hasVideo: false,
              hasAudio: false,
              fps: null,
              strategy: 'direct',
              directUrl: finalUrl,
              durationSeconds: null,
            },
          ],
        },
      };
    }

    const resolvedExt = isHlsContentType
      ? 'm3u8'
      : magic === 'webm' || contentType.includes('webm')
        ? 'webm'
        : magic === 'mp3' || (contentType.includes('mpeg') && contentType.startsWith('audio/'))
          ? 'mp3'
          : contentType.includes('quicktime')
            ? 'mov'
            : contentType.includes('audio/mp4')
              ? 'm4a'
              : magic === 'mp4'
                ? 'mp4'
                : pathExt || 'mp4';

    const isAudio = DIRECT_AUDIO_EXTS.has(resolvedExt) || contentType.startsWith('audio/');
    const cleanTitle =
      rawSegment.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim() ||
      'Direct Media File';

    const probe = await probeMediaWithFfprobe(finalUrl, originalUrl.toString());
    const qualities = buildDirectAndTranscodeQualities({
      mediaUrl: finalUrl,
      ext: resolvedExt,
      isAudioOnly: isAudio,
      filesizeBytes,
      probe,
    });

    return {
      prefetchedHtml: null,
      finalUrl,
      directResult: {
        kind: isAudio ? 'audio' : 'video',
        sourceUrl: originalUrl.toString(),
        title: cleanTitle,
        author: originalUrl.hostname.replace(/^www\./, ''),
        platform: getPlatformName(originalUrl),
        durationSeconds: probe?.durationSeconds ?? null,
        thumbnailUrl: null,
        previewVideoUrl: !isAudio && resolvedExt !== 'm3u8' ? finalUrl : null,
        qualities,
      },
    };
  } catch {
    return { directResult: null, prefetchedHtml: null, finalUrl: normalizedUrl.toString() };
  }
}

interface YtDlpFormat {
  format_id?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  height?: number;
  width?: number;
  fps?: number;
  filesize?: number;
  filesize_approx?: number;
  tbr?: number;
  abr?: number;
  protocol?: string;
  has_drm?: boolean;
}

interface YtDlpInfo {
  title?: string;
  uploader?: string;
  channel?: string;
  extractor_key?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  is_live?: boolean;
  formats?: YtDlpFormat[];
  entries?: YtDlpInfo[];
  filesize?: number;
  filesize_approx?: number;
  ext?: string;
  url?: string;
  webpage_url_basename?: string;
  subtitles?: Record<string, Array<{ ext?: string; url?: string; name?: string }>>;
  automatic_captions?: Record<string, Array<{ ext?: string; url?: string; name?: string }>>;
}

function extractSubtitleTracks(info: YtDlpInfo): SubtitleTrack[] {
  const tracks: SubtitleTrack[] = [];
  const seenLangs = new Set<string>();
  const preferredLangs = ['en', 'en-US', 'en-GB', 'bn', 'hi', 'es', 'fr', 'de', 'ar', 'pt', 'ja', 'ko'];

  const collectFromMap = (
    map: Record<string, Array<{ ext?: string; url?: string; name?: string }>> | undefined,
    isAuto: boolean,
  ) => {
    if (!map || typeof map !== 'object') return;
    const keys = Object.keys(map);
    keys.sort((a, b) => {
      const ia = preferredLangs.findIndex((p) => a.toLowerCase().startsWith(p.toLowerCase()));
      const ib = preferredLangs.findIndex((p) => b.toLowerCase().startsWith(p.toLowerCase()));
      const ra = ia === -1 ? 999 : ia;
      const rb = ib === -1 ? 999 : ib;
      return ra - rb;
    });

    for (const lang of keys) {
      if (tracks.length >= 8) break;
      const baseLang = lang.split('-')[0].toLowerCase();
      if (seenLangs.has(lang) || (isAuto && seenLangs.has(baseLang))) continue;

      const entries = Array.isArray(map[lang]) ? map[lang] : [];
      const chosen =
        entries.find((e) => e.ext === 'srt' && e.url?.startsWith('http')) ||
        entries.find((e) => e.ext === 'vtt' && e.url?.startsWith('http'));
      if (!chosen?.url) continue;

      seenLangs.add(lang);
      seenLangs.add(baseLang);
      const rawName = chosen.name?.trim() || lang.toUpperCase();
      tracks.push({
        lang,
        label: isAuto ? `${rawName} (Auto)` : rawName,
        url: chosen.url,
        ext: chosen.ext || 'vtt',
      });
    }
  };

  collectFromMap(info.subtitles, false);
  collectFromMap(info.automatic_captions, true);
  return tracks;
}

function buildQualityOptionsFromYtDlp(info: YtDlpInfo): QualityOption[] {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const duration = typeof info.duration === 'number' && info.duration > 0 ? info.duration : null;

  const estimateSize = (fmt?: YtDlpFormat): number | null => {
    if (!fmt) return null;
    if (typeof fmt.filesize === 'number' && fmt.filesize > 0) return fmt.filesize;
    if (typeof fmt.filesize_approx === 'number' && fmt.filesize_approx > 0) return fmt.filesize_approx;
    if (duration && typeof fmt.tbr === 'number' && fmt.tbr > 0) {
      return Math.round((fmt.tbr * 1000 * duration) / 8);
    }
    return null;
  };

  const audioStreams = formats
    .filter((f) => !f.has_drm && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  const bestAudio = audioStreams[0];
  const bestAudioSize = estimateSize(bestAudio) || 0;

  const videoStreams = formats.filter(
    (f) => !f.has_drm && f.vcodec !== 'none' && typeof f.height === 'number' && f.height > 0,
  );
  const heightsMap = new Map<number, YtDlpFormat>();

  for (const fmt of videoStreams) {
    const h = fmt.height!;
    const existing = heightsMap.get(h);
    const currentScore =
      (fmt.ext === 'mp4' ? 1000 : 0) +
      (fmt.acodec && fmt.acodec !== 'none' ? 500 : 0) +
      (fmt.tbr || 0);
    const existingScore = existing
      ? (existing.ext === 'mp4' ? 1000 : 0) +
        (existing.acodec && existing.acodec !== 'none' ? 500 : 0) +
        (existing.tbr || 0)
      : -1;

    if (currentScore > existingScore) {
      heightsMap.set(h, fmt);
    }
  }

  const sortedHeights = Array.from(heightsMap.keys()).sort((a, b) => b - a);
  const options: QualityOption[] = [];
  const seenLabels = new Set<string>();

  const resolutionLabelForHeight = (h: number): string => {
    if (h >= 2160) return '2160p 4K';
    if (h >= 1440) return '1440p 2K';
    if (h >= 1080) return '1080p Full HD';
    if (h >= 720) return '720p HD';
    if (h >= 480) return '480p SD';
    if (h >= 360) return '360p';
    return `${h}p`;
  };

  for (const h of sortedHeights) {
    const fmt = heightsMap.get(h)!;
    const resLabel = resolutionLabelForHeight(h);
    if (seenLabels.has(resLabel)) continue;
    seenLabels.add(resLabel);

    const hasEmbeddedAudio = Boolean(fmt.acodec && fmt.acodec !== 'none');
    const rawSize = estimateSize(fmt);
    const estimatedTotal = rawSize ? rawSize + (hasEmbeddedAudio ? 0 : bestAudioSize) : null;

    options.push({
      id: `video-${h}`,
      label: resLabel,
      resolution: `${h}p`,
      height: h,
      ext: 'mp4',
      formatSelector:
        hasEmbeddedAudio && fmt.format_id
          ? `${fmt.format_id}/bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${h}][ext=mp4]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`
          : `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${h}][ext=mp4]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`,
      filesizeBytes: estimatedTotal,
      hasVideo: true,
      hasAudio: true,
      fps: typeof fmt.fps === 'number' ? Math.round(fmt.fps) : null,
      strategy: 'ytdlp',
    });

    if (options.length >= 6) break;
  }

  if (options.length === 0) {
    const fallbackSize =
      typeof info.filesize === 'number'
        ? info.filesize
        : typeof info.filesize_approx === 'number'
          ? info.filesize_approx
          : null;
    options.push({
      id: 'video-best',
      label: 'Best Available Video',
      resolution: 'Auto HD',
      height: 1080,
      ext: 'mp4',
      formatSelector: 'bestvideo+bestaudio/best',
      filesizeBytes: fallbackSize,
      hasVideo: true,
      hasAudio: true,
      fps: null,
      strategy: 'ytdlp',
    });
  }

  options.push({
    id: 'audio-mp3',
    label: 'Audio Only (MP3)',
    resolution: 'Audio',
    height: 0,
    ext: 'mp3',
    formatSelector: 'bestaudio/best',
    filesizeBytes: bestAudioSize > 0 ? bestAudioSize : null,
    hasVideo: false,
    hasAudio: true,
    fps: null,
    strategy: 'ytdlp',
  });

  options.push({
    id: 'clip-gif',
    label: 'Animated GIF (Max 15s)',
    resolution: '480p GIF',
    height: 480,
    ext: 'gif',
    formatSelector: 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]/best',
    filesizeBytes: null,
    hasVideo: true,
    hasAudio: false,
    fps: 12,
    strategy: 'ytdlp',
  });

  return options;
}

function unescapeJsonString(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u002f/gi, '/')
    .replace(/&amp;/g, '&');
}

function isLikelyAdIframe(url: string): boolean {
  const lower = url.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return true;
  return AD_OR_TRACKER_IFRAME_HOSTS.some((bad) => lower.includes(bad));
}

async function runYtDlpInspect(parsedUrl: URL, timeoutMs = 15000): Promise<VideoInspectResult> {
  const ytDlpBin = await ensureYtDlp();
  const { stdout } = await execFileAsync(
    ytDlpBin,
    [
      ...getYtDlpBaseArgs(),
      '--dump-single-json',
      '--no-warnings',
      '--no-playlist',
      '--skip-download',
      '--socket-timeout',
      '9',
      '--extractor-retries',
      '1',
      '--no-check-certificates',
      '--',
      parsedUrl.toString(),
    ],
    {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    },
  );

  const parsedJson = JSON.parse(stdout) as YtDlpInfo;
  const info =
    Array.isArray(parsedJson.entries) && parsedJson.entries.length > 0 && !parsedJson.formats?.length
      ? parsedJson.entries[0]
      : parsedJson;
  const qualities = buildQualityOptionsFromYtDlp(info);
  const subtitles = extractSubtitleTracks(info);

  let safeThumb: string | null = null;
  if (info.thumbnail) {
    try {
      await validateExternalUrl(info.thumbnail);
      safeThumb = info.thumbnail;
    } catch {
      safeThumb = null;
    }
  }

  return {
    sourceUrl: parsedUrl.toString(),
    title: info.title?.trim() || parsedJson.title?.trim() || 'Untitled Video',
    author: info.uploader?.trim() || info.channel?.trim() || parsedUrl.hostname.replace(/^www\./, ''),
    platform: getPlatformName(parsedUrl, info.extractor_key || parsedJson.extractor_key),
    durationSeconds: typeof info.duration === 'number' ? Math.round(info.duration) : null,
    thumbnailUrl: safeThumb,
    previewVideoUrl: null,
    qualities,
    ...(subtitles.length > 0 ? { subtitles } : {}),
  };
}

export async function inspectPlaylistUrl(rawUrl: string): Promise<{
  title: string;
  entries: PlaylistEntry[];
}> {
  const parsedUrl = await validateExternalUrl(rawUrl);
  const normalizedUrl = normalizeShareUrl(parsedUrl);
  const ytDlpBin = await ensureYtDlp();

  let stdout = '';
  try {
    const result = await execFileAsync(
      ytDlpBin,
      [
        ...getYtDlpBaseArgs(),
        '--flat-playlist',
        '--dump-single-json',
        '--playlist-end',
        '15',
        '--no-warnings',
        '--skip-download',
        '--socket-timeout',
        '9',
        '--no-check-certificates',
        '--',
        normalizedUrl.toString(),
      ],
      {
        timeout: 18000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    stdout = result.stdout;
  } catch (err) {
    const rawText = extractYtDlpErrorText(err);
    if (rawText.includes('does not exist') || rawText.includes('Private') || rawText.includes('unavailable')) {
      throw new Error('This playlist is private or does not exist.');
    }
    throw new Error('Could not load playlist entries. Please check the link and try again.');
  }

  const parsedJson = JSON.parse(stdout) as {
    title?: string;
    entries?: Array<{
      id?: string;
      title?: string;
      url?: string;
      webpage_url?: string;
      duration?: number;
      ie_key?: string;
    }>;
  };

  const rawEntries = Array.isArray(parsedJson.entries) ? parsedJson.entries : [];
  const entries: PlaylistEntry[] = [];

  for (const item of rawEntries.slice(0, 15)) {
    let entryUrl = item.webpage_url || item.url || '';
    if (!entryUrl && item.id && normalizedUrl.hostname.includes('youtube')) {
      entryUrl = `https://www.youtube.com/watch?v=${item.id}`;
    } else if (entryUrl && !entryUrl.startsWith('http') && normalizedUrl.hostname.includes('youtube')) {
      entryUrl = `https://www.youtube.com/watch?v=${entryUrl}`;
    }
    if (!entryUrl.startsWith('http')) continue;
    try {
      await validateExternalUrl(entryUrl);
      entries.push({
        title: item.title?.trim() || `Video ${entries.length + 1}`,
        url: entryUrl,
        durationSeconds: typeof item.duration === 'number' && item.duration > 0 ? Math.round(item.duration) : null,
      });
    } catch {
      // Skip invalid entries
    }
  }

  if (entries.length === 0) {
    throw new Error('Could not find playable videos in this playlist link.');
  }

  return {
    title: parsedJson.title?.trim() || 'Playlist',
    entries,
  };
}

export async function scanPageMedia(rawUrl: string): Promise<{
  pageTitle: string;
  assets: ScannedPageAsset[];
}> {
  const originalUrl = await validateExternalUrl(rawUrl);
  const normalizedUrl = normalizeShareUrl(originalUrl);
  await validateExternalUrl(normalizedUrl.toString());

  const probe = await probeDirectOrHtml(originalUrl, normalizedUrl, 7000);
  if (probe.directResult) {
    const q = probe.directResult.qualities[0];
    return {
      pageTitle: probe.directResult.title,
      assets: [
        {
          id: crypto.randomUUID(),
          title: probe.directResult.title,
          kind: probe.directResult.kind || 'video',
          ext: q?.ext || 'mp4',
          url: q?.directUrl || probe.directResult.sourceUrl,
        },
      ],
    };
  }

  let html = probe.prefetchedHtml;
  const finalPageUrl = new URL(probe.finalUrl || normalizedUrl.toString());
  if (!html) {
    const res = await fetchWithBrowserHeaders(finalPageUrl.toString(), 7000, {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || (!ct.includes('text/html') && !ct.includes('xhtml'))) {
      void res.body?.cancel();
      throw new Error('Could not read webpage content to scan for media.');
    }
    html = (await res.text()).slice(0, 1_500_000);
  }

  const $ = cheerio.load(html);
  const pageTitle =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').text().trim() ||
    finalPageUrl.hostname;

  const rawCandidates: Array<{ url: string; title?: string; kindHint?: 'video' | 'audio' | 'pdf' }> = [];

  for (const sel of [
    'meta[property="og:video:secure_url"]',
    'meta[property="og:video:url"]',
    'meta[property="og:video"]',
    'meta[name="twitter:player:stream"]',
    'meta[itemprop="contentUrl"]',
  ]) {
    const val = $(sel).attr('content')?.trim();
    if (val) rawCandidates.push({ url: val, title: pageTitle, kindHint: 'video' });
  }

  const citationPdf = $('meta[name="citation_pdf_url"]').attr('content')?.trim();
  if (citationPdf) {
    rawCandidates.push({ url: citationPdf, title: `${pageTitle} (PDF)`, kindHint: 'pdf' });
  }

  $('video, audio').each((idx, el) => {
    const isAudio = el.tagName === 'audio';
    const label = $(el).attr('title')?.trim() || $(el).attr('aria-label')?.trim() || `${pageTitle} #${idx + 1}`;
    for (const attr of ['src', 'data-src', 'data-video', 'data-hls', 'data-mp4', 'data-file']) {
      const val = $(el).attr(attr)?.trim();
      if (val) rawCandidates.push({ url: val, title: label, kindHint: isAudio ? 'audio' : 'video' });
    }
    $(el)
      .find('source')
      .each((__, sEl) => {
        for (const attr of ['src', 'data-src', 'data-video', 'data-hls', 'data-mp4']) {
          const val = $(sEl).attr(attr)?.trim();
          if (val) rawCandidates.push({ url: val, title: label, kindHint: isAudio ? 'audio' : 'video' });
        }
      });
  });

  $('a[href], embed[src], object[data], iframe[src]').each((_, el) => {
    const raw =
      $(el).attr('href')?.trim() ||
      $(el).attr('src')?.trim() ||
      $(el).attr('data')?.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('javascript:') || raw.startsWith('mailto:')) {
      return;
    }
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    const lower = raw.toLowerCase();

    if (/\.pdf(?:$|\?|#)/i.test(lower) || (el.tagName === 'a' && /\bdownload pdf\b|\bview pdf\b/i.test(text.toLowerCase()))) {
      rawCandidates.push({ url: raw, title: text || undefined, kindHint: 'pdf' });
      return;
    }
    if (/\.(?:mp4|webm|m3u8|mov|m4v)(?:$|\?|#)/i.test(lower)) {
      rawCandidates.push({ url: raw, title: text || undefined, kindHint: 'video' });
      return;
    }
    if (/\.(?:mp3|m4a|wav|ogg|aac)(?:$|\?|#)/i.test(lower)) {
      rawCandidates.push({ url: raw, title: text || undefined, kindHint: 'audio' });
      return;
    }
    if (
      el.tagName === 'iframe' &&
      !isLikelyAdIframe(raw) &&
      /(?:youtube\.com\/embed|player\.vimeo\.com|dailymotion\.com\/embed|loom\.com\/embed|streamable\.com|twitch\.tv)/i.test(
        lower,
      )
    ) {
      rawCandidates.push({ url: raw, title: $(el).attr('title')?.trim() || pageTitle, kindHint: 'video' });
    }
  });

  $('script[type="application/ld+json"]').each((_, el) => {
    const rawJson = $(el).html()?.trim();
    if (!rawJson) return;
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      const walk = (node: unknown, depth = 0) => {
        if (!node || depth > 5) return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item, depth + 1);
          return;
        }
        if (typeof node !== 'object') return;
        const obj = node as Record<string, unknown>;
        const nodeName = typeof obj.name === 'string' ? obj.name.trim() : undefined;
        for (const key of ['contentUrl', 'embedUrl', 'encodingUrl']) {
          const val = obj[key];
          if (typeof val === 'string' && val.startsWith('http')) {
            rawCandidates.push({ url: val, title: nodeName || pageTitle, kindHint: 'video' });
          }
        }
        for (const val of Object.values(obj)) {
          if (val && typeof val === 'object') walk(val, depth + 1);
        }
      };
      walk(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  const unescapedHtml = unescapeJsonString(html);
  const inlineMedia = unescapedHtml.match(
    /https?:\/\/[^"'\s<>\\]+\.(?:mp4|webm|m3u8|mov|mp3|m4a|pdf)(?:\?[^"'\s<>\\]*)?/gi,
  );
  if (inlineMedia) {
    for (const m of inlineMedia.slice(0, 20)) {
      rawCandidates.push({ url: m });
    }
  }

  const assets: ScannedPageAsset[] = [];
  const seenUrls = new Set<string>();

  for (const item of rawCandidates) {
    if (assets.length >= 25) break;
    try {
      const cleaned = item.url.trim();
      if (!cleaned || cleaned.startsWith('blob:') || cleaned.startsWith('data:')) continue;
      const absUrl = normalizeShareUrl(new URL(cleaned, finalPageUrl)).toString();
      if (seenUrls.has(absUrl)) continue;
      await validateExternalUrl(absUrl);

      const urlObj = new URL(absUrl);
      const extFromPath = getExtFromPath(urlObj.pathname);
      const kind: 'video' | 'audio' | 'pdf' =
        item.kindHint ||
        (extFromPath === 'pdf'
          ? 'pdf'
          : DIRECT_AUDIO_EXTS.has(extFromPath)
            ? 'audio'
            : 'video');
      const ext =
        extFromPath ||
        (kind === 'pdf' ? 'pdf' : kind === 'audio' ? 'mp3' : 'mp4');

      const rawName = decodeURIComponent(urlObj.pathname.split('/').pop() || '')
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();

      seenUrls.add(absUrl);
      assets.push({
        id: crypto.randomUUID(),
        title: (item.title && item.title.length >= 2 ? item.title : rawName || pageTitle).slice(0, 120),
        kind,
        ext: ext === 'm3u8' ? 'mp4' : ext,
        url: absUrl,
      });
    } catch {
      // Skip invalid or unsafe URLs
    }
  }

  return { pageTitle, assets };
}

async function extractFromHtml(
  parsedUrl: URL,
  prefetchedHtml: string | null,
  depth = 0,
): Promise<VideoInspectResult | null> {
  try {
    let html = prefetchedHtml;
    if (!html) {
      const res = await fetchWithBrowserHeaders(parsedUrl.toString(), 6500, {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || (!contentType.includes('text/html') && !contentType.includes('xhtml'))) {
        void res.body?.cancel();
        return null;
      }
      html = (await res.text()).slice(0, 1_500_000);
    }

    const $ = cheerio.load(html);
    const pageTitle =
      $('meta[property="og:title"]').attr('content')?.trim() ||
      $('meta[name="twitter:title"]').attr('content')?.trim() ||
      $('title').text().trim() ||
      'Web Media';

    const thumbRaw =
      $('meta[property="og:image"]').attr('content')?.trim() ||
      $('meta[name="twitter:image"]').attr('content')?.trim() ||
      $('video').first().attr('poster')?.trim() ||
      null;

    let thumbnailUrl: string | null = null;
    if (thumbRaw) {
      try {
        const resolvedThumb = new URL(thumbRaw, parsedUrl).toString();
        await validateExternalUrl(resolvedThumb);
        thumbnailUrl = resolvedThumb;
      } catch {
        thumbnailUrl = null;
      }
    }

    const candidates: string[] = [];
    const metaSelectors = [
      'meta[property="og:video:secure_url"]',
      'meta[property="og:video:url"]',
      'meta[property="og:video"]',
      'meta[name="twitter:player:stream"]',
      'meta[itemprop="contentUrl"]',
    ];
    for (const sel of metaSelectors) {
      const val = $(sel).attr('content')?.trim();
      if (val) candidates.push(val);
    }

    $('video, audio').each((_, el) => {
      for (const attr of ['src', 'data-src', 'data-video', 'data-hls', 'data-mp4', 'data-file']) {
        const val = $(el).attr(attr)?.trim();
        if (val) candidates.push(val);
      }
      $(el)
        .find('source')
        .each((__, sourceEl) => {
          for (const attr of ['src', 'data-src', 'data-video', 'data-hls', 'data-mp4']) {
            const val = $(sourceEl).attr(attr)?.trim();
            if (val) candidates.push(val);
          }
        });
    });

    // Scan JSON-LD & inline scripts for both plain and escaped video URLs
    const unescapedHtml = unescapeJsonString(html);

    $('script[type="application/ld+json"]').each((_, el) => {
      const text = unescapeJsonString($(el).text());
      if (!text) return;
      const matches = text.match(/https?:\/\/[^"'\s<>]+\.(?:mp4|webm|m3u8|mov|m4v|mp3|m4a)(?:\?[^"'\s<>]*)?/gi);
      if (matches) candidates.push(...matches.slice(0, 6));
    });

    // Common JSON & JS player property names (Facebook, TikTok, JWPlayer, Video.js, Plyr, Next.js, etc.)
    const jsonKeyRegex =
      /["']?(?:playable_url_quality_hd|playable_url|hd_src_no_ratelimit|hd_src|sd_src_no_ratelimit|sd_src|browser_native_hd_url|browser_native_sd_url|hls_url|stream_url|video_url|mp4_url|contentUrl|file|hls|src)["']?\s*:\s*["']((?:https?:)?\/\/[^"'\\]+|\/[^"'\\]+\.(?:mp4|m3u8|webm|mov)(?:\?[^"'\\]*)?)["']/gi;
    let keyMatch: RegExpExecArray | null;
    while ((keyMatch = jsonKeyRegex.exec(unescapedHtml)) !== null) {
      if (keyMatch[1]) {
        candidates.push(keyMatch[1]);
      }
      if (candidates.length >= 25) break;
    }

    // Generic scan across unescaped HTML/scripts for absolute, protocol-relative, or quoted relative video paths
    const genericMatches = unescapedHtml.match(
      /(?:https?:)?\/\/[^"'\s<>]+\.(?:mp4|webm|m3u8|m4v|mov)(?:\?[^"'\s<>]*)?/gi,
    );
    if (genericMatches) {
      candidates.push(...genericMatches.slice(0, 10));
    }

    const relMatches = unescapedHtml.match(
      /["'](\/[^"'\s<>]+\.(?:mp4|webm|m3u8|m4v|mov)(?:\?[^"'\s<>]*)?)["']/gi,
    );
    if (relMatches) {
      for (const m of relMatches.slice(0, 6)) {
        candidates.push(m.slice(1, -1));
      }
    }

    const uniqueMediaUrls = new Set<string>();
    for (const candidate of candidates) {
      try {
        const cleaned = candidate.trim();
        if (!cleaned || cleaned.startsWith('blob:') || cleaned.startsWith('data:')) continue;
        const absUrl = new URL(cleaned, parsedUrl).toString();
        await validateExternalUrl(absUrl);
        const lower = absUrl.toLowerCase();
        if (!lower.endsWith('.html') && !lower.endsWith('.htm') && !lower.endsWith('.js')) {
          uniqueMediaUrls.add(absUrl);
        }
      } catch {
        // Ignore invalid or blocked candidate URLs
      }
    }

    if (uniqueMediaUrls.size > 0) {
      const primaryUrl = Array.from(uniqueMediaUrls)[0];
      const primaryExt = getExtFromPath(new URL(primaryUrl).pathname) || 'mp4';
      const probe = await probeMediaWithFfprobe(primaryUrl, parsedUrl.toString());

      const qualities = buildDirectAndTranscodeQualities({
        mediaUrl: primaryUrl,
        ext: primaryExt,
        isAudioOnly: false,
        filesizeBytes: probe?.sizeBytes ?? null,
        probe,
      });

      const extraUrls = Array.from(uniqueMediaUrls).slice(1, 4);
      extraUrls.forEach((mediaUrl, index) => {
        const ext = getExtFromPath(new URL(mediaUrl).pathname) || 'mp4';
        const isHls = ext === 'm3u8';
        qualities.push({
          id: `embedded-alt-${index}`,
          label: `Alternate Stream ${index + 2}`,
          resolution: isHls ? 'Stream' : 'Alt',
          height: 480,
          ext: isHls ? 'mp4' : ext,
          formatSelector: isHls ? 'best' : 'direct',
          filesizeBytes: null,
          hasVideo: true,
          hasAudio: true,
          fps: null,
          strategy: isHls ? 'ytdlp' : 'direct',
          directUrl: mediaUrl,
          durationSeconds: probe?.durationSeconds ?? null,
        });
      });

      return {
        sourceUrl: parsedUrl.toString(),
        title: pageTitle,
        author: parsedUrl.hostname.replace(/^www\./, ''),
        platform: parsedUrl.hostname.replace(/^www\./, ''),
        durationSeconds: probe?.durationSeconds ?? null,
        thumbnailUrl,
        previewVideoUrl: primaryExt !== 'm3u8' ? primaryUrl : null,
        qualities,
      };
    }

    // Check embedded video iframes (1 level deep)
    if (depth === 0) {
      const iframeCandidates = new Set<string>();
      $('iframe').each((_, el) => {
        for (const attr of ['src', 'data-src', 'data-lazy-src']) {
          const raw = $(el).attr(attr)?.trim();
          if (!raw || raw.startsWith('about:') || raw.startsWith('javascript:')) continue;
          try {
            const abs = new URL(raw, parsedUrl).toString();
            if (!isLikelyAdIframe(abs)) {
              iframeCandidates.add(abs);
            }
          } catch {
            // Ignore
          }
        }
      });
      $('meta[name="twitter:player"], meta[itemprop="embedUrl"]').each((_, el) => {
        const raw = $(el).attr('content')?.trim();
        if (raw) {
          try {
            const abs = new URL(raw, parsedUrl).toString();
            if (!isLikelyAdIframe(abs)) iframeCandidates.add(abs);
          } catch {
            // Ignore
          }
        }
      });

      const iframeList = Array.from(iframeCandidates).slice(0, 3);
      for (const iframeUrlStr of iframeList) {
        try {
          const iframeUrl = await validateExternalUrl(iframeUrlStr);
          // Try yt-dlp, platform fallbacks, or direct HTML inspection on the embedded player URL
          const [ytOutcome, platformOutcome, htmlOutcome] = await Promise.allSettled([
            runYtDlpInspect(iframeUrl, 9000),
            runPlatformFallbacks(iframeUrl),
            extractFromHtml(iframeUrl, null, 1),
          ]);
          if (ytOutcome.status === 'fulfilled') {
            return {
              ...ytOutcome.value,
              title:
                ytOutcome.value.title !== 'Untitled Video'
                  ? ytOutcome.value.title
                  : pageTitle,
              thumbnailUrl: ytOutcome.value.thumbnailUrl || thumbnailUrl,
            };
          }
          if (platformOutcome.status === 'fulfilled' && platformOutcome.value) {
            return {
              ...platformOutcome.value,
              title: pageTitle !== 'Web Media' ? pageTitle : platformOutcome.value.title,
              thumbnailUrl: platformOutcome.value.thumbnailUrl || thumbnailUrl,
            };
          }
          if (htmlOutcome.status === 'fulfilled' && htmlOutcome.value) {
            return {
              ...htmlOutcome.value,
              title: pageTitle !== 'Web Media' ? pageTitle : htmlOutcome.value.title,
              thumbnailUrl: htmlOutcome.value.thumbnailUrl || thumbnailUrl,
            };
          }
        } catch {
          // Try next iframe
        }
      }
    }

    // Check for embedded or linked PDF documents on the page (probe top 3 in parallel, max 4s)
    const pdfCandidates: string[] = [];
    const citationPdf = $('meta[name="citation_pdf_url"]').attr('content')?.trim();
    if (citationPdf) pdfCandidates.push(citationPdf);
    $('embed[type="application/pdf"], object[type="application/pdf"], iframe, a[href]').each((_, el) => {
      const raw =
        $(el).attr('src')?.trim() ||
        $(el).attr('data')?.trim() ||
        $(el).attr('href')?.trim();
      if (!raw) return;
      const linkText = $(el).text().trim().toLowerCase();
      if (/\.pdf(?:$|\?|#)/i.test(raw) || (el.tagName === 'a' && /\bdownload pdf\b|\bview pdf\b/i.test(linkText))) {
        pdfCandidates.push(raw);
      }
    });

    const uniquePdfUrls: URL[] = [];
    const seenPdf = new Set<string>();
    for (const candidate of pdfCandidates) {
      if (uniquePdfUrls.length >= 3) break;
      try {
        const abs = normalizeShareUrl(new URL(candidate, parsedUrl));
        if (!seenPdf.has(abs.toString())) {
          await validateExternalUrl(abs.toString());
          seenPdf.add(abs.toString());
          uniquePdfUrls.push(abs);
        }
      } catch {
        // Ignore
      }
    }

    if (uniquePdfUrls.length > 0) {
      const pdfChecks = await Promise.allSettled(
        uniquePdfUrls.map((pdfUrl) => probeDirectOrHtml(pdfUrl, pdfUrl, 4000)),
      );
      for (const check of pdfChecks) {
        if (check.status === 'fulfilled' && check.value.directResult?.kind === 'pdf') {
          return {
            ...check.value.directResult,
            title: pageTitle !== 'Web Media' ? pageTitle : check.value.directResult.title,
          };
        }
      }
    }

    return null;
  } catch {
    return null;
  }
}

function getYtDlpBaseArgs(): string[] {
  const args: string[] = ['--user-agent', BROWSER_USER_AGENT, '--geo-bypass'];
  if (fs.existsSync('/usr/local/bin/node')) {
    args.push('--js-runtimes', 'node:/usr/local/bin/node');
  }
  if (fs.existsSync('/usr/bin/ffmpeg')) {
    args.push('--ffmpeg-location', '/usr/bin/ffmpeg');
  }
  const cookiesPath = process.env.YTDLP_COOKIES_FILE;
  if (cookiesPath && fs.existsSync(cookiesPath)) {
    args.push('--cookies', cookiesPath);
  }
  return args;
}

function extractYtDlpErrorText(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const anyErr = err as { message?: string; stderr?: string };
  return `${anyErr.message || ''}\n${anyErr.stderr || ''}`;
}

async function verifyDirectStreamReachable(streamUrl: string): Promise<boolean> {
  try {
    await validateExternalUrl(streamUrl);
    const res = await safeFetch(streamUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(4000),
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Range: 'bytes=0-63',
      },
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    void res.body?.cancel();
    return res.ok && !ct.includes('text/html') && !ct.includes('text/plain');
  } catch {
    return false;
  }
}

async function tryVimeoFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const host = parsedUrl.hostname.toLowerCase();
  if (!host.includes('vimeo.com')) return null;

  const match =
    parsedUrl.pathname.match(/\/video\/(\d+)/) ||
    parsedUrl.pathname.match(/\/(\d{6,12})(?:$|\/)/);
  if (!match?.[1]) return null;

  const videoId = match[1];
  const hashParam =
    parsedUrl.searchParams.get('h') ||
    parsedUrl.pathname.match(new RegExp(`/${videoId}/([a-zA-Z0-9]+)`))?.[1];

  try {
    const configUrl = hashParam
      ? `https://player.vimeo.com/video/${videoId}/config?h=${encodeURIComponent(hashParam)}`
      : `https://player.vimeo.com/video/${videoId}/config`;

    const res = await safeFetch(configUrl, {
      signal: AbortSignal.timeout(6000),
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Referer: 'https://vimeo.com/',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;

    const cfg = (await res.json()) as {
      video?: {
        title?: string;
        duration?: number;
        owner?: { name?: string };
        thumbs?: Record<string, string>;
      };
      request?: {
        files?: {
          progressive?: Array<{ url?: string; height?: number; width?: number; fps?: number }>;
          hls?: { default_cdn?: string; cdns?: Record<string, { url?: string }> };
        };
      };
    };

    const title = cfg.video?.title?.trim() || `Vimeo Video ${videoId}`;
    const author = cfg.video?.owner?.name?.trim() || 'Vimeo';
    const duration = typeof cfg.video?.duration === 'number' ? Math.round(cfg.video.duration) : null;
    const thumbs = cfg.video?.thumbs || {};
    const rawThumb = thumbs['1280'] || thumbs['960'] || thumbs['640'] || thumbs.base || null;
    let safeThumb: string | null = null;
    if (rawThumb) {
      try {
        await validateExternalUrl(rawThumb);
        safeThumb = rawThumb;
      } catch {
        safeThumb = null;
      }
    }

    const progressive = Array.isArray(cfg.request?.files?.progressive)
      ? cfg.request!.files!.progressive
      : [];
    const options: QualityOption[] = [];

    const sortedProg = [...progressive]
      .filter((p) => typeof p.url === 'string' && p.url.startsWith('http'))
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    for (const p of sortedProg) {
      try {
        await validateExternalUrl(p.url!);
      } catch {
        continue;
      }
      const h = p.height || 720;
      options.push({
        id: `vimeo-prog-${h}`,
        label: h >= 1080 ? '1080p Full HD' : h >= 720 ? '720p HD' : `${h}p`,
        resolution: `${h}p`,
        height: h,
        ext: 'mp4',
        formatSelector: 'direct',
        filesizeBytes: null,
        hasVideo: true,
        hasAudio: true,
        fps: typeof p.fps === 'number' ? Math.round(p.fps) : null,
        strategy: 'direct',
        directUrl: p.url,
        durationSeconds: duration,
      });
    }

    const defaultCdn = cfg.request?.files?.hls?.default_cdn;
    const hlsUrl =
      (defaultCdn && cfg.request?.files?.hls?.cdns?.[defaultCdn]?.url) ||
      Object.values(cfg.request?.files?.hls?.cdns || {})[0]?.url;

    if (options.length === 0 && hlsUrl && !hlsUrl.includes('/drm/')) {
      await validateExternalUrl(hlsUrl);
      try {
        const hlsInspect = await runYtDlpInspect(new URL(hlsUrl), 10000);
        const fixedQualities = hlsInspect.qualities.map((q) => ({
          ...q,
          directUrl: hlsUrl,
        }));
        return {
          sourceUrl: parsedUrl.toString(),
          title,
          author,
          platform: 'Vimeo',
          durationSeconds: duration,
          thumbnailUrl: safeThumb,
          previewVideoUrl: null,
          qualities: fixedQualities,
        };
      } catch {
        options.push({
          id: 'vimeo-hls-best',
          label: 'Best Available Video',
          resolution: 'Auto HD',
          height: 1080,
          ext: 'mp4',
          formatSelector: 'bestvideo+bestaudio/best',
          filesizeBytes: null,
          hasVideo: true,
          hasAudio: true,
          fps: null,
          strategy: 'ytdlp',
          directUrl: hlsUrl,
          durationSeconds: duration,
        });
      }
    }

    if (options.length === 0) return null;

    if (options[0]?.directUrl && options[0].strategy === 'direct') {
      options.push({
        id: 'vimeo-audio-mp3',
        label: 'Audio Only (MP3)',
        resolution: 'Audio',
        height: 0,
        ext: 'mp3',
        formatSelector: 'ffmpeg-mp3',
        filesizeBytes: null,
        hasVideo: false,
        hasAudio: true,
        fps: null,
        strategy: 'ffmpeg',
        directUrl: options[0].directUrl,
        durationSeconds: duration,
      });
    }

    return {
      sourceUrl: parsedUrl.toString(),
      title,
      author,
      platform: 'Vimeo',
      durationSeconds: duration,
      thumbnailUrl: safeThumb,
      previewVideoUrl: options[0]?.strategy === 'direct' ? options[0].directUrl || null : null,
      qualities: options,
    };
  } catch {
    return null;
  }
}

async function tryTikTokFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const host = parsedUrl.hostname.toLowerCase();
  if (!host.includes('tiktok.com')) return null;

  try {
    const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(parsedUrl.toString())}&hd=1`;
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(6500),
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      code?: number;
      data?: {
        title?: string;
        duration?: number;
        cover?: string;
        play?: string;
        hdplay?: string;
        music?: string;
        size?: number;
        hd_size?: number;
        author?: { nickname?: string; unique_id?: string };
      };
    };

    const data = json.data;
    if (json.code !== 0 || !data || (!data.hdplay && !data.play)) {
      return null;
    }

    const duration = typeof data.duration === 'number' && data.duration > 0 ? Math.round(data.duration) : null;
    const qualities: QualityOption[] = [];

    if (data.hdplay) {
      try {
        await validateExternalUrl(data.hdplay);
        qualities.push({
          id: 'tiktok-hd',
          label: '1080p HD (No Watermark)',
          resolution: '1080p',
          height: 1080,
          ext: 'mp4',
          formatSelector: 'direct',
          filesizeBytes: typeof data.hd_size === 'number' && data.hd_size > 0 ? data.hd_size : null,
          hasVideo: true,
          hasAudio: true,
          fps: null,
          strategy: 'direct',
          directUrl: data.hdplay,
          durationSeconds: duration,
        });
      } catch {
        // Ignore invalid HD URL
      }
    }

    if (data.play && data.play !== data.hdplay) {
      try {
        await validateExternalUrl(data.play);
        qualities.push({
          id: 'tiktok-sd',
          label: '720p Standard (No Watermark)',
          resolution: '720p',
          height: 720,
          ext: 'mp4',
          formatSelector: 'direct',
          filesizeBytes: typeof data.size === 'number' && data.size > 0 ? data.size : null,
          hasVideo: true,
          hasAudio: true,
          fps: null,
          strategy: 'direct',
          directUrl: data.play,
          durationSeconds: duration,
        });
      } catch {
        // Ignore invalid SD URL
      }
    }

    if (data.music) {
      try {
        await validateExternalUrl(data.music);
        qualities.push({
          id: 'tiktok-mp3',
          label: 'Audio Only (MP3)',
          resolution: 'Audio',
          height: 0,
          ext: 'mp3',
          formatSelector: 'direct',
          filesizeBytes: null,
          hasVideo: false,
          hasAudio: true,
          fps: null,
          strategy: 'direct',
          directUrl: data.music,
          durationSeconds: duration,
        });
      } catch {
        // Ignore invalid music URL
      }
    }

    if (qualities.length === 0) return null;

    let safeThumb: string | null = null;
    if (data.cover) {
      try {
        await validateExternalUrl(data.cover);
        safeThumb = data.cover;
      } catch {
        safeThumb = null;
      }
    }

    return {
      sourceUrl: parsedUrl.toString(),
      title: data.title?.trim() || 'TikTok Video',
      author: data.author?.nickname || data.author?.unique_id || 'TikTok Creator',
      platform: 'TikTok',
      durationSeconds: duration,
      thumbnailUrl: safeThumb,
      previewVideoUrl: qualities[0]?.directUrl || null,
      qualities,
    };
  } catch {
    return null;
  }
}

async function tryTwitterFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const host = parsedUrl.hostname.toLowerCase();
  if (!host.includes('twitter.com') && !host.includes('x.com')) return null;

  const statusMatch = parsedUrl.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (!statusMatch) return null;
  const [, user, statusId] = statusMatch;

  for (const endpoint of [
    `https://api.vxtwitter.com/${encodeURIComponent(user)}/status/${statusId}`,
    `https://api.fxtwitter.com/${encodeURIComponent(user)}/status/${statusId}`,
  ]) {
    try {
      const res = await fetch(endpoint, {
        signal: AbortSignal.timeout(5500),
        headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        text?: string;
        user_name?: string;
        media_extended?: Array<{
          type?: string;
          url?: string;
          thumbnail_url?: string;
          duration_millis?: number;
          size?: { width?: number; height?: number };
        }>;
        tweet?: {
          text?: string;
          author?: { name?: string };
          media?: {
            videos?: Array<{
              url?: string;
              thumbnail_url?: string;
              duration?: number;
              width?: number;
              height?: number;
            }>;
          };
        };
      };

      const vxMedia = json.media_extended?.find((m) => m.type === 'video' || m.type === 'gif');
      const fxMedia = json.tweet?.media?.videos?.[0];
      const videoUrl = vxMedia?.url || fxMedia?.url;
      if (!videoUrl) continue;

      await validateExternalUrl(videoUrl);
      const duration = vxMedia?.duration_millis
        ? Math.round(vxMedia.duration_millis / 1000)
        : fxMedia?.duration
          ? Math.round(fxMedia.duration)
          : null;
      const rawThumb = vxMedia?.thumbnail_url || fxMedia?.thumbnail_url || null;
      let safeThumb: string | null = null;
      if (rawThumb) {
        try {
          await validateExternalUrl(rawThumb);
          safeThumb = rawThumb;
        } catch {
          safeThumb = null;
        }
      }

      const probe = await probeMediaWithFfprobe(videoUrl, parsedUrl.toString());
      const qualities = buildDirectAndTranscodeQualities({
        mediaUrl: videoUrl,
        ext: 'mp4',
        isAudioOnly: false,
        filesizeBytes: probe?.sizeBytes ?? null,
        probe,
      });

      const title =
        (json.text || json.tweet?.text || '').replace(/https?:\/\/\S+/g, '').trim().slice(0, 120) ||
        `X Video by ${user}`;

      return {
        sourceUrl: parsedUrl.toString(),
        title,
        author: json.user_name || json.tweet?.author?.name || user,
        platform: 'X (Twitter)',
        durationSeconds: duration ?? probe?.durationSeconds ?? null,
        thumbnailUrl: safeThumb,
        previewVideoUrl: videoUrl,
        qualities,
      };
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

async function tryRedditFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const host = parsedUrl.hostname.toLowerCase();
  if (!host.includes('reddit.com')) return null;

  try {
    const cleanPath = parsedUrl.pathname.replace(/\/$/, '');
    const jsonUrl = `https://www.reddit.com${cleanPath}.json`;
    const res = await safeFetch(jsonUrl, {
      signal: AbortSignal.timeout(5500),
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;

    const listings = (await res.json()) as Array<{
      data?: {
        children?: Array<{
          data?: {
            title?: string;
            author?: string;
            thumbnail?: string;
            secure_media?: {
              reddit_video?: {
                fallback_url?: string;
                hls_url?: string;
                height?: number;
                duration?: number;
              };
            };
          };
        }>;
      };
    }>;

    const post = listings?.[0]?.data?.children?.[0]?.data;
    const rVid = post?.secure_media?.reddit_video;
    const hlsUrl = rVid?.hls_url;
    const fallbackUrl = rVid?.fallback_url;
    if (!hlsUrl && !fallbackUrl) return null;

    if (hlsUrl) {
      await validateExternalUrl(hlsUrl);
      try {
        const hlsInspect = await runYtDlpInspect(new URL(hlsUrl), 9000);
        return {
          ...hlsInspect,
          sourceUrl: parsedUrl.toString(),
          title: post?.title?.trim() || hlsInspect.title,
          author: post?.author ? `u/${post.author}` : 'Reddit',
          platform: 'Reddit',
          durationSeconds: rVid?.duration ?? hlsInspect.durationSeconds,
          qualities: hlsInspect.qualities.map((q) => ({ ...q, directUrl: hlsUrl })),
        };
      } catch {
        // Fall through to direct fallback URL
      }
    }

    if (!fallbackUrl) return null;
    await validateExternalUrl(fallbackUrl);
    const probe = await probeMediaWithFfprobe(fallbackUrl, parsedUrl.toString());
    const qualities = buildDirectAndTranscodeQualities({
      mediaUrl: fallbackUrl,
      ext: 'mp4',
      isAudioOnly: false,
      filesizeBytes: probe?.sizeBytes ?? null,
      probe,
    });

    return {
      sourceUrl: parsedUrl.toString(),
      title: post?.title?.trim() || 'Reddit Video',
      author: post?.author ? `u/${post.author}` : 'Reddit',
      platform: 'Reddit',
      durationSeconds: rVid?.duration ?? probe?.durationSeconds ?? null,
      thumbnailUrl: post?.thumbnail?.startsWith('http') ? post.thumbnail : null,
      previewVideoUrl: fallbackUrl,
      qualities,
    };
  } catch {
    return null;
  }
}

function extractYouTubeVideoId(parsedUrl: URL): string | null {
  const host = parsedUrl.hostname.toLowerCase();
  if (host === 'youtu.be') {
    return parsedUrl.pathname.split('/').filter(Boolean)[0] || null;
  }
  if (host.includes('youtube.com')) {
    const vParam = parsedUrl.searchParams.get('v');
    if (vParam) return vParam;
    const pathMatch = parsedUrl.pathname.match(/\/(?:shorts|live|embed|v)\/([a-zA-Z0-9_-]{11})/);
    if (pathMatch?.[1]) return pathMatch[1];
  }
  return null;
}

async function tryYouTubePipedFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const videoId = extractYouTubeVideoId(parsedUrl);
  if (!videoId) return null;

  try {
    const res = await fetch(`https://api.piped.private.coffee/streams/${encodeURIComponent(videoId)}`, {
      signal: AbortSignal.timeout(5500),
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      title?: string;
      uploader?: string;
      duration?: number;
      thumbnailUrl?: string;
      videoStreams?: Array<{
        url?: string;
        quality?: string;
        mimeType?: string;
        videoOnly?: boolean;
        height?: number;
        fps?: number;
      }>;
    };

    const candidates = (data.videoStreams || []).filter(
      (s) => !s.videoOnly && typeof s.url === 'string' && s.url.startsWith('http'),
    );
    if (candidates.length === 0) return null;

    const reachableChecks = await Promise.all(
      candidates.slice(0, 4).map(async (stream) => ({
        stream,
        ok: await verifyDirectStreamReachable(stream.url!),
      })),
    );
    const validStreams = reachableChecks.filter((c) => c.ok).map((c) => c.stream);
    if (validStreams.length === 0) return null;

    const qualities: QualityOption[] = validStreams.map((stream, index) => {
      const qText = stream.quality || 'HD';
      const parsedH = Number.parseInt(qText, 10);
      const height = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : 720;
      const ext = stream.mimeType?.includes('webm') ? 'webm' : 'mp4';
      return {
        id: `yt-piped-${index}`,
        label: qText.toUpperCase() === 'LBRY' ? 'HD Video Mirror (MP4)' : `${qText} (${ext.toUpperCase()})`,
        resolution: qText.toUpperCase() === 'LBRY' ? 'HD' : qText,
        height,
        ext,
        formatSelector: 'direct',
        filesizeBytes: null,
        hasVideo: true,
        hasAudio: true,
        fps: typeof stream.fps === 'number' && stream.fps > 0 ? stream.fps : null,
        strategy: 'direct',
        directUrl: stream.url,
        durationSeconds: typeof data.duration === 'number' ? Math.round(data.duration) : null,
      };
    });

    if (qualities[0]?.directUrl) {
      qualities.push({
        id: 'yt-piped-mp3',
        label: 'Audio Only (MP3)',
        resolution: 'Audio',
        height: 0,
        ext: 'mp3',
        formatSelector: 'ffmpeg-mp3',
        filesizeBytes: null,
        hasVideo: false,
        hasAudio: true,
        fps: null,
        strategy: 'ffmpeg',
        directUrl: qualities[0].directUrl,
        durationSeconds: typeof data.duration === 'number' ? Math.round(data.duration) : null,
      });
    }

    let safeThumb: string | null = null;
    if (data.thumbnailUrl) {
      try {
        await validateExternalUrl(data.thumbnailUrl);
        safeThumb = data.thumbnailUrl;
      } catch {
        safeThumb = null;
      }
    }

    return {
      sourceUrl: parsedUrl.toString(),
      title: data.title?.trim() || 'YouTube Video',
      author: data.uploader?.trim() || 'YouTube',
      platform: 'YouTube',
      durationSeconds: typeof data.duration === 'number' ? Math.round(data.duration) : null,
      thumbnailUrl: safeThumb,
      previewVideoUrl: qualities[0]?.directUrl || null,
      qualities,
    };
  } catch {
    return null;
  }
}

async function tryYouTubeOEmbedFallback(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const videoId = extractYouTubeVideoId(parsedUrl);
  if (!videoId) return null;

  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(parsedUrl.toString())}&format=json`, {
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };

    const title = data.title?.trim() || 'YouTube Video';
    const author = data.author_name?.trim() || 'YouTube';
    let safeThumb: string | null = null;
    if (data.thumbnail_url) {
      try {
        await validateExternalUrl(data.thumbnail_url);
        safeThumb = data.thumbnail_url;
      } catch {
        safeThumb = null;
      }
    }

    const embedUrl = `https://www.youtube.com/embed/${videoId}`;
    const thumbBest = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;

    const qualities: QualityOption[] = [
      {
        id: 'yt-oembed-hd',
        label: 'Best Available HD (YouTube)',
        resolution: '1080p',
        height: 1080,
        ext: 'mp4',
        formatSelector: 'bestvideo+bestaudio/best',
        filesizeBytes: null,
        hasVideo: true,
        hasAudio: true,
        fps: null,
        strategy: 'ytdlp',
        directUrl: parsedUrl.toString(),
        durationSeconds: null,
      },
      {
        id: 'yt-oembed-mp3',
        label: 'Audio Only (MP3)',
        resolution: 'Audio',
        height: 0,
        ext: 'mp3',
        formatSelector: 'bestaudio/best',
        filesizeBytes: null,
        hasVideo: false,
        hasAudio: true,
        fps: null,
        strategy: 'ytdlp',
        directUrl: parsedUrl.toString(),
        durationSeconds: null,
      },
    ];

    return {
      sourceUrl: parsedUrl.toString(),
      title,
      author,
      platform: 'YouTube',
      durationSeconds: null,
      thumbnailUrl: safeThumb || thumbBest,
      previewVideoUrl: embedUrl,
      qualities,
    };
  } catch {
    return null;
  }
}

async function runPlatformFallbacks(parsedUrl: URL): Promise<VideoInspectResult | null> {
  return (
    (await tryVimeoFallback(parsedUrl)) ||
    (await tryTikTokFallback(parsedUrl)) ||
    (await tryTwitterFallback(parsedUrl)) ||
    (await tryRedditFallback(parsedUrl)) ||
    (await tryYouTubePipedFallback(parsedUrl)) ||
    (await tryYouTubeOEmbedFallback(parsedUrl))
  );
}

export async function inspectVideoUrl(rawUrl: string): Promise<VideoInspectResult> {
  const originalParsed = await validateExternalUrl(rawUrl);
  const normalizedUrl = normalizeShareUrl(originalParsed);
  if (normalizedUrl.toString() !== originalParsed.toString()) {
    await validateExternalUrl(normalizedUrl.toString());
  }

  const isKnownPlatform = isKnownYtDlpPlatform(normalizedUrl);
  const pathExt = getExtFromPath(normalizedUrl.pathname);
  const looksLikeDirectFile =
    DIRECT_VIDEO_EXTS.has(pathExt) || DIRECT_AUDIO_EXTS.has(pathExt) || pathExt === 'pdf';

  // Skip pre-fetching webpage HTML on known platforms (yt-dlp & API fallbacks handle them faster directly)
  let prefetchedHtml: string | null = null;
  if (!isKnownPlatform || looksLikeDirectFile) {
    const probeOutcome = await probeDirectOrHtml(originalParsed, normalizedUrl, 5500);
    if (probeOutcome.directResult) {
      return probeOutcome.directResult;
    }
    prefetchedHtml = probeOutcome.prefetchedHtml;
  }

  // Tier 2 + 3: Known platforms run yt-dlp first, then platform API fallbacks + HTML fallback
  if (isKnownPlatform) {
    try {
      return await runYtDlpInspect(normalizedUrl, 16000);
    } catch (ytErr) {
      const platformFallback = await runPlatformFallbacks(normalizedUrl);
      if (platformFallback) {
        return platformFallback;
      }

      const htmlFallback = await extractFromHtml(normalizedUrl, prefetchedHtml);
      if (htmlFallback) {
        return htmlFallback;
      }

      const message = extractYtDlpErrorText(ytErr);
      const isYouTubeHost =
        normalizedUrl.hostname.includes('youtube.com') || normalizedUrl.hostname === 'youtu.be';
      if (message.includes('Sign in to confirm') || message.includes('logged-in')) {
        throw new Error(
          isYouTubeHost
            ? 'YouTube temporarily placed a bot-check lock on this cloud server IP. Direct video links, TikTok, Facebook, Dailymotion, X, Reddit, public Vimeo, embedded sites, and PDFs work immediately.'
            : 'This video requires login, privacy permission, or is DRM-protected on the source platform.',
        );
      }
      if (message.includes('Private video')) {
        throw new Error('This video is private or restricted on the source platform.');
      }
      if (message.includes('Video unavailable')) {
        throw new Error('This video is unavailable or has been removed on the source platform.');
      }
      return {
        sourceUrl: normalizedUrl.toString(),
        title: `Web Media from ${normalizedUrl.hostname}`,
        author: normalizedUrl.hostname,
        platform: normalizedUrl.hostname,
        durationSeconds: null,
        thumbnailUrl: null,
        previewVideoUrl: null,
        qualities: [
          {
            id: 'universal-best',
            label: 'Best Available Media Stream',
            resolution: 'HD',
            height: 720,
            ext: 'mp4',
            formatSelector: 'bestvideo+bestaudio/best',
            filesizeBytes: null,
            hasVideo: true,
            hasAudio: true,
            fps: null,
            strategy: 'ytdlp',
            directUrl: normalizedUrl.toString(),
            durationSeconds: null,
          },
          {
            id: 'universal-mp3',
            label: 'Audio Track Only (MP3)',
            resolution: 'Audio',
            height: 0,
            ext: 'mp3',
            formatSelector: 'ffmpeg-mp3',
            filesizeBytes: null,
            hasVideo: false,
            hasAudio: true,
            fps: null,
            strategy: 'ffmpeg',
            directUrl: normalizedUrl.toString(),
            durationSeconds: null,
          },
          {
            id: 'universal-gif',
            label: 'Animated GIF (Max 15s)',
            resolution: '480p GIF',
            height: 480,
            ext: 'gif',
            formatSelector: 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]/best',
            filesizeBytes: null,
            hasVideo: true,
            hasAudio: false,
            fps: 12,
            strategy: 'ytdlp',
            directUrl: normalizedUrl.toString(),
            durationSeconds: null,
          },
        ],
      };
    }
  }

  // Generic websites: run yt-dlp AND HTML/iframe/PDF extraction in parallel so we never wait 60+ seconds!
  const ytPromise = runYtDlpInspect(normalizedUrl, 13000)
    .then((res) => ({ ok: true as const, res }))
    .catch((err) => ({ ok: false as const, err }));

  const htmlPromise = extractFromHtml(normalizedUrl, prefetchedHtml)
    .then((res) => res)
    .catch(() => null);

  const [htmlOutcome, ytSettled] = await Promise.all([
    htmlPromise,
    // If HTML already returned a rich video/PDF, give yt-dlp up to 2.5s extra for multi-res options, otherwise proceed immediately
    Promise.race([
      ytPromise,
      htmlPromise.then(async (htmlRes) => {
        if (!htmlRes) return ytPromise;
        await new Promise((r) => setTimeout(r, 2500));
        return null;
      }),
    ]),
  ]);

  if (ytSettled && ytSettled.ok) {
    return ytSettled.res;
  }

  if (htmlOutcome) {
    return htmlOutcome;
  }

  const finalYt = ytSettled ?? (await ytPromise);
  if (finalYt.ok) {
    return finalYt.res;
  }

  return {
    sourceUrl: normalizedUrl.toString(),
    title: `Web Media from ${normalizedUrl.hostname}`,
    author: normalizedUrl.hostname,
    platform: normalizedUrl.hostname,
    durationSeconds: null,
    thumbnailUrl: null,
    previewVideoUrl: null,
    qualities: [
      {
        id: 'universal-best',
        label: 'Best Available Media Stream',
        resolution: 'HD',
        height: 720,
        ext: 'mp4',
        formatSelector: 'bestvideo+bestaudio/best',
        filesizeBytes: null,
        hasVideo: true,
        hasAudio: true,
        fps: null,
        strategy: 'ytdlp',
        directUrl: normalizedUrl.toString(),
        durationSeconds: null,
      },
      {
        id: 'universal-mp3',
        label: 'Audio Track Only (MP3)',
        resolution: 'Audio',
        height: 0,
        ext: 'mp3',
        formatSelector: 'ffmpeg-mp3',
        filesizeBytes: null,
        hasVideo: false,
        hasAudio: true,
        fps: null,
        strategy: 'ffmpeg',
        directUrl: normalizedUrl.toString(),
        durationSeconds: null,
      },
      {
        id: 'universal-gif',
        label: 'Animated GIF (Max 15s)',
        resolution: '480p GIF',
        height: 480,
        ext: 'gif',
        formatSelector: 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]/best',
        filesizeBytes: null,
        hasVideo: true,
        hasAudio: false,
        fps: 12,
        strategy: 'ytdlp',
        directUrl: normalizedUrl.toString(),
        durationSeconds: null,
      },
    ],
  };
}

function isJobCancelled(job: InternalJob): boolean {
  return job.status === 'cancelled';
}

function scheduleJobCleanup(job: InternalJob, delayMs: number): void {
  if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
  job.cleanupTimer = setTimeout(async () => {
    jobs.delete(job.id);
    try {
      await fsp.rm(job.jobDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }, delayMs);
}

export async function createDownloadJob(params: {
  url: string;
  formatSelector: string;
  ext: string;
  title: string;
  strategy: 'ytdlp' | 'direct' | 'ffmpeg';
  directUrl?: string;
  targetHeight?: number;
  durationSeconds?: number | null;
  trimStartSeconds?: number | null;
  trimEndSeconds?: number | null;
}): Promise<DownloadJobState> {
  const targetUrl = params.directUrl || params.url;
  const parsedUrl = normalizeShareUrl(await validateExternalUrl(targetUrl));
  await validateExternalUrl(parsedUrl.toString());

  const trimStart =
    typeof params.trimStartSeconds === 'number' && Number.isFinite(params.trimStartSeconds) && params.trimStartSeconds >= 0
      ? Math.round(params.trimStartSeconds)
      : null;
  const trimEnd =
    typeof params.trimEndSeconds === 'number' && Number.isFinite(params.trimEndSeconds) && params.trimEndSeconds > 0
      ? Math.round(params.trimEndSeconds)
      : null;

  if (trimStart !== null && trimEnd !== null && trimEnd <= trimStart) {
    throw new Error('Trim end time must be after start time.');
  }

  const isTrimmed = (trimStart !== null && trimStart > 0) || trimEnd !== null;
  const isPdf = params.ext.toLowerCase() === 'pdf';

  const jobId = crypto.randomUUID();
  const jobDir = path.join(DOWNLOAD_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: true });

  const baseTitle = isTrimmed && !isPdf ? `${params.title || 'clipvault-video'} (clip)` : params.title || 'clipvault-video';
  const safeFilename = sanitizeFilename(baseTitle, params.ext || 'mp4');
  const mimeType = getMimeType(params.ext || 'mp4');

  const job: InternalJob = {
    id: jobId,
    status: 'preparing',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: null,
    speedText: '',
    etaText: '',
    filename: safeFilename,
    mimeType,
    fileSize: null,
    error: null,
    jobDir,
    outputFilePath: null,
    childProcess: null,
    abortController: null,
    createdAt: Date.now(),
    cleanupTimer: null,
  };

  jobs.set(jobId, job);
  scheduleJobCleanup(job, 15 * 60 * 1000);

  if (params.strategy === 'direct' && isTrimmed && !isPdf) {
    void runFfmpegTranscodeJob(job, parsedUrl.toString(), {
      ext: params.ext || 'mp4',
      targetHeight: params.targetHeight,
      durationSeconds: params.durationSeconds ?? null,
      safeFilename,
      trimStartSeconds: trimStart,
      trimEndSeconds: trimEnd,
      keepOriginalScale: true,
    });
  } else if (params.strategy === 'direct') {
    void runDirectDownloadJob(job, parsedUrl.toString(), safeFilename, params.url);
  } else if (params.strategy === 'ffmpeg') {
    void runFfmpegTranscodeJob(job, parsedUrl.toString(), {
      ext: params.ext || 'mp4',
      targetHeight: params.targetHeight,
      durationSeconds: params.durationSeconds ?? null,
      safeFilename,
      trimStartSeconds: trimStart,
      trimEndSeconds: trimEnd,
    });
  } else {
    void runYtDlpDownloadJob(
      job,
      parsedUrl.toString(),
      params.formatSelector,
      params.ext || 'mp4',
      safeFilename,
      trimStart,
      trimEnd,
    );
  }

  return toPublicJobState(job);
}

async function runDirectDownloadJob(
  job: InternalJob,
  targetUrl: string,
  safeFilename: string,
  fallbackUrl?: string,
): Promise<void> {
  const abortController = new AbortController();
  job.abortController = abortController;

  try {
    const origin = new URL(targetUrl).origin;
    let res = await safeFetch(targetUrl, {
      signal: abortController.signal,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: `${origin}/`,
      },
    });

    if (res.status === 401 || res.status === 403) {
      void res.body?.cancel();
      res = await safeFetch(targetUrl, {
        signal: abortController.signal,
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: '*/*',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
    }

    if (res.status === 401 || res.status === 403) {
      void res.body?.cancel();
      res = await safeFetch(targetUrl, {
        signal: abortController.signal,
        headers: {
          'User-Agent': SERVICE_USER_AGENT,
          Accept: '*/*',
        },
      });
    }

    // Handle Google Drive large-file confirmation page during actual download
    const resContentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && resContentType.includes('text/html') && new URL(res.url || targetUrl).hostname.includes('drive.google.com')) {
      const html = await res.text();
      const confirmedUrl = buildGoogleDriveConfirmUrl(html, res.url || targetUrl);
      if (confirmedUrl) {
        res = await safeFetch(confirmedUrl, {
          signal: abortController.signal,
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: '*/*',
          },
        });
      }
    }

    if (!res.ok || !res.body) {
      // If direct fetch returned 403 or error, fallback to yt-dlp using source URL if available
      if (fallbackUrl && fallbackUrl !== targetUrl && !isJobCancelled(job)) {
        void runYtDlpDownloadJob(
          job,
          fallbackUrl,
          'bestvideo+bestaudio/best',
          path.extname(safeFilename).slice(1) || 'mp4',
          safeFilename,
        );
        return;
      }
      throw new Error(`Source server returned HTTP ${res.status}`);
    }

    const contentLengthHeader = res.headers.get('content-length');
    const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : null;
    job.totalBytes = Number.isFinite(totalBytes) ? totalBytes : null;
    job.status = 'downloading';

    const destPath = path.join(job.jobDir, safeFilename);
    if (!isPathInsideDir(destPath, job.jobDir)) {
      throw new Error('Invalid destination path');
    }

    const writeStream = fs.createWriteStream(destPath);
    const reader = res.body.getReader();
    const startedAt = Date.now();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (isJobCancelled(job)) {
        writeStream.destroy();
        return;
      }

      await new Promise<void>((resolve, reject) => {
        const canContinue = writeStream.write(Buffer.from(value), (err) => {
          if (err) reject(err);
        });
        if (canContinue) resolve();
        else writeStream.once('drain', resolve);
      });

      job.downloadedBytes += value.byteLength;
      if (job.totalBytes && job.totalBytes > 0) {
        job.progress = Math.min(99, Math.round((job.downloadedBytes / job.totalBytes) * 100));
      }
      const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
      const mbPerSec = job.downloadedBytes / (1024 * 1024) / elapsedSec;
      job.speedText = `${mbPerSec.toFixed(1)} MB/s`;
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on('error', reject);
    });

    const stat = await fsp.stat(destPath);
    job.outputFilePath = destPath;
    job.fileSize = stat.size;
    job.downloadedBytes = stat.size;
    job.totalBytes = stat.size;
    job.progress = 100;
    job.status = 'ready';
  } catch (err) {
    if (isJobCancelled(job)) return;
    job.status = 'error';
    job.error = err instanceof Error ? err.message : 'Download failed';
  } finally {
    job.abortController = null;
  }
}

async function runFfmpegTranscodeJob(
  job: InternalJob,
  sourceUrl: string,
  options: {
    ext: string;
    targetHeight?: number;
    durationSeconds: number | null;
    safeFilename: string;
    trimStartSeconds?: number | null;
    trimEndSeconds?: number | null;
    keepOriginalScale?: boolean;
  },
): Promise<void> {
  try {
    const destPath = path.join(job.jobDir, options.safeFilename);
    if (!isPathInsideDir(destPath, job.jobDir)) {
      throw new Error('Invalid destination path');
    }

    const trimStart =
      typeof options.trimStartSeconds === 'number' && options.trimStartSeconds >= 0
        ? options.trimStartSeconds
        : null;
    const trimEnd =
      typeof options.trimEndSeconds === 'number' && options.trimEndSeconds > 0
        ? options.trimEndSeconds
        : null;
    const clipDurationSeconds =
      trimEnd !== null
        ? Math.max(1, trimEnd - (trimStart ?? 0))
        : trimStart !== null && options.durationSeconds
          ? Math.max(1, options.durationSeconds - trimStart)
          : options.durationSeconds;

    const isAudioOnly = options.ext.toLowerCase() === 'mp3';
    const isGif = options.ext.toLowerCase() === 'gif';
    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
    ];

    if (sourceUrl.startsWith('http://') || sourceUrl.startsWith('https://')) {
      const sourceOrigin = new URL(sourceUrl).origin;
      args.push(
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        '-user_agent',
        BROWSER_USER_AGENT,
        '-headers',
        `Referer: ${sourceOrigin}/\r\n`,
      );
    }
    if (trimStart !== null && trimStart > 0) {
      args.push('-ss', String(trimStart));
    }
    args.push('-i', sourceUrl);
    if (trimEnd !== null) {
      const segDuration = Math.max(1, trimEnd - (trimStart ?? 0));
      args.push('-t', String(isGif ? Math.min(15, segDuration) : segDuration));
    } else if (isGif) {
      args.push('-t', '15');
    }

    if (isAudioOnly) {
      args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2', destPath);
    } else if (isGif) {
      args.push(
        '-vf',
        "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
        '-loop',
        '0',
        destPath,
      );
    } else {
      if (!options.keepOriginalScale) {
        const targetH = options.targetHeight || 720;
        args.push('-vf', `scale='if(gt(ih,iw),${targetH},-2)':'if(gt(ih,iw),-2,${targetH})'`);
      }
      args.push(
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        destPath,
      );
    }

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    job.childProcess = child;
    job.status = 'downloading';
    job.speedText = isAudioOnly
      ? 'Extracting MP3'
      : isGif
        ? 'Creating GIF'
        : options.keepOriginalScale
          ? 'Clipping video'
          : `Encoding ${options.targetHeight || 720}p`;

    const durationUs = clipDurationSeconds ? clipDurationSeconds * 1_000_000 : null;
    let stdoutBuf = '';
    let stderrLog = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('total_size=')) {
          const written = Number.parseInt(line.split('=')[1] || '0', 10);
          if (Number.isFinite(written) && written > 0) {
            job.downloadedBytes = written;
            if (!durationUs && job.progress < 90) {
              job.progress = Math.min(90, job.progress + 5);
            }
          }
        } else if (line.startsWith('out_time_us=') && durationUs && durationUs > 0) {
          const outUs = Number.parseInt(line.split('=')[1] || '0', 10);
          if (Number.isFinite(outUs) && outUs > 0) {
            job.progress = Math.min(98, Math.round((outUs / durationUs) * 100));
          }
        } else if (line.startsWith('speed=')) {
          const spd = line.split('=')[1]?.trim();
          if (spd && spd !== 'N/A') {
            job.speedText = `${spd} encode`;
          }
        } else if (line === 'progress=end') {
          job.status = 'merging';
          job.progress = 99;
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrLog += chunk.toString('utf8');
      if (stderrLog.length > 3000) stderrLog = stderrLog.slice(-3000);
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });

    job.childProcess = null;

    if (isJobCancelled(job)) {
      return;
    }

    if (exitCode !== 0) {
      const lastErr = stderrLog.trim().split('\n').pop() || '';
      if (isAudioOnly && lastErr.toLowerCase().includes('output file does not contain any stream')) {
        throw new Error('This video does not contain an audio track to extract as MP3.');
      }
      throw new Error(lastErr || 'Transcoding failed for this video.');
    }

    const stat = await fsp.stat(destPath);
    job.outputFilePath = destPath;
    job.fileSize = stat.size;
    job.downloadedBytes = stat.size;
    job.totalBytes = stat.size;
    job.progress = 100;
    job.status = 'ready';
  } catch (err) {
    if (isJobCancelled(job)) return;
    job.status = 'error';
    job.error = err instanceof Error ? err.message : 'Failed to process selected quality.';
  }
}

async function runYtDlpDownloadJob(
  job: InternalJob,
  sourceUrl: string,
  formatSelector: string,
  ext: string,
  safeFilename: string,
  trimStartSeconds?: number | null,
  trimEndSeconds?: number | null,
): Promise<void> {
  try {
    const ytDlpBin = await ensureYtDlp();
    const isAudioOnly = ext.toLowerCase() === 'mp3';
    const outputTemplate = path.join(job.jobDir, 'output.%(ext)s');

    const args: string[] = [
      ...getYtDlpBaseArgs(),
      '--no-warnings',
      '--no-playlist',
      '--newline',
      '--no-check-certificates',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
      '--concurrent-fragments',
      '4',
      '--socket-timeout',
      '20',
      '-o',
      outputTemplate,
    ];

    const hasTrim =
      (typeof trimStartSeconds === 'number' && trimStartSeconds > 0) ||
      (typeof trimEndSeconds === 'number' && trimEndSeconds > 0);
    if (hasTrim) {
      const startSec = typeof trimStartSeconds === 'number' && trimStartSeconds >= 0 ? trimStartSeconds : 0;
      const endSecStr = typeof trimEndSeconds === 'number' && trimEndSeconds > startSec ? String(trimEndSeconds) : 'inf';
      args.push('--download-sections', `*${startSec}-${endSecStr}`, '--force-keyframes-at-cuts');
    }

    if (isAudioOnly) {
      args.push('-f', formatSelector || 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      args.push(
        '-f',
        formatSelector || 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best',
        '--merge-output-format',
        'mp4',
      );
    }

    args.push('--', sourceUrl);

    const child = spawn(ytDlpBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    job.childProcess = child;
    job.status = 'downloading';

    let stderrLog = '';

    const handleOutputLine = (line: string) => {
      const pctMatch = line.match(
        /\[download\]\s+([\d.]+)%(?:\s+of\s+~?([\d.]+\w+))?(?:\s+at\s+([\d.]+\w+\/s))?(?:\s+ETA\s+([\d:]+))?/,
      );
      if (pctMatch) {
        const pct = Number.parseFloat(pctMatch[1]);
        if (!Number.isNaN(pct)) {
          job.progress = Math.min(99, Math.round(pct));
        }
        if (pctMatch[3]) {
          job.speedText = pctMatch[3];
        }
        if (pctMatch[4]) {
          job.etaText = pctMatch[4];
        }
      }
      if (line.includes('[Merger]') || line.includes('[ExtractAudio]') || line.includes('Post-process')) {
        job.status = 'merging';
        job.progress = 98;
      }
    };

    let stdoutBuffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) handleOutputLine(line);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrLog += chunk.toString('utf8');
      if (stderrLog.length > 4000) stderrLog = stderrLog.slice(-4000);
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });

    job.childProcess = null;

    if (isJobCancelled(job)) {
      return;
    }

    if (exitCode !== 0) {
      if (stderrLog.includes('DRM protected')) {
        throw new Error('This video is DRM-protected by the publisher and cannot be downloaded.');
      }
      throw new Error(stderrLog.trim().split('\n').pop() || 'Video download failed on extractor.');
    }

    const files = await fsp.readdir(job.jobDir);
    const candidates = files.filter(
      (f) =>
        !f.endsWith('.part') &&
        !f.endsWith('.ytdl') &&
        !f.endsWith('.tmp') &&
        !f.endsWith('.temp'),
    );
    let mediaFile: string | undefined;
    let largestSize = -1;
    for (const candidate of candidates) {
      const candidatePath = path.join(job.jobDir, candidate);
      if (!isPathInsideDir(candidatePath, job.jobDir)) continue;
      const candidateStat = await fsp.stat(candidatePath);
      if (candidateStat.isFile() && candidateStat.size > largestSize) {
        largestSize = candidateStat.size;
        mediaFile = candidate;
      }
    }
    if (!mediaFile) {
      throw new Error('Downloaded file was not created.');
    }

    const resolvedFile = path.join(job.jobDir, mediaFile);
    if (!isPathInsideDir(resolvedFile, job.jobDir)) {
      throw new Error('Invalid output path');
    }

    let finalFile = resolvedFile;
    let actualExt = getExtFromPath(mediaFile) || ext;

    if (ext.toLowerCase() === 'gif' && actualExt !== 'gif') {
      job.status = 'merging';
      job.progress = 96;
      job.speedText = 'Creating GIF';
      const gifPath = path.join(job.jobDir, 'output.gif');
      const gifDuration =
        typeof trimEndSeconds === 'number' && trimEndSeconds > 0
          ? Math.min(15, Math.max(1, trimEndSeconds - (trimStartSeconds ?? 0)))
          : 15;
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          resolvedFile,
          '-t',
          String(gifDuration),
          '-vf',
          "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
          '-loop',
          '0',
          gifPath,
        ],
        { timeout: 60000 },
      );
      await fsp.rm(resolvedFile, { force: true }).catch(() => {});
      finalFile = gifPath;
      actualExt = 'gif';
    }

    const stat = await fsp.stat(finalFile);
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error('Downloaded video file was empty.');
    }

    job.outputFilePath = finalFile;
    job.filename = sanitizeFilename(safeFilename.replace(/\.[^.]+$/, ''), actualExt);
    job.mimeType = getMimeType(actualExt);
    job.fileSize = stat.size;
    job.downloadedBytes = stat.size;
    job.totalBytes = stat.size;
    job.progress = 100;
    job.status = 'ready';
  } catch (err) {
    if (isJobCancelled(job)) return;
    job.status = 'error';
    job.error = err instanceof Error ? err.message : 'Download failed';
  }
}

function toPublicJobState(job: InternalJob): DownloadJobState {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    downloadedBytes: job.downloadedBytes,
    totalBytes: job.totalBytes,
    speedText: job.speedText,
    etaText: job.etaText,
    filename: job.filename,
    mimeType: job.mimeType,
    fileSize: job.fileSize,
    error: job.error,
  };
}

export function getDownloadJob(jobId: string): DownloadJobState | null {
  const job = jobs.get(jobId);
  return job ? toPublicJobState(job) : null;
}

export function getReadyJobFile(
  jobId: string,
): { filePath: string; filename: string; mimeType: string; size: number } | null {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'ready' || !job.outputFilePath || !job.fileSize) {
    return null;
  }
  if (!isPathInsideDir(job.outputFilePath, job.jobDir)) {
    return null;
  }
  return {
    filePath: job.outputFilePath,
    filename: job.filename,
    mimeType: job.mimeType,
    size: job.fileSize,
  };
}

export async function cancelOrCleanupJob(jobId: string): Promise<boolean> {
  const job = jobs.get(jobId);
  if (!job) return false;

  job.status = 'cancelled';
  if (job.childProcess) {
    job.childProcess.kill('SIGKILL');
    job.childProcess = null;
  }
  if (job.abortController) {
    job.abortController.abort();
    job.abortController = null;
  }
  scheduleJobCleanup(job, 1000);
  return true;
}

export function schedulePostDeliveryCleanup(jobId: string): void {
  const job = jobs.get(jobId);
  if (job) {
    scheduleJobCleanup(job, 2 * 60 * 1000);
  }
}

export type LocalConvertMode = 'mp3' | 'gif' | '480p' | '360p' | 'clip' | 'mute';

export async function convertLocalMediaFile(params: {
  inputPath: string;
  jobDir: string;
  mode: LocalConvertMode;
  title: string;
  startSeconds: number | null;
  endSeconds: number | null;
}): Promise<{ outputPath: string; filename: string; mimeType: string; ext: string }> {
  const { inputPath, jobDir, mode, title, startSeconds, endSeconds } = params;
  if (!isPathInsideDir(inputPath, jobDir)) {
    throw new Error('Invalid input path.');
  }

  const hasStart = typeof startSeconds === 'number' && Number.isFinite(startSeconds) && startSeconds >= 0;
  const hasEnd = typeof endSeconds === 'number' && Number.isFinite(endSeconds) && endSeconds > 0;
  if (hasStart && hasEnd && endSeconds! <= startSeconds!) {
    throw new Error('End time must be after start time.');
  }

  const outExt = mode === 'mp3' ? 'mp3' : mode === 'gif' ? 'gif' : 'mp4';
  const suffix =
    mode === 'mp3'
      ? 'audio'
      : mode === 'gif'
        ? 'clip'
        : mode === 'clip'
          ? 'clip'
          : mode === 'mute'
            ? 'muted'
            : mode;
  const filename = sanitizeFilename(`${title || 'clipvault-media'}-${suffix}`, outExt);
  const outputPath = path.join(jobDir, filename);
  if (!isPathInsideDir(outputPath, jobDir)) {
    throw new Error('Invalid output path.');
  }

  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (hasStart && startSeconds! > 0) {
    args.push('-ss', String(startSeconds));
  }
  args.push('-i', inputPath);

  if (hasEnd) {
    const segLen = Math.max(0.5, endSeconds! - (hasStart ? startSeconds! : 0));
    args.push('-t', String(mode === 'gif' ? Math.min(15, segLen) : segLen));
  } else if (mode === 'gif') {
    args.push('-t', '15');
  }

  if (mode === 'mp3') {
    args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2', outputPath);
  } else if (mode === 'gif') {
    args.push(
      '-vf',
      "fps=12,scale='min(480,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
      '-loop',
      '0',
      outputPath,
    );
  } else if (mode === 'mute') {
    args.push('-c:v', 'copy', '-an', '-movflags', '+faststart', outputPath);
  } else {
    if (mode === '480p' || mode === '360p') {
      const targetH = mode === '480p' ? 480 : 360;
      args.push('-vf', `scale='if(gt(ih,iw),${targetH},-2)':'if(gt(ih,iw),-2,${targetH})'`);
    }
    args.push(
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      mode === '360p' ? '25' : '23',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      outputPath,
    );
  }

  try {
    await execFileAsync('ffmpeg', args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    const errText = extractYtDlpErrorText(err);
    if (mode === 'mp3' && errText.toLowerCase().includes('does not contain any stream')) {
      throw new Error('This file does not contain an audio track to extract.');
    }
    throw new Error(errText.split('\n').pop() || 'FFmpeg conversion failed.');
  }

  const stat = await fsp.stat(outputPath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error('Converted file was empty.');
  }

  return {
    outputPath,
    filename,
    mimeType: getMimeType(outExt),
    ext: outExt,
  };
}

