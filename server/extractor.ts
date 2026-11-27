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

const DIRECT_VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv', 'm3u8']);
const DIRECT_AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'aac', 'opus']);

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
  return host;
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
    default:
      return 'video/mp4';
  }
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

async function probeMediaWithFfprobe(mediaUrl: string): Promise<ProbeSummary | null> {
  try {
    const args: string[] = [];
    if (mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://')) {
      args.push('-user_agent', BROWSER_USER_AGENT);
    }
    args.push(
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      mediaUrl,
    );

    const { stdout } = await execFileAsync('ffprobe', args, {
      timeout: 12000,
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

async function tryDirectMediaInspect(parsedUrl: URL): Promise<VideoInspectResult | null> {
  const pathExt = getExtFromPath(parsedUrl.pathname);
  const looksLikeDirectFile =
    DIRECT_VIDEO_EXTS.has(pathExt) || DIRECT_AUDIO_EXTS.has(pathExt) || pathExt === 'pdf';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    let res = await safeFetch(parsedUrl.toString(), {
      method: 'HEAD',
      signal: controller.signal,
      headers: {
        'User-Agent': SERVICE_USER_AGENT,
        Accept: '*/*',
      },
    });

    if (res.status === 400 || res.status === 403 || res.status === 405 || res.status === 501) {
      void res.body?.cancel();
      res = await safeFetch(parsedUrl.toString(), {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': SERVICE_USER_AGENT,
          Accept: '*/*',
          Range: 'bytes=0-0',
        },
      });
    }

    if (res.status === 403) {
      void res.body?.cancel();
      res = await safeFetch(parsedUrl.toString(), {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: '*/*',
          Range: 'bytes=0-0',
        },
      });
    }
    clearTimeout(timer);
    void res.body?.cancel();

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const contentDisposition = res.headers.get('content-disposition') || '';
    const dispositionFilename = extractFilenameFromDisposition(contentDisposition);
    const isPdf =
      contentType.includes('application/pdf') ||
      contentType.includes('application/x-pdf') ||
      (pathExt === 'pdf' && !contentType.includes('text/html')) ||
      Boolean(dispositionFilename && dispositionFilename.toLowerCase().endsWith('.pdf'));

    const isHlsContentType =
      contentType.includes('mpegurl') || pathExt === 'm3u8';
    const isMediaContentType =
      contentType.startsWith('video/') ||
      contentType.startsWith('audio/') ||
      isHlsContentType ||
      isPdf ||
      (looksLikeDirectFile && contentType.includes('octet-stream'));

    if (!res.ok || (!isMediaContentType && !looksLikeDirectFile)) {
      return null;
    }

    let filesizeBytes: number | null = null;
    const contentRange = res.headers.get('content-range');
    if (contentRange) {
      const totalMatch = contentRange.match(/\/(\d+)$/);
      if (totalMatch) {
        filesizeBytes = Number.parseInt(totalMatch[1], 10);
      }
    }
    if (!filesizeBytes && res.status !== 206) {
      const contentLengthHeader = res.headers.get('content-length');
      filesizeBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : null;
    }

    const finalUrl = res.url || parsedUrl.toString();
    const rawSegment =
      dispositionFilename || decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || '');

    if (isPdf) {
      const cleanPdfTitle =
        rawSegment.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'PDF Document';
      const validSize = Number.isFinite(filesizeBytes) && filesizeBytes! > 0 ? filesizeBytes : null;

      return {
        kind: 'pdf',
        sourceUrl: parsedUrl.toString(),
        title: cleanPdfTitle,
        author: parsedUrl.hostname.replace(/^www\./, ''),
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
            filesizeBytes: validSize,
            hasVideo: false,
            hasAudio: false,
            fps: null,
            strategy: 'direct',
            directUrl: finalUrl,
            durationSeconds: null,
          },
        ],
      };
    }

    const resolvedExt = isHlsContentType
      ? 'm3u8'
      : contentType.includes('webm')
        ? 'webm'
        : contentType.includes('quicktime')
          ? 'mov'
          : contentType.includes('mpeg') && contentType.startsWith('audio/')
            ? 'mp3'
            : contentType.includes('audio/mp4')
              ? 'm4a'
              : pathExt || 'mp4';

    const isAudio = DIRECT_AUDIO_EXTS.has(resolvedExt) || contentType.startsWith('audio/');
    const cleanTitle =
      rawSegment.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim() ||
      'Direct Media File';

    const probe = await probeMediaWithFfprobe(finalUrl);
    const qualities = buildDirectAndTranscodeQualities({
      mediaUrl: finalUrl,
      ext: resolvedExt,
      isAudioOnly: isAudio,
      filesizeBytes: Number.isFinite(filesizeBytes) ? filesizeBytes : null,
      probe,
    });

    return {
      kind: isAudio ? 'audio' : 'video',
      sourceUrl: parsedUrl.toString(),
      title: cleanTitle,
      author: parsedUrl.hostname.replace(/^www\./, ''),
      platform: parsedUrl.hostname.replace(/^www\./, ''),
      durationSeconds: probe?.durationSeconds ?? null,
      thumbnailUrl: null,
      previewVideoUrl: !isAudio && resolvedExt !== 'm3u8' ? finalUrl : null,
      qualities,
    };
  } catch {
    return null;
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
}

interface YtDlpInfo {
  title?: string;
  uploader?: string;
  channel?: string;
  extractor_key?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  formats?: YtDlpFormat[];
  entries?: YtDlpInfo[];
  filesize?: number;
  filesize_approx?: number;
  ext?: string;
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
    .filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  const bestAudio = audioStreams[0];
  const bestAudioSize = estimateSize(bestAudio) || 0;

  const videoStreams = formats.filter(
    (f) => f.vcodec !== 'none' && typeof f.height === 'number' && f.height > 0,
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
      formatSelector: hasEmbeddedAudio && fmt.format_id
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

  return options;
}

async function tryHtmlFallbackInspect(parsedUrl: URL): Promise<VideoInspectResult | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await safeFetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    clearTimeout(timer);

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !contentType.includes('text/html')) {
      return null;
    }

    const html = (await res.text()).slice(0, 1_500_000);
    const $ = cheerio.load(html);

    const pageTitle =
      $('meta[property="og:title"]').attr('content')?.trim() ||
      $('title').text().trim() ||
      'Web Video';

    const thumbRaw =
      $('meta[property="og:image"]').attr('content')?.trim() ||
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
    ];
    for (const sel of metaSelectors) {
      const val = $(sel).attr('content')?.trim();
      if (val) candidates.push(val);
    }

    $('video').each((_, el) => {
      for (const attr of ['src', 'data-src']) {
        const val = $(el).attr(attr)?.trim();
        if (val) candidates.push(val);
      }
      $(el)
        .find('source')
        .each((__, sourceEl) => {
          for (const attr of ['src', 'data-src']) {
            const val = $(sourceEl).attr(attr)?.trim();
            if (val) candidates.push(val);
          }
        });
    });

    // Check JSON-LD contentUrl
    $('script[type="application/ld+json"]').each((_, el) => {
      const text = $(el).text();
      if (!text) return;
      const matches = text.match(/https?:\/\/[^"'\s<>]+\.(?:mp4|webm|m3u8|mov)(?:\?[^"'\s<>]*)?/gi);
      if (matches) {
        candidates.push(...matches.slice(0, 5));
      }
    });

    // Scan HTML for direct embedded video URLs if none found above
    if (candidates.length === 0) {
      const inlineMatches = html.match(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|webm|m3u8)(?:\?[^"'\s<>\\]*)?/gi);
      if (inlineMatches) {
        candidates.push(...inlineMatches.slice(0, 6));
      }
    }

    const uniqueMediaUrls = new Set<string>();
    for (const candidate of candidates) {
      try {
        const absUrl = new URL(candidate, parsedUrl).toString();
        await validateExternalUrl(absUrl);
        const lower = absUrl.toLowerCase();
        if (!lower.endsWith('.html') && !lower.endsWith('.htm')) {
          uniqueMediaUrls.add(absUrl);
        }
      } catch {
        // Ignore invalid or blocked candidate URLs
      }
    }

    if (uniqueMediaUrls.size === 0) {
      // Check for embedded or linked PDF documents on the page (e.g., arXiv, academic, docs pages)
      const pdfCandidates: string[] = [];
      const citationPdf = $('meta[name="citation_pdf_url"]').attr('content')?.trim();
      if (citationPdf) pdfCandidates.push(citationPdf);
      $('embed[type="application/pdf"], object[type="application/pdf"], iframe, a[href]').each(
        (_, el) => {
          const raw =
            $(el).attr('src')?.trim() ||
            $(el).attr('data')?.trim() ||
            $(el).attr('href')?.trim();
          if (raw && /\.pdf(?:$|\?|#)/i.test(raw)) {
            pdfCandidates.push(raw);
          }
        },
      );

      for (const candidate of pdfCandidates.slice(0, 5)) {
        try {
          const absPdf = new URL(candidate, parsedUrl);
          await validateExternalUrl(absPdf.toString());
          const pdfResult = await tryDirectMediaInspect(absPdf);
          if (pdfResult && pdfResult.kind === 'pdf') {
            return {
              ...pdfResult,
              title: pageTitle !== 'Web Video' ? pageTitle : pdfResult.title,
            };
          }
        } catch {
          // Ignore invalid candidate
        }
      }
      return null;
    }

    const primaryUrl = Array.from(uniqueMediaUrls)[0];
    const primaryExt = getExtFromPath(new URL(primaryUrl).pathname) || 'mp4';
    const probe = await probeMediaWithFfprobe(primaryUrl);

    const qualities = buildDirectAndTranscodeQualities({
      mediaUrl: primaryUrl,
      ext: primaryExt,
      isAudioOnly: false,
      filesizeBytes: probe?.sizeBytes ?? null,
      probe,
    });

    // Add any secondary distinct streams found on the page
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

export async function inspectVideoUrl(rawUrl: string): Promise<VideoInspectResult> {
  const parsedUrl = await validateExternalUrl(rawUrl);

  // Tier 1: Direct video/audio file URL
  const directResult = await tryDirectMediaInspect(parsedUrl);
  if (directResult) {
    return directResult;
  }

  // Tier 2: yt-dlp extractor for 1000+ platforms
  try {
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
        '15',
        '--no-check-certificates',
        '--',
        parsedUrl.toString(),
      ],
      {
        timeout: 25000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const parsedJson = JSON.parse(stdout) as YtDlpInfo;
    const info =
      Array.isArray(parsedJson.entries) && parsedJson.entries.length > 0 && !parsedJson.formats?.length
        ? parsedJson.entries[0]
        : parsedJson;
    const qualities = buildQualityOptionsFromYtDlp(info);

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
    };
  } catch (ytErr) {
    // Tier 3: Embedded HTML5 video / OpenGraph / JSON-LD fallback
    const htmlResult = await tryHtmlFallbackInspect(parsedUrl);
    if (htmlResult) {
      return htmlResult;
    }

    const message = ytErr instanceof Error ? ytErr.message : 'Unable to extract video from this link.';
    if (message.includes('Sign in to confirm') || message.includes('logged-in')) {
      throw new Error(
        'This platform requires browser cookies or sign-in for automated downloads from cloud servers. Direct video links, open video pages, or platforms without bot locks work immediately.',
      );
    }
    if (message.includes('Private video')) {
      throw new Error('This video is private or restricted on the source platform.');
    }
    if (message.includes('Unsupported URL')) {
      throw new Error('No downloadable video stream was found at that link.');
    }
    throw new Error('Could not find a downloadable video at this link. Please verify the link is public and try again.');
  }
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
}): Promise<DownloadJobState> {
  const targetUrl = params.directUrl || params.url;
  const parsedUrl = await validateExternalUrl(targetUrl);

  const jobId = crypto.randomUUID();
  const jobDir = path.join(DOWNLOAD_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: true });

  const safeFilename = sanitizeFilename(params.title || 'clipvault-video', params.ext || 'mp4');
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

  if (params.strategy === 'direct') {
    void runDirectDownloadJob(job, parsedUrl.toString(), safeFilename);
  } else if (params.strategy === 'ffmpeg') {
    void runFfmpegTranscodeJob(job, parsedUrl.toString(), {
      ext: params.ext || 'mp4',
      targetHeight: params.targetHeight,
      durationSeconds: params.durationSeconds ?? null,
      safeFilename,
    });
  } else {
    void runYtDlpDownloadJob(job, parsedUrl.toString(), params.formatSelector, params.ext || 'mp4', safeFilename);
  }

  return toPublicJobState(job);
}

async function runDirectDownloadJob(job: InternalJob, targetUrl: string, safeFilename: string): Promise<void> {
  const abortController = new AbortController();
  job.abortController = abortController;

  try {
    let res = await safeFetch(targetUrl, {
      signal: abortController.signal,
      headers: {
        'User-Agent': SERVICE_USER_AGENT,
        Accept: '*/*',
      },
    });

    if (res.status === 403) {
      void res.body?.cancel();
      res = await safeFetch(targetUrl, {
        signal: abortController.signal,
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: '*/*',
        },
      });
    }

    if (!res.ok || !res.body) {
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
  },
): Promise<void> {
  try {
    const destPath = path.join(job.jobDir, options.safeFilename);
    if (!isPathInsideDir(destPath, job.jobDir)) {
      throw new Error('Invalid destination path');
    }

    const isAudioOnly = options.ext.toLowerCase() === 'mp3';
    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
    ];

    if (sourceUrl.startsWith('http://') || sourceUrl.startsWith('https://')) {
      args.push('-user_agent', BROWSER_USER_AGENT);
    }
    args.push('-i', sourceUrl);

    if (isAudioOnly) {
      args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2', destPath);
    } else {
      const targetH = options.targetHeight || 720;
      args.push(
        '-vf',
        `scale='if(gt(ih,iw),${targetH},-2)':'if(gt(ih,iw),-2,${targetH})'`,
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
    job.speedText = isAudioOnly ? 'Extracting MP3' : `Encoding ${options.targetHeight || 720}p`;

    const durationUs = options.durationSeconds ? options.durationSeconds * 1_000_000 : null;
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

    const actualExt = getExtFromPath(mediaFile) || ext;
    const stat = await fsp.stat(resolvedFile);
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error('Downloaded video file was empty.');
    }

    job.outputFilePath = resolvedFile;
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
