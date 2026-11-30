export interface I18nDict {
  tabs: Record<'session' | 'usage' | 'search' | 'config', string>;
  context: string;
  breakdown: string;
  checkpoints: string;
  cacheHit: string;
  cacheWarm: string;
  cacheExpired: string;
  speed: string;
  tokens: string;
  cost: string;
  turns: string;
  sessionTrend: string;
  chartCtx: string;
  chartTurns: string;
  chartSpeed: string;
  tokenMix: string;
  heatmap: string;
  toolBurn: string;
  topSessions: string;
  budgetTitle: string;
  budgetDaily: string;
  budgetWeekly: string;
  dailyBudget: string;
  weeklyBudget: string;
  overhead: string;
  chatLbl: string;
  perTurn: string;
  turnsLeft: string;
  toolCats: Record<string, string>;
  subagents: string;
  combined: string;
  backParent: string;
  noSession: string;
  noSessionHint: string;
  noTools: string;
  ranges: Record<string, string>;
  allSources: string;
  allModels: string;
  allConvs: string;
  requests: string;
  daily: string;
  byModel: string;
  recentLog: string;
  logSearchPlaceholder: string;
  filterAll: string;
  filterErr: string;
  filterDrop: string;
  colModel: string;
  colReq: string;
  colTokens: string;
  colCache: string;
  colCost: string;
  searchPlaceholder: string;
  scopes: Record<string, string>;
  open: string;
  copied: string;
  noResults: string;
  searchPrompt: string;
  exportTitle: string;
  exportAll: string;
  exportUntil: string;
  exportMd: string;
  exportJsonl: string;
  exportFork: string;
  ratesTitle: string;
  pricingMode: string;
  modeStandard: string;
  modePromo: string;
  saveRates: string;
  resetAll: string;
  saved: string;
  invalidRate: string;
  prefsTitle: string;
  language: string;
  followLatest: string;
  warnAt: string;
  ctxLimit: string;
  auto: string;
  retry: string;
  errors: string;
  diagTitle: string;
  kinds: Record<string, string>;
}

export const DICT: Record<'vi' | 'en', I18nDict> = {
  vi: {
    tabs: { session: 'Phiên', usage: 'Tổng quan', search: 'Tìm kiếm', config: 'Xuất & Giá' },
    context: 'Ngữ cảnh',
    breakdown: 'Chi tiết',
    checkpoints: 'Nén',
    cacheHit: 'Cache Hit',
    cacheWarm: 'Cache',
    cacheExpired: 'Hết TTL',
    speed: 'Tốc độ',
    tokens: 'Token',
    cost: 'Chi phí',
    turns: 'Lượt hội thoại',
    sessionTrend: 'Biểu đồ phiên',
    chartCtx: 'Ngữ cảnh',
    chartTurns: 'Lượt',
    chartSpeed: 'Tốc độ',
    tokenMix: 'Phân bổ Token & Chi phí',
    heatmap: 'Hoạt động 53 tuần',
    toolBurn: 'Tiêu hao theo Tool',
    topSessions: 'Top phiên tốn nhất',
    budgetTitle: 'Ngân sách',
    budgetDaily: 'Hôm nay',
    budgetWeekly: '7 ngày',
    dailyBudget: 'Ngân sách ngày ($)',
    weeklyBudget: 'Ngân sách tuần ($)',
    overhead: 'Nền',
    chatLbl: 'Chat',
    perTurn: '/lượt',
    turnsLeft: 'lượt',
    toolCats: { cmd: 'Lệnh', read: 'Đọc file', edit: 'Sửa file', search: 'Tìm kiếm', subagent: 'Subagent', other: 'Khác' },
    subagents: 'Subagents',
    combined: 'Gộp',
    backParent: 'Phiên gốc',
    noSession: 'Chưa phát hiện phiên nào trong ~/.gemini/',
    noSessionHint: 'Hãy chạy Antigravity hoặc Gemini CLI, hoặc cấu hình sessionLens.geminiHome trong Settings.',
    noTools: 'Không gọi tool',
    ranges: { '5h': '5h', today: 'Hôm nay', '24h': '24h', '7d': '7N', '30d': '30N', all: 'Tất cả' },
    allSources: 'Mọi nguồn',
    allModels: 'Mọi model',
    allConvs: 'Mọi phiên',
    requests: 'Request',
    daily: 'Theo ngày',
    byModel: 'Theo Model',
    recentLog: 'Nhật ký Request',
    logSearchPlaceholder: 'Lọc model, phiên, lỗi…',
    filterAll: 'Tất cả',
    filterErr: 'Lỗi',
    filterDrop: 'Tụt cache',
    colModel: 'Model',
    colReq: 'Req',
    colTokens: 'Token',
    colCache: 'Cache',
    colCost: 'Chi phí',
    searchPlaceholder: 'Tìm prompt, code, lệnh…',
    scopes: { all: 'Tất cả', text: 'Nội dung', code: 'Code', cmd: 'Lệnh' },
    open: 'Mở',
    copied: 'Đã chép',
    noResults: 'Không tìm thấy kết quả',
    searchPrompt: 'Nhập tối thiểu 2 ký tự',
    exportTitle: 'Xuất & Tách phiên',
    exportAll: 'Toàn bộ lượt',
    exportUntil: 'Đến lượt',
    exportMd: 'Markdown',
    exportJsonl: 'JSONL',
    exportFork: 'Chép Fork',
    ratesTitle: 'Đơn giá ($ / 1M token)',
    pricingMode: 'Chế độ giá',
    modeStandard: 'Chuẩn',
    modePromo: 'Ưu đãi',
    saveRates: 'Lưu giá',
    resetAll: 'Mặc định',
    saved: 'Đã lưu',
    invalidRate: 'Đơn giá phải là số hợp lệ trong khoảng 0–1000',
    prefsTitle: 'Tùy chọn',
    language: 'Ngôn ngữ',
    followLatest: 'Tự theo phiên mới nhất',
    warnAt: 'Cảnh báo ngữ cảnh',
    ctxLimit: 'Giới hạn ngữ cảnh',
    auto: 'Tự động (DB)',
    retry: 'Thử lại',
    errors: 'lỗi',
    diagTitle: 'Nguồn dữ liệu local (Read-Only)',
    kinds: { prompt: 'Prompt', reply: 'Trả lời', code: 'Code', cmd: 'Lệnh' },
  },
  en: {
    tabs: { session: 'Session', usage: 'Usage', search: 'Search', config: 'Export & Rates' },
    context: 'Context',
    breakdown: 'Breakdown',
    checkpoints: 'Compactions',
    cacheHit: 'Cache Hit',
    cacheWarm: 'Cache',
    cacheExpired: 'TTL expired',
    speed: 'Speed',
    tokens: 'Tokens',
    cost: 'Est. Cost',
    turns: 'Turns',
    sessionTrend: 'Session Charts',
    chartCtx: 'Context',
    chartTurns: 'Turns',
    chartSpeed: 'Speed',
    tokenMix: 'Token & Cost Split',
    heatmap: '53-Week Activity',
    toolBurn: 'Tool Consumption',
    topSessions: 'Top Sessions',
    budgetTitle: 'Budget',
    budgetDaily: 'Today',
    budgetWeekly: '7D',
    dailyBudget: 'Daily Budget ($)',
    weeklyBudget: 'Weekly Budget ($)',
    overhead: 'Base',
    chatLbl: 'Chat',
    perTurn: '/turn',
    turnsLeft: 'turns',
    toolCats: { cmd: 'Command', read: 'Read', edit: 'Edit', search: 'Search', subagent: 'Subagent', other: 'Other' },
    subagents: 'Subagents',
    combined: 'Total',
    backParent: 'Parent',
    noSession: 'No local sessions found under ~/.gemini/',
    noSessionHint: 'Run Antigravity or Gemini CLI, or set sessionLens.geminiHome in VS Code Settings.',
    noTools: 'No tool calls',
    ranges: { '5h': '5h', today: 'Today', '24h': '24h', '7d': '7D', '30d': '30D', all: 'All' },
    allSources: 'All sources',
    allModels: 'All models',
    allConvs: 'All sessions',
    requests: 'Requests',
    daily: 'Daily',
    byModel: 'By Model',
    recentLog: 'Request Events',
    logSearchPlaceholder: 'Filter model, session, error…',
    filterAll: 'All',
    filterErr: 'Errors',
    filterDrop: 'Cache Drop',
    colModel: 'Model',
    colReq: 'Req',
    colTokens: 'Tokens',
    colCache: 'Cache',
    colCost: 'Cost',
    searchPlaceholder: 'Search prompts, code, commands…',
    scopes: { all: 'All', text: 'Text', code: 'Code', cmd: 'Cmd' },
    open: 'Open',
    copied: 'Copied',
    noResults: 'No matching results',
    searchPrompt: 'Enter at least 2 characters',
    exportTitle: 'Export & Fork Session',
    exportAll: 'All turns',
    exportUntil: 'Up to turn',
    exportMd: 'Markdown',
    exportJsonl: 'JSONL',
    exportFork: 'Copy Fork',
    ratesTitle: 'Rates ($ / 1M tokens)',
    pricingMode: 'Pricing Mode',
    modeStandard: 'Standard',
    modePromo: 'Promo',
    saveRates: 'Save Rates',
    resetAll: 'Reset',
    saved: 'Saved',
    invalidRate: 'Rates must be finite numbers between 0 and 1000',
    prefsTitle: 'Preferences',
    language: 'Language',
    followLatest: 'Auto-follow latest session',
    warnAt: 'Context Warning',
    ctxLimit: 'Context Limit',
    auto: 'Auto (DB)',
    retry: 'Retry',
    errors: 'err',
    diagTitle: 'Local Data Sources (Read-Only)',
    kinds: { prompt: 'Prompt', reply: 'Reply', code: 'Code', cmd: 'Cmd' },
  },
};

