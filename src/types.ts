export interface VideoItem {
  index: number;
  videoId: string;
  title: string;
  url: string;
  channel: string;
  views: number | null;
  likes: number | null;
  duration: number | null;
  uploadDate: string | null;
  filesizeApprox: number | null;
  thumbnailUrl: string | null;
  mediaType: string;
  selected?: boolean;
}

export interface ChannelInfo {
  name: string;
  url: string;
  subscribers: number | null;
  description: string;
  sourceKind: string;
}

export interface FetchResponse {
  channel: ChannelInfo;
  items: VideoItem[];
  warnings: string[];
}

export interface FormatInfo {
  formatId: string;
  ext: string;
  resolution: string;
  fps: number | null;
  vcodec: string;
  acodec: string;
  abr: number | null;
  filesize: number | null;
  note: string;
  isAudioOnly: boolean;
  isVideoOnly: boolean;
}

export interface DownloadJob {
  jobId: string;
  videoId: string;
  title: string;
  url: string;
  outputDir: string;
  preset: string;
  formatId: string | null;
  clipStart: number | null;
  clipEnd: number | null;
  status: string;
  progress: number;
  speed: string;
  eta: string;
  filepath: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface Bookmark {
  name: string;
  url: string;
}

export interface ToolStatus {
  ytdlpReady: boolean;
  ytdlpVersion: string;
  ytdlpPath: string;
  ffmpegReady: boolean;
  ffmpegDir: string;
  jsReady: boolean;
  jsRuntime: string;
}

export interface KeywordCount {
  word: string;
  count: number;
}

export interface AnalyticsSummary {
  count: number;
  totalViews: number;
  averageViews: number | null;
  medianViews: number | null;
  totalWatchSeconds: number;
  averageDuration: number | null;
  topKeywords: KeywordCount[];
}

export interface AppSettings {
  theme: string;
  uiTemplate: string;
  language: string;
  proMode: boolean;
  defaultDownloadDir: string;
  defaultPreset: string;
  defaultExportFormat: string;
  includeTitlesOnExport: boolean;
  maxConcurrentDownloads: number;
  concurrentFragments: number;
  retries: number;
  rateLimit: string;
  useDownloadArchive: boolean;
  cookieSource: string;
  cookieFilePath: string;
  proxyUrl: string;
  filenameTemplate: string;
  sponsorblockMode: string;
  sponsorblockCategories: string[];
  embedChapters: boolean;
  splitChapters: boolean;
  embedMetadata: boolean;
  embedThumbnail: boolean;
  embedSubtitles: boolean;
  preferredAudioLang: string;
  preferredSubLangs: string[];
  clipboardWatcher: boolean;
  notifyOnComplete: boolean;
  aiProvider: string;
  geminiApiKey: string;
  geminiModel: string;
  ollamaUrl: string;
  ollamaModel: string;
}
