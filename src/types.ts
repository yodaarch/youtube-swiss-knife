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
  description: string | null;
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
  aiThinkingLevel: string;
  aiMaxOutputTokens: number;
  aiMaxTranscriptChars: number;
  aiEnableCache: boolean;
  aiConfirmBeforeSend: boolean;
  aiDailyRequestLimit: number;
  aiDailyTokenLimit: number;
  ollamaUrl: string;
  ollamaModel: string;
  onboardingDone: boolean;
  windowEffect: string;
}

export interface AiUsageStats {
  todayDate: string;
  todayRequests: number;
  todayInputTokens: number;
  todayOutputTokens: number;
  todayThoughtTokens: number;
  todayTotalTokens: number;
  todayEstimatedCostUsd: number;
  todayCacheHits: number;
  totalRequests: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  totalCacheHits: number;
  cooldownUntilEpoch: number | null;
}

export interface AiUsageSummary {
  stats: AiUsageStats;
  cachedEntries: number;
  cooldownRemainingSecs: number;
}

export interface AiSummaryResult {
  summary: string;
  cached: boolean;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  cachedInputTokens: number;
  estimatedCostUsd: number;
  rawChars: number;
  compactedChars: number;
  savedPercent: number;
  wasTruncated: boolean;
  createdAt: string;
}

export interface AiPreflight {
  status: "cached" | "confirm" | "ready";
  provider: string;
  model: string;
  thinkingLevel: string;
  maxOutputTokens: number;
  rawChars: number;
  compactedChars: number;
  savedPercent: number;
  wasTruncated: boolean;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  estimatedMaxCostUsd: number;
  todayRequests: number;
  dailyRequestLimit: number;
  todayTotalTokens: number;
  dailyTokenLimit: number;
  cachedResult: AiSummaryResult | null;
}

export interface GeminiKeyTestResult {
  valid: boolean;
  message: string;
  modelAvailable: boolean;
  availableModels: string[];
}

export interface AiVideoMatch {
  videoId: string;
  score: number;
  reason: string;
}

export interface AiSearchResult {
  query: string;
  scope: string;
  matches: AiVideoMatch[];
  themes: AiTopicGroup[];
  evaluatedCount: number;
  cached: boolean;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  estimatedCostUsd: number;
  createdAt: string;
}

export interface AiTopicGroup {
  name: string;
  description: string;
  videoIds: string[];
}

export interface AiThemesResult {
  themes: AiTopicGroup[];
  evaluatedCount: number;
  cached: boolean;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  estimatedCostUsd: number;
  createdAt: string;
}

export interface AiCatalogPreflight {
  status: "cached" | "confirm" | "ready";
  action: "search" | "themes";
  provider: string;
  model: string;
  thinkingLevel: string;
  evaluatedCount: number;
  totalCount: number;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  todayRequests: number;
  dailyRequestLimit: number;
  todayTotalTokens: number;
  dailyTokenLimit: number;
  cachedSearch: AiSearchResult | null;
  cachedThemes: AiThemesResult | null;
}

// ===== Transcript Search (local, 0 tokens) =====
export interface TranscriptSegment {
  start: number;
  text: string;
}

export interface TranscriptDoc {
  videoId: string;
  title: string;
  channel: string;
  url: string;
  duration: number | null;
  thumbnailUrl: string | null;
  lang: string;
  indexedAt: string;
  segments: TranscriptSegment[];
}

export interface TranscriptIndexEntry {
  videoId: string;
  title: string;
  channel: string;
  url: string;
  duration: number | null;
  thumbnailUrl: string | null;
  lang: string;
  indexedAt: string;
  segmentCount: number;
  wordCount: number;
}

export interface TranscriptHit {
  start: number;
  snippet: string;
  exact: boolean;
}

export interface TranscriptVideoResult {
  videoId: string;
  title: string;
  channel: string;
  url: string;
  duration: number | null;
  thumbnailUrl: string | null;
  lang: string;
  totalHits: number;
  score: number;
  hits: TranscriptHit[];
}

export interface TranscriptSearchResponse {
  query: string;
  results: TranscriptVideoResult[];
  totalHits: number;
  searchedVideos: number;
  elapsedMs: number;
}

export interface TranscriptIndexReport {
  indexed: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  errors: string[];
}

export interface TranscriptIndexProgress {
  done: number;
  total: number;
  indexed: number;
  failed: number;
  currentTitle: string;
}

export interface PathStat {
  path: string;
  exists: boolean;
  size: number;
}
