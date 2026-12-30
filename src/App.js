import React, {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  CalendarDays,
  ChevronDown,
  Copy,
  DollarSign,
  Download,
  Plus,
  Redo2,
  Search,
  Target,
  Trash2,
  TrendingUp,
  Undo2,
  Upload,
  Wallet,
  Zap,
  Cloud,
  Loader2,
  Moon,
  Sun,
  CheckCircle2,
  AlertTriangle,
  Megaphone,
  PieChart as PieIcon,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Label,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, onAuthStateChanged, signInAnonymously } from "firebase/auth";
import {
  getFirestore,
  doc,
  onSnapshot,
  setDoc,
  updateDoc,
  FieldPath,
  deleteField,
  serverTimestamp,
} from "firebase/firestore";

/* =========================
   Firebase
========================= */
const firebaseConfig = {
  apiKey: "AIzaSyBGWCKe1mw87g_KRtt-Ar3ffeAExOoYJrg",
  authDomain: "enterprise-e7704.firebaseapp.com",
  projectId: "enterprise-e7704",
  storageBucket: "enterprise-e7704.firebasestorage.app",
  messagingSenderId: "435446255525",
  appId: "1:435446255525:web:2512ca7223e61e2add224c",
};

const fbApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
const fbAuth = getAuth(fbApp);
const fbDb = getFirestore(fbApp);

/* =========================
   Constants
========================= */
const STORAGE_KEY = "hq_revenue_warroom_v51_final";
const CLIENT_ID_KEY = "hq_revenue_warroom_v51_client_id";
// 尚未成功上雲的月份清單（"年::月"）；跨工作階段保存，重開頁面不會被遠端舊資料蓋掉
const DIRTY_KEY = "hq_revenue_warroom_v51_dirty_months";
const FIRESTORE_COLLECTION = "warrooms";
const FIRESTORE_DOC_ID = "hq-revenue-warroom-v51";

const FIXED_CHANNELS = [
  { key: "pos", label: "POS", color: "#FBBF24" },
  { key: "web", label: "網店", color: "#38BDF8" },
  { key: "shopee", label: "蝦皮", color: "#EF4444" },
];

const DEFAULT_DYNAMIC_CHANNELS = ["momo", "other"];
const DEFAULT_AD_CHANNELS = ["shopee", "google", "fb", "momo", "other"];

// 通路名稱規則：中英數/底線/連字號、至多 12 字，並擋掉資料欄位保留字，
// 避免撞壞列結構（day）、總計欄（total）或 CSV 逗號分隔
const RESERVED_CHANNEL_KEYS = ["day", "total"];
const CHANNEL_KEY_RE = /^[a-z0-9一-龥_-]{1,12}$/;

// 廣告渠道 → 營收通路歸因表（老闆定案：網店=Google+Meta、蝦皮=蝦皮、POS 不歸因）。
// 之後新增廣告渠道在此補一行即可自動納入通路 ROAS；
// 查無對應且無同名營收通路者，會被列為「未歸因廣告費」提醒
const AD_ATTRIBUTION = { google: "web", fb: "web", shopee: "shopee", momo: "momo" };

// 自動餵數維護的欄位（bot 每日寫入，手改會被次日校正回 API 真值）
const AUTO_REV_KEYS = ["web", "pos", "shopee", "momo", "coupang"];
// 2026-12-30 才接的平台（momo_feed.py、coupang_feed.py，每次更正昨天那個月和前一個月）。
// since 更早的月份是老闆自己打的，照舊當手打；cloud＝雲端 feedAt…、feedDataTo… 後面那段字
const LATER_FEEDS = {
  momo: { since: "2026-11", cloud: "Momo" },
  coupang: { since: "2026-11", cloud: "Coupang" },
};
const LATER_KEYS = Object.keys(LATER_FEEDS);
function autoRevKeys(year, monthTab) {
  const { calendarYear, calendarMonth } = getCalendarYearMonth(year, monthTab);
  const ym = `${calendarYear}-${String(calendarMonth).padStart(2, "0")}`;
  return AUTO_REV_KEYS.filter((k) => ym >= (LATER_FEEDS[k]?.since || ""));
}
// 雲端那份裡，這些平台各自的更新時間和資料到哪一天
const laterFieldsOf = (src) =>
  Object.fromEntries(
    LATER_KEYS.flatMap((k) => [`feedAt${LATER_FEEDS[k].cloud}`, `feedDataTo${LATER_FEEDS[k].cloud}`])
      .filter((f) => src?.[f])
      .map((f) => [f, src[f]])
  );
const laterDataTo = (src, key) => src?.[`feedDataTo${LATER_FEEDS[key].cloud}`];
// 自動抓到這個月的幾號：0＝一天都還沒有，31＝整個月都有；不是自動的月份、或還沒抓過也是 0
function laterCoverOf(src, key, year, monthTab) {
  const to = laterDataTo(src, key);
  return to && autoRevKeys(year, monthTab).includes(key) ? feedCoverDay(to, to, year, monthTab) : 0;
}
const AUTO_AD_KEYS = ["google", "fb", "shopee"];

// 決策基準線：網店 ROAS 基準（Google Ads 帳戶基準 6.7x）、行銷費常態佔營收 ≤9%
// 蝦皮基準＝2026 年 4-8 月實際 ROAS 中位數（4.0/11.1/13.2/11.1/17.5），老闆可隨時改
const ROAS_BENCHMARKS = { web: 6.7, shopee: 11 };
const AD_PCT_NORM = 9;

const YEAR_OPTIONS = Array.from({ length: 31 }, (_, i) => String(2024 + i));

const MONTH_TABS = [
  "4月",
  "5月",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
  "1月",
  "2月",
  "3月",
];

const CURRENT_MONTH_TAB = `${new Date().getMonth() + 1}月`;

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

// 台灣國定假日（依實際日曆年，key 為「月-日」）。
// 只需列「放假日」：影響平/假日分析、異常偵測基準與表格標示；
// 農曆節日每年不同，政府公布次年行事曆後在此增修即可。
const TW_HOLIDAYS = {
  2024: {
    "1-1": "元旦",
    "2-8": "春節彈休",
    "2-9": "除夕",
    "2-12": "初三",
    "2-13": "春節補假",
    "2-14": "春節補假",
    "2-28": "和平紀念日",
    "4-4": "兒童節/清明",
    "4-5": "清明補假",
    "5-1": "勞動節",
    "6-10": "端午節",
    "9-17": "中秋節",
    "10-10": "國慶日",
  },
  2025: {
    "1-1": "元旦",
    "1-27": "小年夜",
    "1-28": "除夕",
    "1-29": "初一",
    "1-30": "初二",
    "1-31": "初三",
    "2-28": "和平紀念日",
    "4-3": "清明連假",
    "4-4": "兒童節/清明",
    "5-1": "勞動節",
    "5-30": "端午補假",
    "9-29": "教師節補假",
    "10-6": "中秋節",
    "10-10": "國慶日",
    "10-24": "光復節補假",
    "12-25": "行憲紀念日",
  },
  2026: {
    "1-1": "元旦",
    "2-16": "除夕",
    "2-17": "初一",
    "2-18": "初二",
    "2-19": "初三",
    "2-20": "春節補假",
    "2-27": "228補假",
    "4-3": "兒童節補假",
    "4-6": "清明補假",
    "5-1": "勞動節",
    "6-19": "端午節",
    "9-25": "中秋節",
    "9-28": "教師節",
    "10-9": "國慶補假",
    "10-26": "光復節補假",
    "12-25": "行憲紀念日",
  },
  // 2027（民國 116 年）依行政院 2026-05 核定之政府行政機關辦公日曆表補齊（全年 0 補班日）
  2027: {
    "1-1": "元旦",
    "2-4": "小年夜",
    "2-5": "除夕",
    "2-6": "春節初一",
    "2-7": "春節初二",
    "2-8": "春節初三",
    "2-9": "春節補假",
    "2-10": "春節補假",
    "2-28": "和平紀念日",
    "3-1": "228補假",
    "4-4": "兒童節",
    "4-5": "清明節",
    "4-6": "兒童節補假",
    "4-30": "勞動節補假",
    "5-1": "勞動節",
    "6-9": "端午節",
    "9-15": "中秋節",
    "9-28": "教師節",
    "10-10": "國慶日",
    "10-11": "國慶補假",
    "10-25": "光復節",
    "12-24": "行憲補假",
    "12-25": "行憲紀念日",
    "12-31": "元旦補假(2028)",
  },
};

// 會計年度 4月起算：1~3月屬於「前一年度」
const _now = new Date();
const CURRENT_FISCAL_YEAR = String(
  _now.getMonth() + 1 >= 4 ? _now.getFullYear() : _now.getFullYear() - 1
);
const DEFAULT_YEAR = YEAR_OPTIONS.includes(CURRENT_FISCAL_YEAR)
  ? CURRENT_FISCAL_YEAR
  : YEAR_OPTIONS[0];

const PRELOADED_DATA = {
  2024: {
    "3月": {
      adSpend: {
        shopee: 100000,
        google: 129000,
        fb: 74004,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 8005, web: 8325, shopee: 14905, momo: 0, other: 0 },
        { pos: 0, web: 11213, shopee: 8799, momo: 0, other: 0 },
        { pos: 43160, web: 48369, shopee: 30984, momo: 0, other: 0 },
        { pos: 5800, web: 19925, shopee: 5705, momo: 0, other: 0 },
        { pos: 10000, web: 29578, shopee: 10452, momo: 0, other: 0 },
        { pos: 25400, web: 11840, shopee: 3398, momo: 0, other: 0 },
        { pos: 58900, web: 11982, shopee: 8355, momo: 0, other: 0 },
        { pos: 800, web: 18803, shopee: 7749, momo: 0, other: 0 },
        { pos: 0, web: 20366, shopee: 20449, momo: 0, other: 0 },
        { pos: 24440, web: 10261, shopee: 7250, momo: 0, other: 0 },
        { pos: 68775, web: 26115, shopee: 8866, momo: 0, other: 0 },
        { pos: 18335, web: 29125, shopee: 16894, momo: 0, other: 0 },
        { pos: 55150, web: 32525, shopee: 7106, momo: 0, other: 0 },
        { pos: 47700, web: 8481, shopee: 9065, momo: 0, other: 0 },
        { pos: 6000, web: 37550, shopee: 11202, momo: 0, other: 0 },
        { pos: 0, web: 24913, shopee: 13756, momo: 0, other: 0 },
        { pos: 24935, web: 54869, shopee: 21024, momo: 0, other: 0 },
        { pos: 20400, web: 50140, shopee: 52494, momo: 0, other: 0 },
        { pos: 81150, web: 10909, shopee: 8945, momo: 0, other: 0 },
        { pos: 100570, web: 46044, shopee: 13812, momo: 0, other: 0 },
        { pos: 70900, web: 13851, shopee: 19610, momo: 0, other: 0 },
        { pos: 11850, web: 19836, shopee: 9281, momo: 0, other: 0 },
        { pos: 152390, web: 11024, shopee: 20941, momo: 0, other: 0 },
        { pos: 39550, web: 45913, shopee: 16148, momo: 0, other: 0 },
        { pos: 11560, web: 15400, shopee: 17900, momo: 0, other: 0 },
        { pos: 40975, web: 37974, shopee: 18498, momo: 0, other: 0 },
        { pos: 42925, web: 21888, shopee: 25205, momo: 0, other: 0 },
        { pos: 27480, web: 66168, shopee: 8130, momo: 0, other: 0 },
        { pos: 14700, web: 7175, shopee: 11933, momo: 0, other: 0 },
        { pos: 0, web: 10125, shopee: 8862, momo: 0, other: 0 },
        { pos: 81867, web: 37139, shopee: 8933, momo: 0, other: 0 },
      ],
    },
    "2月": {
      adSpend: {
        shopee: 105700,
        google: 113962,
        fb: 81890,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 7235, web: 19790, shopee: 9726, momo: 0, other: 0 },
        { pos: 0, web: 29498, shopee: 17099, momo: 0, other: 0 },
        { pos: 84250, web: 80650, shopee: 17980, momo: 0, other: 0 },
        { pos: 114074, web: 134829, shopee: 22183, momo: 0, other: 0 },
        { pos: 17850, web: 98941, shopee: 14591, momo: 0, other: 0 },
        { pos: 49437, web: 55133, shopee: 6670, momo: 0, other: 0 },
        { pos: 54965, web: 24224, shopee: 10620, momo: 0, other: 0 },
        { pos: 6375, web: 47653, shopee: 17840, momo: 0, other: 0 },
        { pos: 0, web: 12831, shopee: 29222, momo: 0, other: 0 },
        { pos: 0, web: 13865, shopee: 9599, momo: 0, other: 0 },
        { pos: 0, web: 10099, shopee: 7875, momo: 0, other: 0 },
        { pos: 0, web: 7712, shopee: 8877, momo: 0, other: 0 },
        { pos: 0, web: 17108, shopee: 9653, momo: 0, other: 0 },
        { pos: 0, web: 23524, shopee: 8150, momo: 0, other: 0 },
        { pos: 0, web: 9074, shopee: 13366, momo: 0, other: 0 },
        { pos: 0, web: 18981, shopee: 4010, momo: 0, other: 0 },
        { pos: 74340, web: 23027, shopee: 5650, momo: 0, other: 0 },
        { pos: 102200, web: 17363, shopee: 34867, momo: 0, other: 0 },
        { pos: 63900, web: 24839, shopee: 15490, momo: 0, other: 0 },
        { pos: 49500, web: 22521, shopee: 12355, momo: 0, other: 0 },
        { pos: 4550, web: 23832, shopee: 12085, momo: 0, other: 0 },
        { pos: 10760, web: 19479, shopee: 9745, momo: 0, other: 0 },
        { pos: 0, web: 10171, shopee: 12671, momo: 0, other: 0 },
        { pos: 47750, web: 26269, shopee: 3350, momo: 0, other: 0 },
        { pos: 47600, web: 15133, shopee: 12871, momo: 0, other: 0 },
        { pos: 8650, web: 21429, shopee: 5500, momo: 0, other: 0 },
        { pos: 28570, web: 7096, shopee: 12423, momo: 0, other: 0 },
        { pos: 43700, web: 36959, shopee: 7792, momo: 0, other: 0 },
      ],
    },
    "1月": {
      adSpend: {
        shopee: 213400,
        google: 212790,
        fb: 81100,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 38300, web: 40097, shopee: 43423, momo: 0, other: 0 },
        { pos: 155695, web: 58105, shopee: 31582, momo: 0, other: 0 },
        { pos: 39750, web: 24935, shopee: 15190, momo: 0, other: 0 },
        { pos: 33915, web: 34875, shopee: 12515, momo: 0, other: 0 },
        { pos: 0, web: 40849, shopee: 16598, momo: 0, other: 0 },
        { pos: 33675, web: 39652, shopee: 28314, momo: 0, other: 0 },
        { pos: 33500, web: 80413, shopee: 34948, momo: 0, other: 0 },
        { pos: 13250, web: 91858, shopee: 20681, momo: 0, other: 0 },
        { pos: 173832, web: 35714, shopee: 56310, momo: 0, other: 0 },
        { pos: 19650, web: 53703, shopee: 18282, momo: 0, other: 0 },
        { pos: 12685, web: 30914, shopee: 59212, momo: 0, other: 0 },
        { pos: 0, web: 52875, shopee: 57307, momo: 0, other: 0 },
        { pos: 68205, web: 43285, shopee: 42424, momo: 0, other: 0 },
        { pos: 394660, web: 142279, shopee: 22744, momo: 0, other: 0 },
        { pos: 66940, web: 103968, shopee: 68360, momo: 0, other: 0 },
        { pos: 59900, web: 126026, shopee: 27606, momo: 0, other: 0 },
        { pos: 145440, web: 85056, shopee: 31489, momo: 0, other: 0 },
        { pos: 19970, web: 77596, shopee: 51262, momo: 0, other: 0 },
        { pos: 0, web: 110780, shopee: 33566, momo: 0, other: 0 },
        { pos: 297235, web: 77390, shopee: 42165, momo: 0, other: 0 },
        { pos: 59131, web: 93946, shopee: 25368, momo: 0, other: 0 },
        { pos: 175343, web: 65127, shopee: 37677, momo: 0, other: 0 },
        { pos: 38800, web: 40133, shopee: 31422, momo: 0, other: 0 },
        { pos: 27425, web: 110963, shopee: 23332, momo: 0, other: 0 },
        { pos: 31890, web: 72038, shopee: 26105, momo: 0, other: 0 },
        { pos: 0, web: 25187, shopee: 11501, momo: 0, other: 0 },
        { pos: 101650, web: 43380, shopee: 5130, momo: 0, other: 0 },
        { pos: 64264, web: 34610, shopee: 8545, momo: 0, other: 0 },
        { pos: 4011, web: 36957, shopee: 10700, momo: 0, other: 0 },
        { pos: 4400, web: 24528, shopee: 5245, momo: 0, other: 0 },
        { pos: 3700, web: 26092, shopee: 7654, momo: 0, other: 0 },
      ],
    },
    "12月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 0, web: 13526, shopee: 38062, momo: 0, other: 0 },
        { pos: 40350, web: 38032, shopee: 13880, momo: 0, other: 0 },
        { pos: 111740, web: 67358, shopee: 14660, momo: 0, other: 0 },
        { pos: 106600, web: 9564, shopee: 15757, momo: 0, other: 0 },
        { pos: 61815, web: 16746, shopee: 4630, momo: 0, other: 0 },
        { pos: 8300, web: 19617, shopee: 21850, momo: 0, other: 0 },
        { pos: 15200, web: 17753, shopee: 14498, momo: 0, other: 0 },
        { pos: 0, web: 21991, shopee: 3660, momo: 0, other: 0 },
        { pos: 189975, web: 106606, shopee: 8350, momo: 0, other: 0 },
        { pos: 184858, web: 53049, shopee: 12115, momo: 0, other: 0 },
        { pos: 97068, web: 42957, shopee: 28686, momo: 0, other: 0 },
        { pos: 10100, web: 89352, shopee: 59539, momo: 0, other: 0 },
        { pos: 55411, web: 12742, shopee: 15222, momo: 0, other: 0 },
        { pos: 27540, web: 25920, shopee: 20500, momo: 0, other: 0 },
        { pos: 0, web: 31085, shopee: 17557, momo: 0, other: 0 },
        { pos: 106600, web: 57826, shopee: 17447, momo: 0, other: 0 },
        { pos: 27950, web: 63405, shopee: 10739, momo: 0, other: 0 },
        { pos: 15650, web: 26275, shopee: 27157, momo: 0, other: 0 },
        { pos: 21480, web: 9030, shopee: 7948, momo: 0, other: 0 },
        { pos: 44545, web: 42545, shopee: 20195, momo: 0, other: 0 },
        { pos: 7490, web: 35967, shopee: 8338, momo: 0, other: 0 },
        { pos: 0, web: 12916, shopee: 18206, momo: 0, other: 0 },
        { pos: 48995, web: 53431, shopee: 15600, momo: 0, other: 0 },
        { pos: 40200, web: 57851, shopee: 23128, momo: 0, other: 0 },
        { pos: 65400, web: 10951, shopee: 27642, momo: 0, other: 0 },
        { pos: 58525, web: 25924, shopee: 23367, momo: 0, other: 0 },
        { pos: 39800, web: 31415, shopee: 18125, momo: 0, other: 0 },
        { pos: 29050, web: 22744, shopee: 25475, momo: 0, other: 0 },
        { pos: 0, web: 37278, shopee: 29873, momo: 0, other: 0 },
        { pos: 58750, web: 49444, shopee: 24649, momo: 0, other: 0 },
        { pos: 101950, web: 25372, shopee: 50421, momo: 0, other: 0 },
      ],
    },
    "11月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 123040, web: 40165, shopee: 11569, momo: 0, other: 0 },
        { pos: 21300, web: 40862, shopee: 7876, momo: 0, other: 0 },
        { pos: 0, web: 36781, shopee: 31850, momo: 0, other: 0 },
        { pos: 265940, web: 86053, shopee: 2674, momo: 0, other: 0 },
        { pos: 205400, web: 11811, shopee: 6735, momo: 0, other: 0 },
        { pos: 211620, web: 32401, shopee: 11710, momo: 0, other: 0 },
        { pos: 12799, web: 79485, shopee: 6110, momo: 0, other: 0 },
        { pos: 931689, web: 50790, shopee: 4775, momo: 0, other: 0 },
        { pos: 13868, web: 107933, shopee: 9520, momo: 0, other: 0 },
        { pos: 0, web: 70171, shopee: 9285, momo: 0, other: 0 },
        { pos: 98707, web: 213433, shopee: 82378, momo: 0, other: 0 },
        { pos: 22401, web: 10813, shopee: 18307, momo: 0, other: 0 },
        { pos: 164914, web: 3235, shopee: 10496, momo: 0, other: 0 },
        { pos: 8450, web: 9338, shopee: 15460, momo: 0, other: 0 },
        { pos: 138450, web: 13840, shopee: 5195, momo: 0, other: 0 },
        { pos: 55400, web: 26308, shopee: 15206, momo: 0, other: 0 },
        { pos: 0, web: 22927, shopee: 4674, momo: 0, other: 0 },
        { pos: 159950, web: 22937, shopee: 36369, momo: 0, other: 0 },
        { pos: 17100, web: 49521, shopee: 12185, momo: 0, other: 0 },
        { pos: 64800, web: 36689, shopee: 12610, momo: 0, other: 0 },
        { pos: 98525, web: 19282, shopee: 8390, momo: 0, other: 0 },
        { pos: 39700, web: 15445, shopee: 3157, momo: 0, other: 0 },
        { pos: 43000, web: 11885, shopee: 2925, momo: 0, other: 0 },
        { pos: 0, web: 15395, shopee: 15672, momo: 0, other: 0 },
        { pos: 332610, web: 2995, shopee: 19606, momo: 0, other: 0 },
        { pos: 32275, web: 19454, shopee: 6710, momo: 0, other: 0 },
        { pos: 21750, web: 10896, shopee: 16502, momo: 0, other: 0 },
        { pos: 81925, web: 16588, shopee: 5850, momo: 0, other: 0 },
        { pos: 123250, web: 35864, shopee: 11468, momo: 0, other: 0 },
        { pos: 74900, web: 6045, shopee: 16673, momo: 0, other: 0 },
      ],
    },
    "10月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 110200, web: 38163, shopee: 2725, momo: 0, other: 0 },
        { pos: 9125, web: 20040, shopee: 34120, momo: 0, other: 0 },
        { pos: 22300, web: 33327, shopee: 4625, momo: 0, other: 0 },
        { pos: 31600, web: 6385, shopee: 18437, momo: 0, other: 0 },
        { pos: 49790, web: 24658, shopee: 13891, momo: 0, other: 0 },
        { pos: 0, web: 19326, shopee: 19261, momo: 0, other: 0 },
        { pos: 29750, web: 11712, shopee: 6470, momo: 0, other: 0 },
        { pos: 24695, web: 70208, shopee: 10328, momo: 0, other: 0 },
        { pos: 64550, web: 12237, shopee: 12400, momo: 0, other: 0 },
        { pos: 38100, web: 28196, shopee: 37161, momo: 0, other: 0 },
        { pos: 86590, web: 17064, shopee: 2292, momo: 0, other: 0 },
        { pos: 16750, web: 9763, shopee: 4948, momo: 0, other: 0 },
        { pos: 0, web: 20867, shopee: 1150, momo: 0, other: 0 },
        { pos: 90051, web: 2241, shopee: 3875, momo: 0, other: 0 },
        { pos: 80100, web: 55455, shopee: 13380, momo: 0, other: 0 },
        { pos: 68647, web: 17126, shopee: 5579, momo: 0, other: 0 },
        { pos: 49925, web: 9386, shopee: 12680, momo: 0, other: 0 },
        { pos: 155575, web: 46790, shopee: 8614, momo: 0, other: 0 },
        { pos: 77250, web: 6099, shopee: 5100, momo: 0, other: 0 },
        { pos: 0, web: 7991, shopee: 4985, momo: 0, other: 0 },
        { pos: 402650, web: 49375, shopee: 3557, momo: 0, other: 0 },
        { pos: 121000, web: 37891, shopee: 11778, momo: 0, other: 0 },
        { pos: 146340, web: 32300, shopee: 10099, momo: 0, other: 0 },
        { pos: 101210, web: 26698, shopee: 5760, momo: 0, other: 0 },
        { pos: 130740, web: 13090, shopee: 11225, momo: 0, other: 0 },
        { pos: 45565, web: 26575, shopee: 2520, momo: 0, other: 0 },
        { pos: 108000, web: 20038, shopee: 3070, momo: 0, other: 0 },
        { pos: 101400, web: 29670, shopee: 4225, momo: 0, other: 0 },
        { pos: 101850, web: 33140, shopee: 5865, momo: 0, other: 0 },
        { pos: 210000, web: 18234, shopee: 7700, momo: 0, other: 0 },
        { pos: 16975, web: 14641, shopee: 1809, momo: 0, other: 0 },
      ],
    },
    "9月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 0, web: 38884, shopee: 8941, momo: 0, other: 0 },
        { pos: 167710, web: 29576, shopee: 17285, momo: 0, other: 0 },
        { pos: 43740, web: 12140, shopee: 11440, momo: 0, other: 0 },
        { pos: 83620, web: 21692, shopee: 9175, momo: 0, other: 0 },
        { pos: 48525, web: 49717, shopee: 8500, momo: 0, other: 0 },
        { pos: 31725, web: 73668, shopee: 7100, momo: 0, other: 0 },
        { pos: 4150, web: 6058, shopee: 17770, momo: 0, other: 0 },
        { pos: 0, web: 29562, shopee: 20025, momo: 0, other: 0 },
        { pos: 14880, web: 21916, shopee: 29054, momo: 0, other: 0 },
        { pos: 28830, web: 49789, shopee: 21386, momo: 0, other: 0 },
        { pos: 7475, web: 49161, shopee: 8801, momo: 0, other: 0 },
        { pos: 51650, web: 33538, shopee: 1375, momo: 0, other: 0 },
        { pos: 31300, web: 23437, shopee: 6083, momo: 0, other: 0 },
        { pos: 8903, web: 39809, shopee: 1450, momo: 0, other: 0 },
        { pos: 0, web: 28068, shopee: 14442, momo: 0, other: 0 },
        { pos: 26500, web: 20155, shopee: 8580, momo: 0, other: 0 },
        { pos: 15900, web: 36017, shopee: 5047, momo: 0, other: 0 },
        { pos: 37900, web: 35850, shopee: 6143, momo: 0, other: 0 },
        { pos: 28960, web: 26121, shopee: 2300, momo: 0, other: 0 },
        { pos: 43750, web: 23751, shopee: 7285, momo: 0, other: 0 },
        { pos: 15775, web: 6534, shopee: 8287, momo: 0, other: 0 },
        { pos: 0, web: 8740, shopee: 10220, momo: 0, other: 0 },
        { pos: 0, web: 35891, shopee: 3850, momo: 0, other: 0 },
        { pos: 0, web: 3785, shopee: 3660, momo: 0, other: 0 },
        { pos: 0, web: 7507, shopee: 14440, momo: 0, other: 0 },
        { pos: 0, web: 0, shopee: 6422, momo: 0, other: 0 },
        { pos: 0, web: 9472, shopee: 4469, momo: 0, other: 0 },
        { pos: 0, web: 18669, shopee: 6130, momo: 0, other: 0 },
        { pos: 0, web: 11452, shopee: 4893, momo: 0, other: 0 },
        { pos: 147475, web: 24911, shopee: 7634, momo: 0, other: 0 },
      ],
    },
    "8月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 25420, web: 52683, shopee: 6905, momo: 0, other: 0 },
        { pos: 22924, web: 24413, shopee: 11815, momo: 0, other: 0 },
        { pos: 22550, web: 11821, shopee: 15460, momo: 0, other: 0 },
        { pos: 0, web: 24473, shopee: 6159, momo: 0, other: 0 },
        { pos: 40862, web: 69736, shopee: 9285, momo: 0, other: 0 },
        { pos: 48064, web: 53379, shopee: 14626, momo: 0, other: 0 },
        { pos: 420117, web: 43246, shopee: 23225, momo: 0, other: 0 },
        { pos: 38113, web: 94310, shopee: 36509, momo: 0, other: 0 },
        { pos: 31650, web: 34828, shopee: 6592, momo: 0, other: 0 },
        { pos: 23700, web: 36475, shopee: 2500, momo: 0, other: 0 },
        { pos: 0, web: 13135, shopee: 3185, momo: 0, other: 0 },
        { pos: 45315, web: 18672, shopee: 14142, momo: 0, other: 0 },
        { pos: 23800, web: 6571, shopee: 3160, momo: 0, other: 0 },
        { pos: 45750, web: 59858, shopee: 3674, momo: 0, other: 0 },
        { pos: 42980, web: 17237, shopee: 7128, momo: 0, other: 0 },
        { pos: 72800, web: 36421, shopee: 7450, momo: 0, other: 0 },
        { pos: 51200, web: 8140, shopee: 17775, momo: 0, other: 0 },
        { pos: 0, web: 4518, shopee: 35227, momo: 0, other: 0 },
        { pos: 31970, web: 38445, shopee: 5550, momo: 0, other: 0 },
        { pos: 24225, web: 39340, shopee: 1760, momo: 0, other: 0 },
        { pos: 17065, web: 47593, shopee: 6505, momo: 0, other: 0 },
        { pos: 4970, web: 11325, shopee: 8626, momo: 0, other: 0 },
        { pos: 18200, web: 39315, shopee: 3900, momo: 0, other: 0 },
        { pos: 22065, web: 40253, shopee: 3462, momo: 0, other: 0 },
        { pos: 0, web: 15869, shopee: 8847, momo: 0, other: 0 },
        { pos: 52150, web: 23147, shopee: 9195, momo: 0, other: 0 },
        { pos: 83500, web: 24559, shopee: 25360, momo: 0, other: 0 },
        { pos: 20100, web: 2430, shopee: 11500, momo: 0, other: 0 },
        { pos: 4180, web: 87868, shopee: 15595, momo: 0, other: 0 },
        { pos: 15560, web: 27198, shopee: 9451, momo: 0, other: 0 },
        { pos: 17960, web: 25486, shopee: 5565, momo: 0, other: 0 },
      ],
    },
    "7月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 112240, web: 46333, shopee: 6892, momo: 0, other: 0 },
        { pos: 48900, web: 3180, shopee: 5040, momo: 0, other: 0 },
        { pos: 62600, web: 22399, shopee: 8394, momo: 0, other: 0 },
        { pos: 146850, web: 17317, shopee: 11950, momo: 0, other: 0 },
        { pos: 26100, web: 9900, shopee: 3150, momo: 0, other: 0 },
        { pos: 6200, web: 10548, shopee: 12929, momo: 0, other: 0 },
        { pos: 0, web: 18494, shopee: 26305, momo: 0, other: 0 },
        { pos: 73400, web: 24970, shopee: 900, momo: 0, other: 0 },
        { pos: 40950, web: 18937, shopee: 1450, momo: 0, other: 0 },
        { pos: 21775, web: 15362, shopee: 3333, momo: 0, other: 0 },
        { pos: 39735, web: 7460, shopee: 1550, momo: 0, other: 0 },
        { pos: 16490, web: 32019, shopee: 7304, momo: 0, other: 0 },
        { pos: 9100, web: 14999, shopee: 6269, momo: 0, other: 0 },
        { pos: 4750, web: 16865, shopee: 5244, momo: 0, other: 0 },
        { pos: 80205, web: 15669, shopee: 3423, momo: 0, other: 0 },
        { pos: 75300, web: 1921, shopee: 2850, momo: 0, other: 0 },
        { pos: 46900, web: 24095, shopee: 7390, momo: 0, other: 0 },
        { pos: 9200, web: 34455, shopee: 11538, momo: 0, other: 0 },
        { pos: 21525, web: 10740, shopee: 7334, momo: 0, other: 0 },
        { pos: 4100, web: 93534, shopee: 2070, momo: 0, other: 0 },
        { pos: 0, web: 10304, shopee: 6350, momo: 0, other: 0 },
        { pos: 38055, web: 23101, shopee: 11430, momo: 0, other: 0 },
        { pos: 14075, web: 26157, shopee: 3680, momo: 0, other: 0 },
        { pos: 3180, web: 38834, shopee: 16003, momo: 0, other: 0 },
        { pos: 0, web: 36204, shopee: 17764, momo: 0, other: 0 },
        { pos: 48600, web: 16725, shopee: 7644, momo: 0, other: 0 },
        { pos: 25000, web: 5360, shopee: 1025, momo: 0, other: 0 },
        { pos: 0, web: 17879, shopee: 5110, momo: 0, other: 0 },
        { pos: 33539, web: 4983, shopee: 9830, momo: 0, other: 0 },
        { pos: 52000, web: 38498, shopee: 4400, momo: 0, other: 0 },
        { pos: 72725, web: 13833, shopee: 11457, momo: 0, other: 0 },
      ],
    },
    "6月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 27200, web: 32389, shopee: 6074, momo: 0, other: 0 },
        { pos: 0, web: 20631, shopee: 3892, momo: 0, other: 0 },
        { pos: 168665, web: 33814, shopee: 16305, momo: 0, other: 0 },
        { pos: 73815, web: 25782, shopee: 8630, momo: 0, other: 0 },
        { pos: 90090, web: 21842, shopee: 3500, momo: 0, other: 0 },
        { pos: 211850, web: 14355, shopee: 23902, momo: 0, other: 0 },
        { pos: 115375, web: 53947, shopee: 29279, momo: 0, other: 0 },
        { pos: 133440, web: 18065, shopee: 6821, momo: 0, other: 0 },
        { pos: 0, web: 13260, shopee: 8188, momo: 0, other: 0 },
        { pos: 124850, web: 11084, shopee: 6786, momo: 0, other: 0 },
        { pos: 229420, web: 63261, shopee: 2100, momo: 0, other: 0 },
        { pos: 78125, web: 28768, shopee: 1880, momo: 0, other: 0 },
        { pos: 183320, web: 23210, shopee: 6841, momo: 0, other: 0 },
        { pos: 9500, web: 60582, shopee: 10313, momo: 0, other: 0 },
        { pos: 5600, web: 30845, shopee: 4360, momo: 0, other: 0 },
        { pos: 0, web: 16792, shopee: 6114, momo: 0, other: 0 },
        { pos: 94310, web: 22930, shopee: 6127, momo: 0, other: 0 },
        { pos: 155801, web: 33088, shopee: 31253, momo: 0, other: 0 },
        { pos: 100175, web: 25487, shopee: 14324, momo: 0, other: 0 },
        { pos: 187100, web: 26731, shopee: 2350, momo: 0, other: 0 },
        { pos: 16800, web: 53704, shopee: 4584, momo: 0, other: 0 },
        { pos: 19200, web: 22922, shopee: 14897, momo: 0, other: 0 },
        { pos: 0, web: 7034, shopee: 8510, momo: 0, other: 0 },
        { pos: 142525, web: 32703, shopee: 4250, momo: 0, other: 0 },
        { pos: 40750, web: 15942, shopee: 7366, momo: 0, other: 0 },
        { pos: 38625, web: 8093, shopee: 2994, momo: 0, other: 0 },
        { pos: 46950, web: 4567, shopee: 6834, momo: 0, other: 0 },
        { pos: 51515, web: 10635, shopee: 16595, momo: 0, other: 0 },
        { pos: 29800, web: 10687, shopee: 7470, momo: 0, other: 0 },
        { pos: 0, web: 1755, shopee: 5224, momo: 0, other: 0 },
      ],
    },
    "5月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 35900, web: 22370, shopee: 5143, momo: 0, other: 0 },
        { pos: 65500, web: 6998, shopee: 6900, momo: 0, other: 0 },
        { pos: 98550, web: 21038, shopee: 1510, momo: 0, other: 0 },
        { pos: 45300, web: 6691, shopee: 5290, momo: 0, other: 0 },
        { pos: 0, web: 15655, shopee: 15676, momo: 0, other: 0 },
        { pos: 76100, web: 23625, shopee: 10755, momo: 0, other: 0 },
        { pos: 96350, web: 37590, shopee: 2560, momo: 0, other: 0 },
        { pos: 61200, web: 29495, shopee: 300, momo: 0, other: 0 },
        { pos: 96575, web: 21675, shopee: 4480, momo: 0, other: 0 },
        { pos: 107800, web: 33623, shopee: 8450, momo: 0, other: 0 },
        { pos: 139040, web: 9098, shopee: 10000, momo: 0, other: 0 },
        { pos: 19200, web: 16166, shopee: 1225, momo: 0, other: 0 },
        { pos: 179980, web: 11716, shopee: 16666, momo: 0, other: 0 },
        { pos: 182040, web: 8075, shopee: 9975, momo: 0, other: 0 },
        { pos: 95500, web: 28878, shopee: 3003, momo: 0, other: 0 },
        { pos: 85625, web: 11960, shopee: 1450, momo: 0, other: 0 },
        { pos: 784440, web: 5350, shopee: 6149, momo: 0, other: 0 },
        { pos: 112415, web: 830, shopee: 10029, momo: 0, other: 0 },
        { pos: 26575, web: 23022, shopee: 10030, momo: 0, other: 0 },
        { pos: 136165, web: 57400, shopee: 9925, momo: 0, other: 0 },
        { pos: 232375, web: 10557, shopee: 950, momo: 0, other: 0 },
        { pos: 441925, web: 55631, shopee: 4715, momo: 0, other: 0 },
        { pos: 247240, web: 76313, shopee: 5275, momo: 0, other: 0 },
        { pos: 91025, web: 152329, shopee: 5000, momo: 0, other: 0 },
        { pos: 162050, web: 6329, shopee: 7628, momo: 0, other: 0 },
        { pos: 0, web: 11823, shopee: 5715, momo: 0, other: 0 },
        { pos: 113950, web: 37483, shopee: 11200, momo: 0, other: 0 },
        { pos: 272450, web: 38331, shopee: 500, momo: 0, other: 0 },
        { pos: 242925, web: 17445, shopee: 12541, momo: 0, other: 0 },
        { pos: 164550, web: 8415, shopee: 8634, momo: 0, other: 0 },
        { pos: 324265, web: 14339, shopee: 8738, momo: 0, other: 0 },
      ],
    },
    "4月": {
      adSpend: {
        shopee: 0,
        google: 0,
        fb: 0,
        momo: 0,
        pinkoi: 0,
        panda: 0,
        other: 0,
      },
      daily: [
        { pos: 33700, web: 23563, shopee: 8311, momo: 0, other: 0 },
        { pos: 37500, web: 31613, shopee: 0, momo: 0, other: 0 },
        { pos: 13875, web: 20897, shopee: 2980, momo: 0, other: 0 },
        { pos: 14800, web: 4170, shopee: 11954, momo: 0, other: 0 },
        { pos: 20000, web: 18280, shopee: 7000, momo: 0, other: 0 },
        { pos: 39509, web: 32950, shopee: 1416, momo: 0, other: 0 },
        { pos: 1900, web: 59746, shopee: 14739, momo: 0, other: 0 },
        { pos: 65075, web: 42113, shopee: 1862, momo: 0, other: 0 },
        { pos: 15075, web: 18953, shopee: 10880, momo: 0, other: 0 },
        { pos: 13325, web: 49357, shopee: 3575, momo: 0, other: 0 },
        { pos: 79800, web: 37089, shopee: 4410, momo: 0, other: 0 },
        { pos: 25375, web: 1541, shopee: 2100, momo: 0, other: 0 },
        { pos: 17900, web: 12810, shopee: 300, momo: 0, other: 0 },
        { pos: 8250, web: 30640, shopee: 9750, momo: 0, other: 0 },
        { pos: 62400, web: 31196, shopee: 13550, momo: 0, other: 0 },
        { pos: 24000, web: 11470, shopee: 20460, momo: 0, other: 0 },
        { pos: 9450, web: 16040, shopee: 20600, momo: 0, other: 0 },
        { pos: 41725, web: 7171, shopee: 16359, momo: 0, other: 0 },
        { pos: 44050, web: 36215, shopee: 300, momo: 0, other: 0 },
        { pos: 7800, web: 24131, shopee: 5050, momo: 0, other: 0 },
        { pos: 11475, web: 7100, shopee: 4400, momo: 0, other: 0 },
        { pos: 9800, web: 53867, shopee: 2920, momo: 0, other: 0 },
        { pos: 33050, web: 8035, shopee: 9770, momo: 0, other: 0 },
        { pos: 24250, web: 5930, shopee: 2586, momo: 0, other: 0 },
        { pos: 5850, web: 42502, shopee: 400, momo: 0, other: 0 },
        { pos: 64850, web: 9965, shopee: 4300, momo: 0, other: 0 },
        { pos: 18700, web: 13635, shopee: 2248, momo: 0, other: 0 },
        { pos: 0, web: 18860, shopee: 12320, momo: 0, other: 0 },
        { pos: 29775, web: 17329, shopee: 14460, momo: 0, other: 0 },
        { pos: 35925, web: 18731, shopee: 5320, momo: 0, other: 0 },
      ],
    },
  },
  2025: {
    "2月": {
      adSpend: { shopee: 49762, google: 69014, fb: 57744, momo: 0 },
      daily: [
        { pos: 0, web: 75344, shopee: 27768, momo: 3661, other: 4500 },
        { pos: 89796, web: 109069, shopee: 74623, momo: 2000, other: 0 },
        { pos: 35850, web: 42287, shopee: 26865, momo: 0, other: 0 },
        { pos: 50150, web: 123873, shopee: 19847, momo: 0, other: 0 },
        { pos: 26924, web: 84961, shopee: 31006, momo: 1350, other: 0 },
        { pos: 35965, web: 43923, shopee: 37357, momo: 2080, other: 0 },
        { pos: 41015, web: 53267, shopee: 20450, momo: 0, other: 0 },
        { pos: 3850, web: 60648, shopee: 21009, momo: 0, other: 2190 },
        { pos: 102520, web: 52691, shopee: 31763, momo: 2720, other: 0 },
        { pos: 78075, web: 57649, shopee: 29448, momo: 0, other: 0 },
        { pos: 61500, web: 53965, shopee: 37815, momo: 0, other: 0 },
        { pos: 32075, web: 67506, shopee: 12010, momo: 0, other: 1345 },
        { pos: 106055, web: 33250, shopee: 20409, momo: 0, other: 0 },
        { pos: 39680, web: 5070, shopee: 7480, momo: 0, other: 0 },
        { pos: 0, web: 13705, shopee: 6748, momo: 0, other: 0 },
        { pos: 64185, web: 3000, shopee: 3810, momo: 0, other: 0 },
        { pos: 0, web: 34424, shopee: 6067, momo: 0, other: 0 },
        { pos: 0, web: 26182, shopee: 30916, momo: 0, other: 0 },
        { pos: 4400, web: 10106, shopee: 9030, momo: 0, other: 0 },
        { pos: 16200, web: 36374, shopee: 10379, momo: 3491, other: 0 },
        { pos: 22570, web: 88016, shopee: 8577, momo: 0, other: 0 },
        { pos: 0, web: 59108, shopee: 8370, momo: 0, other: 0 },
        { pos: 0, web: 26699, shopee: 13229, momo: 0, other: 0 },
        { pos: 0, web: 8534, shopee: 20649, momo: 0, other: 0 },
        { pos: 0, web: 13300, shopee: 28016, momo: 0, other: 1350 },
        { pos: 0, web: 11313, shopee: 20900, momo: 0, other: 0 },
        { pos: 0, web: 8203, shopee: 5159, momo: 0, other: 0 },
        { pos: 0, web: 10146, shopee: 4039, momo: 0, other: 600 },
      ],
    },
    "1月": {
      adSpend: { shopee: 69400, google: 80985, fb: 90888, momo: 0, other: 644 },
      daily: [
        { pos: 20199, web: 43090, shopee: 13515, momo: 0, other: 300 },
        { pos: 29750, web: 37931, shopee: 4960, momo: 0, other: 0 },
        { pos: 3875, web: 11627, shopee: 23821, momo: 520, other: 2060 },
        { pos: 0, web: 29064, shopee: 26565, momo: 0, other: 800 },
        { pos: 31525, web: 52051, shopee: 15157, momo: 0, other: 0 },
        { pos: 140075, web: 31102, shopee: 11662, momo: 900, other: 1888 },
        { pos: 29390, web: 40228, shopee: 16106, momo: 300, other: 0 },
        { pos: 192655, web: 71084, shopee: 38805, momo: 0, other: 0 },
        { pos: 68325, web: 22851, shopee: 7700, momo: 0, other: 0 },
        { pos: 25390, web: 36460, shopee: 11736, momo: 0, other: 0 },
        { pos: 0, web: 39523, shopee: 65169, momo: 872, other: 0 },
        { pos: 53500, web: 30709, shopee: 37156, momo: 1360, other: 0 },
        { pos: 41560, web: 65562, shopee: 19407, momo: 900, other: 0 },
        { pos: 98725, web: 92688, shopee: 28986, momo: 0, other: 0 },
        { pos: 14550, web: 90175, shopee: 8590, momo: 0, other: 3770 },
        { pos: 48295, web: 92473, shopee: 34020, momo: 1000, other: 9400 },
        { pos: 71470, web: 49583, shopee: 17330, momo: 3660, other: 1350 },
        { pos: 0, web: 65618, shopee: 62089, momo: 0, other: 0 },
        { pos: 63980, web: 25832, shopee: 16338, momo: 572, other: 0 },
        { pos: 48105, web: 59884, shopee: 17748, momo: 360, other: 0 },
        { pos: 23700, web: 62402, shopee: 4997, momo: 0, other: 1150 },
        { pos: 46935, web: 240148, shopee: 25779, momo: 615, other: 0 },
        { pos: 11400, web: 85190, shopee: 24578, momo: 1675, other: 0 },
        { pos: 16185, web: 55718, shopee: 17636, momo: 670, other: 0 },
        { pos: 0, web: 34830, shopee: 56219, momo: 720, other: 800 },
        { pos: 8200, web: 102150, shopee: 11489, momo: 1320, other: 0 },
        { pos: 47680, web: 49919, shopee: 25929, momo: 360, other: 0 },
        { pos: 37660, web: 59876, shopee: 29498, momo: 1546, other: 0 },
        { pos: 32103, web: 67196, shopee: 27347, momo: 0, other: 0 },
        { pos: 19575, web: 26493, shopee: 28798, momo: 0, other: 2718 },
        { pos: 102925, web: 67351, shopee: 25588, momo: 0, other: 200 },
      ],
    },
    "12月": {
      adSpend: {
        shopee: 138000,
        google: 149340,
        fb: 87293,
        momo: 2537,
        other: 4671,
      },
      daily: [
        { pos: 118772, web: 27746, shopee: 17710, momo: 5207, other: 660 },
        { pos: 20640, web: 69424, shopee: 25805, momo: 0, other: 0 },
        { pos: 268900, web: 66356, shopee: 13635, momo: 0, other: 0 },
        { pos: 49410, web: 75416, shopee: 13089, momo: 1765, other: 0 },
        { pos: 10950, web: 33552, shopee: 19468, momo: 860, other: 0 },
        { pos: 8560, web: 17821, shopee: 25810, momo: 2100, other: 0 },
        { pos: 0, web: 53315, shopee: 7304, momo: 2162, other: 300 },
        { pos: 60080, web: 64037, shopee: 21994, momo: 0, other: 2900 },
        { pos: 66042, web: 41815, shopee: 16896, momo: 0, other: 0 },
        { pos: 103792, web: 111831, shopee: 18808, momo: 700, other: 909 },
        { pos: 52600, web: 92544, shopee: 26574, momo: 3261, other: 1044 },
        { pos: 35255, web: 118183, shopee: 68991, momo: 0, other: 0 },
        { pos: 13885, web: 17575, shopee: 21425, momo: 0, other: 0 },
        { pos: 0, web: 29771, shopee: 8547, momo: 0, other: 0 },
        { pos: 46070, web: 71366, shopee: 19434, momo: 475, other: 0 },
        { pos: 42425, web: 10009, shopee: 14065, momo: 731, other: 0 },
        { pos: 28865, web: 35823, shopee: 8066, momo: 0, other: 0 },
        { pos: 14950, web: 12427, shopee: 14906, momo: 0, other: 390 },
        { pos: 84150, web: 23689, shopee: 13285, momo: 485, other: 750 },
        { pos: 10220, web: 18367, shopee: 7632, momo: 300, other: 0 },
        { pos: 0, web: 23234, shopee: 17587, momo: 2375, other: 0 },
        { pos: 58900, web: 77626, shopee: 17751, momo: 0, other: 1100 },
        { pos: 22055, web: 35936, shopee: 22468, momo: 1495, other: 0 },
        { pos: 95180, web: 6664, shopee: 23828, momo: 0, other: 0 },
        { pos: 17800, web: 27118, shopee: 24550, momo: 0, other: 0 },
        { pos: 99475, web: 77263, shopee: 15828, momo: 0, other: 0 },
        { pos: 52443, web: 40882, shopee: 9910, momo: 0, other: 0 },
        { pos: 0, web: 23346, shopee: 19205, momo: 0, other: 0 },
        { pos: 147100, web: 28012, shopee: 19676, momo: 0, other: 0 },
        { pos: 45765, web: 138085, shopee: 6497, momo: 575, other: 100 },
        { pos: 72660, web: 41657, shopee: 12201, momo: 0, other: 1150 },
      ],
    },
    "11月": {
      adSpend: {
        shopee: 97300,
        google: 100519,
        fb: 71232,
        momo: 1027,
        other: 2001,
      },
      daily: [
        { pos: 209360, web: 16448, shopee: 23076, momo: 0, other: 0 },
        { pos: 0, web: 10461, shopee: 2614, momo: 0, other: 0 },
        { pos: 175405, web: 53879, shopee: 14327, momo: 0, other: 3165 },
        { pos: 45010, web: 28153, shopee: 12829, momo: 0, other: 1350 },
        { pos: 54225, web: 79342, shopee: 18484, momo: 0, other: 0 },
        { pos: 58460, web: 20571, shopee: 9482, momo: 0, other: 1317 },
        { pos: 271915, web: 21625, shopee: 12399, momo: 0, other: 0 },
        { pos: 86177, web: 79168, shopee: 13288, momo: 4060, other: 0 },
        { pos: 0, web: 87878, shopee: 15057, momo: 0, other: 0 },
        { pos: 88981, web: 73334, shopee: 11848, momo: 1980, other: 0 },
        { pos: 102859, web: 253458, shopee: 74750, momo: 2670, other: 2813 },
        { pos: 98095, web: 43592, shopee: 10788, momo: 2484, other: 0 },
        { pos: 51775, web: 26904, shopee: 12541, momo: 821, other: 0 },
        { pos: 297100, web: 23097, shopee: 9996, momo: 0, other: 0 },
        { pos: 95800, web: 28076, shopee: 12657, momo: 0, other: 0 },
        { pos: 0, web: 27438, shopee: 8185, momo: 0, other: 0 },
        { pos: 254175, web: 4389, shopee: 23686, momo: 0, other: 0 },
        { pos: 94245, web: 26186, shopee: 38317, momo: 1140, other: 0 },
        { pos: 18190, web: 20095, shopee: 14840, momo: 0, other: 360 },
        { pos: 105975, web: 41076, shopee: 13778, momo: 0, other: 950 },
        { pos: 26900, web: 32814, shopee: 19488, momo: 0, other: 0 },
        { pos: 60075, web: 19480, shopee: 14217, momo: 0, other: 300 },
        { pos: 0, web: 18761, shopee: 20018, momo: 2986, other: 0 },
        { pos: 59650, web: 58886, shopee: 7688, momo: 400, other: 0 },
        { pos: 84250, web: 20207, shopee: 32487, momo: 245, other: 494 },
        { pos: 58950, web: 61347, shopee: 18851, momo: 2400, other: 0 },
        { pos: 180275, web: 41950, shopee: 22598, momo: 997, other: 0 },
        { pos: 95719, web: 21447, shopee: 22060, momo: 0, other: 0 },
        { pos: 51750, web: 33982, shopee: 19130, momo: 0, other: 1580 },
        { pos: 0, web: 0, shopee: 0, momo: 0, other: 0 },
      ],
    },
    "10月": {
      adSpend: {
        shopee: 57300,
        google: 56891,
        fb: 98153,
        momo: 1855,
        other: 3190,
      },
      daily: [
        { pos: 54950, web: 13658, shopee: 33952, momo: 360, other: 0 },
        { pos: 16095, web: 120053, shopee: 3535, momo: 1980, other: 1050 },
        { pos: 18925, web: 43671, shopee: 4641, momo: 0, other: 0 },
        { pos: 18600, web: 31904, shopee: 3689, momo: 0, other: 0 },
        { pos: 0, web: 54025, shopee: 8053, momo: 10275, other: 0 },
        { pos: 6370, web: 71391, shopee: 12083, momo: 0, other: 0 },
        { pos: 28100, web: 34450, shopee: 14775, momo: 0, other: 0 },
        { pos: 31325, web: 32377, shopee: 9995, momo: 0, other: 0 },
        { pos: 47650, web: 50618, shopee: 9152, momo: 1151, other: 0 },
        { pos: 6200, web: 52209, shopee: 44671, momo: 300, other: 0 },
        { pos: 14450, web: 19366, shopee: 4114, momo: 2255, other: 2413 },
        { pos: 0, web: 30619, shopee: 13375, momo: 1255, other: 0 },
        { pos: 57300, web: 46283, shopee: 5790, momo: 0, other: 0 },
        { pos: 219845, web: 48695, shopee: 11292, momo: 0, other: 0 },
        { pos: 210320, web: 46431, shopee: 19251, momo: 0, other: 0 },
        { pos: 4235, web: 35500, shopee: 4690, momo: 0, other: 0 },
        { pos: 419555, web: 1628, shopee: 15376, momo: 0, other: 0 },
        { pos: 28335, web: 27459, shopee: 22557, momo: 0, other: 0 },
        { pos: 0, web: 27460, shopee: 11087, momo: 0, other: 2500 },
        { pos: 110912, web: 29578, shopee: 11080, momo: 0, other: 0 },
        { pos: 127895, web: 52812, shopee: 20636, momo: 3030, other: 4750 },
        { pos: 41460, web: 25963, shopee: 9497, momo: 2845, other: 0 },
        { pos: 138585, web: 42748, shopee: 4854, momo: 0, other: 0 },
        { pos: 153275, web: 35395, shopee: 7703, momo: 0, other: 850 },
        { pos: 51200, web: 37127, shopee: 20256, momo: 0, other: 0 },
        { pos: 0, web: 29453, shopee: 6138, momo: 0, other: 0 },
        { pos: 119720, web: 20635, shopee: 11207, momo: 0, other: 0 },
        { pos: 60740, web: 2495, shopee: 5929, momo: 0, other: 0 },
        { pos: 508025, web: 16348, shopee: 13053, momo: 571, other: 0 },
        { pos: 51685, web: 42920, shopee: 13431, momo: 835, other: 0 },
        { pos: 56840, web: 96358, shopee: 30937, momo: 0, other: 0 },
      ],
    },
    "9月": {
      adSpend: {
        shopee: 77300,
        google: 94694,
        fb: 100123,
        momo: 7842,
        other: 5558,
      },
      daily: [
        { pos: 46360, web: 36600, shopee: 9125, momo: 4320, other: 0 },
        { pos: 21740, web: 45546, shopee: 12742, momo: 0, other: 3909 },
        { pos: 41000, web: 17150, shopee: 16086, momo: 400, other: 0 },
        { pos: 11550, web: 37180, shopee: 14750, momo: 0, other: 0 },
        { pos: 26635, web: 33893, shopee: 15023, momo: 0, other: 0 },
        { pos: 23800, web: 33509, shopee: 9089, momo: 0, other: 0 },
        { pos: 0, web: 10749, shopee: 10153, momo: 0, other: 560 },
        { pos: 16565, web: 63920, shopee: 20489, momo: 0, other: 0 },
        { pos: 43000, web: 25924, shopee: 45785, momo: 1258, other: 0 },
        { pos: 28890, web: 28085, shopee: 43733, momo: 0, other: 0 },
        { pos: 1600, web: 17723, shopee: 6036, momo: 5470, other: 0 },
        { pos: 5125, web: 11513, shopee: 18394, momo: 11361, other: 0 },
        { pos: 23405, web: 5973, shopee: 11191, momo: 0, other: 0 },
        { pos: 0, web: 46091, shopee: 11275, momo: 0, other: 0 },
        { pos: 30410, web: 31057, shopee: 14746, momo: 0, other: 1559 },
        { pos: 22440, web: 63522, shopee: 44983, momo: 0, other: 0 },
        { pos: 88000, web: 22740, shopee: 8985, momo: 0, other: 0 },
        { pos: 19292, web: 37216, shopee: 30706, momo: 0, other: 0 },
        { pos: 28650, web: 42245, shopee: 19522, momo: 2235, other: 0 },
        { pos: 13513, web: 29429, shopee: 28514, momo: 0, other: 0 },
        { pos: 0, web: 40899, shopee: 16489, momo: 0, other: 0 },
        { pos: 100890, web: 37289, shopee: 25268, momo: 4871, other: 4800 },
        { pos: 102530, web: 47220, shopee: 30007, momo: 2900, other: 1268 },
        { pos: 112865, web: 41407, shopee: 10296, momo: 1700, other: 1456 },
        { pos: 1314, web: 15934, shopee: 24914, momo: 0, other: 0 },
        { pos: 15315, web: 29334, shopee: 19478, momo: 2805, other: 300 },
        { pos: 23825, web: 25918, shopee: 5250, momo: 3315, other: 0 },
        { pos: 0, web: 22933, shopee: 8038, momo: 0, other: 942 },
        { pos: 60505, web: 24090, shopee: 15477, momo: 0, other: 0 },
        { pos: 110330, web: 65100, shopee: 17360, momo: 970, other: 0 },
      ],
    },
    "8月": {
      adSpend: {
        shopee: 76600,
        google: 130054,
        fb: 72994,
        momo: 5529,
        other: 2798,
      },
      daily: [
        { pos: 37513, web: 128141, shopee: 12758, momo: 300, other: 0 },
        { pos: 74950, web: 46019, shopee: 29918, momo: 0, other: 0 },
        { pos: 0, web: 57606, shopee: 28499, momo: 360, other: 1315 },
        { pos: 89885, web: 91098, shopee: 19476, momo: 4780, other: 0 },
        { pos: 20762, web: 59243, shopee: 17297, momo: 0, other: 0 },
        { pos: 71248, web: 62629, shopee: 20985, momo: 735, other: 0 },
        { pos: 38592, web: 52593, shopee: 12899, momo: 0, other: 0 },
        { pos: 83812, web: 23871, shopee: 28464, momo: 0, other: 0 },
        { pos: 15360, web: 12398, shopee: 33189, momo: 2100, other: 0 },
        { pos: 0, web: 7505, shopee: 11644, momo: 1950, other: 0 },
        { pos: 44900, web: 20834, shopee: 13766, momo: 0, other: 720 },
        { pos: 32993, web: 26670, shopee: 13688, momo: 0, other: 0 },
        { pos: 0, web: 5920, shopee: 11144, momo: 0, other: 0 },
        { pos: 23200, web: 20483, shopee: 11641, momo: 0, other: 0 },
        { pos: 58975, web: 49582, shopee: 21599, momo: 0, other: 0 },
        { pos: 4560, web: 10582, shopee: 6103, momo: 0, other: 0 },
        { pos: 0, web: 9386, shopee: 6352, momo: 12125, other: 0 },
        { pos: 0, web: 15784, shopee: 29550, momo: 0, other: 0 },
        { pos: 0, web: 10948, shopee: 10829, momo: 0, other: 0 },
        { pos: 0, web: 26481, shopee: 7185, momo: 0, other: 0 },
        { pos: 0, web: 0, shopee: 11563, momo: 0, other: 0 },
        { pos: 0, web: 14240, shopee: 1035, momo: 0, other: 0 },
        { pos: 0, web: 4246, shopee: 5940, momo: 0, other: 0 },
        { pos: 4000, web: 41054, shopee: 15389, momo: 0, other: 0 },
        { pos: 85275, web: 33502, shopee: 51040, momo: 3260, other: 0 },
        { pos: 75192, web: 45528, shopee: 24492, momo: 2510, other: 0 },
        { pos: 67845, web: 88222, shopee: 10372, momo: 600, other: 0 },
        { pos: 23450, web: 35430, shopee: 18093, momo: 600, other: 0 },
        { pos: 72275, web: 25701, shopee: 9880, momo: 1555, other: 1338 },
        { pos: 100800, web: 28285, shopee: 3825, momo: 0, other: 0 },
        { pos: 0, web: 47636, shopee: 17681, momo: 8550, other: 0 },
      ],
    },
    "7月": {
      adSpend: {
        shopee: 100300,
        google: 119170,
        fb: 74947,
        momo: 3171,
        other: 2443,
      },
      daily: [
        { pos: 79365, web: 8850, shopee: 9496, momo: 1585, other: 3685 },
        { pos: 36500, web: 16772, shopee: 17468, momo: 650, other: 0 },
        { pos: 47950, web: 15645, shopee: 3004, momo: 0, other: 0 },
        { pos: 10800, web: 60684, shopee: 6898, momo: 0, other: 0 },
        { pos: 34000, web: 11755, shopee: 21575, momo: 0, other: 0 },
        { pos: 3200, web: 26486, shopee: 9870, momo: 0, other: 0 },
        { pos: 19775, web: 38602, shopee: 49181, momo: 0, other: 0 },
        { pos: 63560, web: 5600, shopee: 2030, momo: 0, other: 0 },
        { pos: 52400, web: 14075, shopee: 12902, momo: 1515, other: 0 },
        { pos: 33150, web: 20402, shopee: 13800, momo: 0, other: 0 },
        { pos: 127445, web: 45673, shopee: 14977, momo: 0, other: 0 },
        { pos: 11720, web: 47580, shopee: 5579, momo: 575, other: 0 },
        { pos: 0, web: 23819, shopee: 47622, momo: 1650, other: 0 },
        { pos: 45550, web: 31835, shopee: 11256, momo: 0, other: 0 },
        { pos: 80436, web: 28969, shopee: 18032, momo: 0, other: 0 },
        { pos: 32750, web: 28240, shopee: 10647, momo: 4950, other: 0 },
        { pos: 12710, web: 6030, shopee: 20254, momo: 0, other: 0 },
        { pos: 39840, web: 28924, shopee: 41929, momo: 0, other: 0 },
        { pos: 5600, web: 20081, shopee: 7120, momo: 0, other: 0 },
        { pos: 0, web: 15067, shopee: 26491, momo: 4540, other: 0 },
        { pos: 33050, web: 59103, shopee: 18447, momo: 0, other: 0 },
        { pos: 21290, web: 34424, shopee: 30432, momo: 0, other: 0 },
        { pos: 37525, web: 15291, shopee: 11980, momo: 3782, other: 0 },
        { pos: 33825, web: 29758, shopee: 11264, momo: 480, other: 0 },
        { pos: 61925, web: 22637, shopee: 21301, momo: 9300, other: 0 },
        { pos: 19150, web: 16076, shopee: 9656, momo: 0, other: 0 },
        { pos: 0, web: 24456, shopee: 8907, momo: 0, other: 0 },
        { pos: 19790, web: 46027, shopee: 15737, momo: 0, other: 0 },
        { pos: 15640, web: 49015, shopee: 29289, momo: 0, other: 0 },
        { pos: 29745, web: 15274, shopee: 16457, momo: 6120, other: 0 },
        { pos: 42798, web: 64894, shopee: 17268, momo: 0, other: 0 },
      ],
    },
    "6月": {
      adSpend: { shopee: 101500, google: 119798, fb: 103273, momo: 6515 },
      daily: [
        { pos: 0, web: 12490, shopee: 13684, momo: 0, other: 0 },
        { pos: 150360, web: 72135, shopee: 24671, momo: 0, other: 0 },
        { pos: 539998, web: 108708, shopee: 36664, momo: 0, other: 0 },
        { pos: 129260, web: 66491, shopee: 28057, momo: 4292, other: 0 },
        { pos: 107525, web: 17492, shopee: 16844, momo: 0, other: 0 },
        { pos: 368375, web: 97826, shopee: 27664, momo: 1440, other: 0 },
        { pos: 3515, web: 14334, shopee: 5036, momo: 0, other: 0 },
        { pos: 0, web: 26820, shopee: 10094, momo: 600, other: 0 },
        { pos: 93789, web: 47951, shopee: 4706, momo: 0, other: 0 },
        { pos: 270450, web: 14584, shopee: 13121, momo: 0, other: 0 },
        { pos: 227740, web: 19685, shopee: 16119, momo: 3022, other: 0 },
        { pos: 20855, web: 64837, shopee: 9992, momo: 0, other: 0 },
        { pos: 34834, web: 17434, shopee: 8570, momo: 0, other: 0 },
        { pos: 81455, web: 33395, shopee: 11838, momo: 2145, other: 0 },
        { pos: 0, web: 23725, shopee: 25079, momo: 2149, other: 0 },
        { pos: 260584, web: 56782, shopee: 8586, momo: 4150, other: 0 },
        { pos: 80217, web: 29415, shopee: 5810, momo: 0, other: 0 },
        { pos: 69286, web: 85382, shopee: 67511, momo: 2303, other: 0 },
        { pos: 34225, web: 16010, shopee: 17369, momo: 0, other: 0 },
        { pos: 3460, web: 11628, shopee: 12108, momo: 0, other: 0 },
        { pos: 201875, web: 17080, shopee: 15450, momo: 0, other: 0 },
        { pos: 0, web: 11450, shopee: 15075, momo: 0, other: 2315 },
        { pos: 44400, web: 58788, shopee: 27958, momo: 0, other: 0 },
        { pos: 61845, web: 23790, shopee: 22214, momo: 3700, other: 0 },
        { pos: 33375, web: 7705, shopee: 28302, momo: 5540, other: 0 },
        { pos: 119370, web: 61382, shopee: 11088, momo: 0, other: 0 },
        { pos: 66825, web: 10880, shopee: 15975, momo: 0, other: 0 },
        { pos: 24850, web: 21203, shopee: 18877, momo: 0, other: 0 },
        { pos: 0, web: 60906, shopee: 25198, momo: 2800, other: 0 },
        { pos: 41265, web: 46902, shopee: 26160, momo: 0, other: 0 },
      ],
    },
    "5月": {
      adSpend: { shopee: 188183, google: 140227, fb: 95212, momo: 0 },
      daily: [
        { pos: 42995, web: 39014, shopee: 22110, momo: 0, other: 0 },
        { pos: 69225, web: 42031, shopee: 28145, momo: 0, other: 0 },
        { pos: 4850, web: 25169, shopee: 18245, momo: 0, other: 0 },
        { pos: 0, web: 21308, shopee: 23306, momo: 300, other: 0 },
        { pos: 40550, web: 32725, shopee: 42459, momo: 704, other: 0 },
        { pos: 60845, web: 25795, shopee: 32115, momo: 800, other: 0 },
        { pos: 21960, web: 27095, shopee: 39147, momo: 6400, other: 0 },
        { pos: 133400, web: 26871, shopee: 26055, momo: 1160, other: 0 },
        { pos: 31025, web: 32010, shopee: 26241, momo: 600, other: 0 },
        { pos: 26890, web: 23500, shopee: 16073, momo: 0, other: 0 },
        { pos: 0, web: 41252, shopee: 31686, momo: 880, other: 0 },
        { pos: 24300, web: 44926, shopee: 4303, momo: 0, other: 0 },
        { pos: 89130, web: 32460, shopee: 39889, momo: 600, other: 0 },
        { pos: 52230, web: 10156, shopee: 27927, momo: 0, other: 0 },
        { pos: 86560, web: 12049, shopee: 17946, momo: 0, other: 0 },
        { pos: 47275, web: 30235, shopee: 27185, momo: 0, other: 0 },
        { pos: 19160, web: 15575, shopee: 8491, momo: 0, other: 0 },
        { pos: 0, web: 17373, shopee: 31396, momo: 0, other: 0 },
        { pos: 293940, web: 42472, shopee: 28377, momo: 500, other: 0 },
        { pos: 636645, web: 52528, shopee: 12541, momo: 300, other: 0 },
        { pos: 101050, web: 35504, shopee: 17681, momo: 8150, other: 0 },
        { pos: 92760, web: 20292, shopee: 15536, momo: 0, other: 0 },
        { pos: 55925, web: 64098, shopee: 12467, momo: 0, other: 6460 },
        { pos: 3900, web: 15075, shopee: 5536, momo: 0, other: 0 },
        { pos: 0, web: 16141, shopee: 21464, momo: 0, other: 0 },
        { pos: 171525, web: 29651, shopee: 15310, momo: 2324, other: 0 },
        { pos: 156985, web: 55442, shopee: 13599, momo: 0, other: 0 },
        { pos: 357760, web: 12740, shopee: 11532, momo: 0, other: 0 },
        { pos: 507360, web: 14921, shopee: 7670, momo: 0, other: 0 },
        { pos: 23535, web: 24041, shopee: 16668, momo: 0, other: 0 },
        { pos: 5925, web: 34157, shopee: 21168, momo: 0, other: 0 },
      ],
    },
    "4月": {
      adSpend: { shopee: 229500, google: 163233, fb: 85904, momo: 0 },
      daily: [
        { pos: 44900, web: 52124, shopee: 13319, momo: 1725, other: 0 },
        { pos: 65495, web: 11890, shopee: 17359, momo: 0, other: 0 },
        { pos: 68920, web: 0, shopee: 9763, momo: 0, other: 0 },
        { pos: 14855, web: 16230, shopee: 30140, momo: 0, other: 0 },
        { pos: 30250, web: 22035, shopee: 10370, momo: 2250, other: 0 },
        { pos: 0, web: 26664, shopee: 7040, momo: 0, other: 0 },
        { pos: 31075, web: 20817, shopee: 4184, momo: 0, other: 2550 },
        { pos: 21580, web: 27088, shopee: 13562, momo: 1650, other: 0 },
        { pos: 11850, web: 11793, shopee: 26095, momo: 0, other: 0 },
        { pos: 24320, web: 40310, shopee: 14145, momo: 2010, other: 0 },
        { pos: 20722, web: 30507, shopee: 4385, momo: 0, other: 0 },
        { pos: 980, web: 12746, shopee: 14512, momo: 0, other: 0 },
        { pos: 0, web: 22169, shopee: 29658, momo: 2000, other: 0 },
        { pos: 125600, web: 8165, shopee: 22747, momo: 2675, other: 0 },
        { pos: 65610, web: 45524, shopee: 10367, momo: 2000, other: 0 },
        { pos: 97180, web: 17527, shopee: 24162, momo: 0, other: 0 },
        { pos: 17710, web: 27867, shopee: 16097, momo: 0, other: 0 },
        { pos: 54425, web: 27822, shopee: 35141, momo: 0, other: 0 },
        { pos: 3605, web: 16818, shopee: 10680, momo: 0, other: 0 },
        { pos: 0, web: 19239, shopee: 30797, momo: 2000, other: 0 },
        { pos: 12800, web: 22519, shopee: 18035, momo: 5300, other: 2171 },
        { pos: 52530, web: 28415, shopee: 8438, momo: 1300, other: 0 },
        { pos: 74050, web: 55322, shopee: 15340, momo: 0, other: 0 },
        { pos: 35225, web: 20193, shopee: 22289, momo: 2600, other: 0 },
        { pos: 13654, web: 52450, shopee: 30082, momo: 0, other: 0 },
        { pos: 4340, web: 9390, shopee: 14545, momo: 2000, other: 0 },
        { pos: 0, web: 11698, shopee: 16387, momo: 650, other: 1909 },
        { pos: 35195, web: 23790, shopee: 22073, momo: 0, other: 0 },
        { pos: 15130, web: 29313, shopee: 25395, momo: 0, other: 0 },
        { pos: 193925, web: 35729, shopee: 20142, momo: 2750, other: 2817 },
      ],
    },
  },
};

// lastYear 僅作為「前一年度完全沒有輸入資料」時的後備值（實務上只影響 2024 年度）；
// 目標一律由 chartData 以「去年同期 ×(1+成長率)」即時計算，此處不放目標數字
const BASE_TREND = [
  { month: "4月", lastYear: 1800000 },
  { month: "5月", lastYear: 5710000 },
  { month: "6月", lastYear: 3840000 },
  { month: "7月", lastYear: 2140000 },
  { month: "8月", lastYear: 2570000 },
  { month: "9月", lastYear: 2060000 },
  { month: "10月", lastYear: 3539000 },
  { month: "11月", lastYear: 3956000 },
  { month: "12月", lastYear: 3330000 },
  { month: "1月", lastYear: 5010000 },
  { month: "2月", lastYear: 2140000 },
  { month: "3月", lastYear: 2350000 },
];

const LABELS = {
  pos: "POS",
  web: "網店",
  shopee: "蝦皮",
  momo: "MOMO",
  pchome: "PChome",
  // coupang／pinkoi 是老闆手動新增的通路（key 是小寫），顯示時補上正式大小寫，
  // 才不會跟隔壁的 PChome／MOMO 一高一低（2026-11-13）。只改顯示，key 與資料不動
  coupang: "Coupang",
  pinkoi: "Pinkoi",
  other: "其他",
  fb: "Meta",
  google: "Google",
};

// 通路色票：深淺色各一套，兩套是同一組色相（淺色版＝暖色調低飽和、偏深；深色版＝同色相提亮）。
// 2026-11-14 深色版改版：原本是螢光黃／天藍／正紅／桃紅這類高彩度色，老闆覺得花；
// 改成淺色版每個顏色的「提亮版」，彩度壓在 0.3–0.6，當色塊與當文字都夠清楚（最低 4.9:1）。
// pchome／coupang／pinkoi 給固定色（2026-10-23）：原本這幾個走 CHANNEL_FALLBACK 依「排序位置」
// 配色，插入新通路後整排顏色會位移，而且 coupang 撞 MOMO 紫、pinkoi 撞 POS 黃
const CHANNEL_COLORS = {
  dark: {
    pos: "#CDA85F",
    web: "#7FA9CB",
    shopee: "#B9C3D6",
    momo: "#A898CC",
    pchome: "#DB9160",
    coupang: "#6DB3A8",
    pinkoi: "#D48CAB",
    other: "#A6A49B",
    fb: "#7FA9CB",
    google: "#7DBD96",
  },
  light: {
    pos: "#8A6A2E",
    web: "#4A7FA5",
    shopee: "#3F4A63",
    momo: "#6B5B8A",
    pchome: "#B5652B",
    coupang: "#2F7F77",
    pinkoi: "#A8557A",
    other: "#77777D",
    fb: "#4A7FA5",
    google: "#2D6A4F",
  },
};
// 蝦皮 2026-12-24 換色：原本的紅跟畫面上「比去年變差」的紅是同一個色碼，圓環上一大塊像警告（老闆點頭換）
// 沒有固定色的通路（之後手動新增的）用這組。2026-11-13 換色：原本四色就是網店藍／MOMO 紫／
// POS 黃／Google 綠，新增第 8 個通路會拿到「跟網店一模一樣的藍」，圓餅與排名分不出來。
// 改成上面固定色都沒用過的色相（黃綠、靛、棕、蘭紫），前兩個最不容易混淆
const CHANNEL_FALLBACK = {
  dark: ["#A9C46C", "#8E9AD6", "#C4A084", "#C79AD0"],
  light: ["#556E26", "#3D4F94", "#7A5540", "#8A4B8F"],
};

// 圓環上的「小通路」（2026-12-24 老闆點頭）：不到 2% 的有兩個以上就合成一片灰的，旁邊卡片照舊分開列。
// 2% 的來由：2024～2026 每個月前三大都在 3.6% 以上、其他通路都不到 1.6%。
// 不叫「其他」：2025 年真的有一個通路就叫「其他」
const SMALL_SHARE = 0.02;
const SMALL_COLOR = { dark: "#7F7C74", light: "#8E8C86" };
// 圓環上最細畫到 1.2%，再小會細到看不見；數字照實寫
const MIN_SLICE = 0.012;

/* =========================
   Helpers
========================= */
const n = (v) => {
  const x = Number(
    String(v ?? "")
      .replace(/,/g, "")
      .trim()
  );
  return Number.isFinite(x) ? x : 0;
};

// 目標成長率：保留一個小數點（雲端現值是 "8.4"）。原本用 /[^0-9]/ 淨化，
// 「匯入備份」會把 8.4 變 84、輸入框也打不出小數，錯值還會整份寫回雲端（2026-09-23 稽核 HIGH）
const sanitizeRate = (v) => {
  const s = String(v ?? "").replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  // 只留第一個小數點（逐鍵輸入 "9." 要能保留，才打得出 9.2）
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
};

// 打字用：全形轉半形、只留數字和第一個小數點。清空回 ""；一個數字都沒有
//（輸入法沒切英文打出「ㄅ」、按到字母）回 null＝不動原本的值
const cleanTyped = (v) => {
  const raw = String(v ?? "").normalize("NFKC");
  if (raw.trim() === "") return "";
  const s = sanitizeRate(raw);
  return /[0-9]/.test(s) ? s : null;
};
// 存檔一律整數字串，小數四捨五入（原本直接刪掉小數點，2252.16 會變成 225,216）
const toIntText = (s) => (s === "" ? "" : String(Math.round(Number(s)) || 0));

const money = (v) =>
  new Intl.NumberFormat("zh-TW", {
    style: "currency",
    currency: "TWD",
    maximumFractionDigits: 0,
  }).format(Number(v || 0));

const num = (v) =>
  new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 }).format(
    Number(v || 0)
  );

// 手動新增的通路／渠道，key 一律存小寫（用來擋重複），原本顯示也跟著變小寫：
// 打「Amazon」畫面上是「amazon」、打「LINE廣告」是「line廣告」（2026-11-13 沙盒實測）。
// 顯示時把開頭的英文字補回大寫，幾個全大寫或特殊寫法的品牌照官方寫法。只影響顯示，key 與資料不動
const BRAND_CASE = { line: "LINE", tiktok: "TikTok", youtube: "YouTube", ig: "IG", ubereats: "UberEats" };
const labelOf = (k) =>
  LABELS[k] ||
  String(k).replace(
    /^[a-z]+/,
    (w) => BRAND_CASE[w] || w.charAt(0).toUpperCase() + w.slice(1)
  );

const sanitizeDigits = (v) => String(v ?? "").replace(/[^0-9]/g, "");

// 單列營收加總（全檔統一入口，避免同一段 reduce 散落多處）
const rowTotal = (row, channels) =>
  channels.reduce((s, k) => s + n(row[k]), 0);

// 今天的本地日期字串（避免 toISOString 的 UTC 偏移在台灣時區跨日時差一天）
function localDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}
const colorOf = (k, i = 0, theme = "dark") => {
  const palette = CHANNEL_COLORS[theme] || CHANNEL_COLORS.dark;
  const fallback = CHANNEL_FALLBACK[theme] || CHANNEL_FALLBACK.dark;
  return palette[k] || fallback[i % fallback.length];
};

// 通路色拿來「當文字」時的版本（表頭、頁尾合計）。色票本身是給色塊／長條用的，
// 圖形 3:1 就夠；同一個顏色寫成 10–13px 的字要 4.5:1，量出來有三個不夠：
//   淺色 網店 #4A7FA5 → 3.82、淺色 POS #8A6A2E → 4.45、深色 蝦皮 → 表頭底色上 4.28
// 這裡只加深／提亮這三個，色相不變；色塊與圖表照舊用 colorOf（2026-11-13；深色蝦皮 11-14 隨改版換色）
const CHANNEL_TEXT_COLORS = {
  dark: {},
  light: { web: "#3A6B8F", pos: "#7A5C22" },
};
const textColorOf = (k, i = 0, theme = "dark") =>
  CHANNEL_TEXT_COLORS[theme]?.[k] || colorOf(k, i, theme);

// 回音判斷（updatedBy === 自己）必須以「分頁」為單位：原本整個瀏覽器共用 localStorage
// 裡同一個 id，同一瀏覽器的兩個分頁會把對方的寫入當成自己的回音——成長率不套用、
// 復原堆疊不作廢（2026-09-23 稽核 LOW）。瀏覽器層級的 id 保留當前綴方便追查，後面加分頁亂數
const TAB_SUFFIX = Math.random().toString(36).slice(2, 8);
function getClientId() {
  try {
    let base = localStorage.getItem(CLIENT_ID_KEY);
    if (!base) {
      base =
        "client_" +
        Math.random().toString(36).slice(2) +
        Date.now().toString(36);
      localStorage.setItem(CLIENT_ID_KEY, base);
    }
    return `${base}_${TAB_SUFFIX}`;
  } catch {
    // 儲存被封鎖（無痕/嚴格隱私模式）時退回工作階段限定 id，不讓整頁掛掉
    return "client_session_" + Math.random().toString(36).slice(2);
  }
}

// 會計月份 → 實際日曆年月（4月起算，1~3月落在次一日曆年）
// 會計年度＋月份分頁若是「現在這個月」，回傳今天幾號，否則 null
// 更新程式回報「數字到哪一天」（兩支取較早的）落在某個月的第幾天：
// 比那個月早＝0、比那個月晚＝31（整月都有了）、沒有回報＝null（不判斷）
function feedCoverDay(feedDataTo, feedDataToShopee, year, monthTab) {
  if (!feedDataTo || !feedDataToShopee) return null;
  const end = String(feedDataTo < feedDataToShopee ? feedDataTo : feedDataToShopee);
  const { calendarYear, calendarMonth } = getCalendarYearMonth(year, monthTab);
  const monthKey = `${calendarYear}-${String(calendarMonth).padStart(2, "0")}`;
  const endKey = end.slice(0, 7);
  return endKey < monthKey ? 0 : endKey > monthKey ? 31 : Number(end.slice(8, 10)) || 0;
}

// 還沒進來的日子：更新程式回報的資料迄日之後、而且那支程式管的通路一毛都沒有。
// 兩支分開記（web＝網店／POS 那支、shopee＝蝦皮那支），只有一支沒跑成也認得出來；
// 迄日以內真的做 0 元、或老闆自己先打了數字的日子都不算（2026-12-22）
function missingFeedDays(monthState, feedDataTo, feedDataToShopee, year, monthTab, lastDay) {
  const list = (end, keys) => {
    const cover = feedCoverDay(end, end, year, monthTab);
    const out = [];
    if (monthState && cover != null)
      for (let d = cover + 1; d <= lastDay; d++)
        if (keys.every((k) => sumMonthRange(monthState, d, d, k) === 0)) out.push(d);
    return out;
  };
  return {
    web: list(feedDataTo, ["web", "pos"]),
    shopee: list(feedDataToShopee, ["shopee"]),
  };
}

// 百分比先四捨五入到畫面上的位數：避免印出「-0.0%」，正負號跟顏色也才會跟看到的數字一致
const round1 = (v) => Number(v.toFixed(1)) || 0;

// [19,20,21,25] → 「19–21、25 日」
function dayListText(days) {
  const runs = [];
  days.forEach((d) => {
    const r = runs[runs.length - 1];
    if (r && r[1] === d - 1) r[1] = d;
    else runs.push([d, d]);
  });
  return `${runs.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join("、")} 日`;
}

function runningDayOf(year, monthTab) {
  const { calendarYear, calendarMonth } = getCalendarYearMonth(year, monthTab);
  const t = new Date();
  return t.getFullYear() === calendarYear && t.getMonth() + 1 === calendarMonth
    ? t.getDate()
    : null;
}

function getCalendarYearMonth(year, monthTab) {
  const monthIndex = MONTH_TABS.indexOf(monthTab);
  const calendarMonth = monthIndex < 9 ? monthIndex + 4 : monthIndex - 8;
  const calendarYear =
    monthIndex < 9 ? Number(year) : Number(year) + 1;
  return { calendarYear, calendarMonth };
}

function getDaysInMonth(year, monthTab) {
  const { calendarYear, calendarMonth } = getCalendarYearMonth(year, monthTab);
  return new Date(calendarYear, calendarMonth, 0).getDate();
}

// 查國定假日名稱（依實際日曆年月）
function getHolidayName(calendarYear, calendarMonth, day) {
  return TW_HOLIDAYS[calendarYear]?.[`${calendarMonth}-${day}`] || null;
}

// 假日表是否未補齊（農曆假日需等官方行事曆逐年增補；
// 完整年度至少 12+ 個放假日，低於 10 視為未補齊，UI 會提示分析僅供參考）
function holidayTableIncomplete(calendarYear) {
  return Object.keys(TW_HOLIDAYS[calendarYear] || {}).length < 10;
}

// 觸發瀏覽器下載（CSV / JSON 匯出用）
function downloadFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Excel 貼上的儲存格 → 整數字串；支援千分位、$、%、科學記號（1.2E+06）。
// 解析失敗、非數字或負數回傳 null（代表略過不覆寫），絕不靜默塞錯值
function parsePastedNumber(cell) {
  const s = String(cell ?? "")
    .normalize("NFKC")
    .replace(/NT\$|[,$%\s]/g, "")
    .trim();
  if (!s) return null;
  const v = Math.round(Number(s));
  if (!Number.isFinite(v) || v < 0) return null;
  return String(v);
}

// 加總某月份在指定日期區間內的全通路營收
// channelKey 省略＝全通路；指定單一通路時只加該欄（趨勢圖篩單通路的同期口徑用）
function sumMonthRange(monthState, startDay, endDay, channelKey) {
  if (!monthState) return 0;
  const chs = channelKey
    ? [channelKey]
    : [
        ...FIXED_CHANNELS.map((c) => c.key),
        ...(monthState.dynamicChannels || []),
      ];
  return (monthState.rows || [])
    .filter((r) => r.day >= startDay && r.day <= endDay)
    .reduce((s, row) => s + chs.reduce((rs, k) => rs + n(row[k]), 0), 0);
}

function buildMonthState(year, month) {
  const monthly = PRELOADED_DATA?.[year]?.[month] || { daily: [], adSpend: {} };
  const rows = Array.from({ length: 31 }, (_, i) => ({
    day: i + 1,
    ...(monthly.daily?.[i] || {}),
  }));
  const dynamicChannels = Array.from(
    new Set(
      rows
        .flatMap((r) => Object.keys(r))
        .filter(
          (k) => !["day", ...FIXED_CHANNELS.map((c) => c.key)].includes(k)
        )
    )
  );
  if (!dynamicChannels.length) {
    DEFAULT_DYNAMIC_CHANNELS.forEach((k) => dynamicChannels.push(k));
  }
  const adChannels = Array.from(
    new Set([...DEFAULT_AD_CHANNELS, ...Object.keys(monthly.adSpend || {})])
  );
  return {
    rows: rows.map((row) => {
      const next = { day: row.day };
      [...FIXED_CHANNELS.map((c) => c.key), ...dynamicChannels].forEach((k) => {
        next[k] = row[k] ? String(row[k]) : "";
      });
      return next;
    }),
    dynamicChannels,
    adChannels,
    adSpend: Object.fromEntries(
      adChannels.map((k) => [
        k,
        monthly.adSpend?.[k] ? String(monthly.adSpend[k]) : "",
      ])
    ),
    orderOverrides: {},
  };
}

function buildYearState(year) {
  return Object.fromEntries(
    MONTH_TABS.map((m) => [m, buildMonthState(year, m)])
  );
}

function buildAllYears() {
  return Object.fromEntries(
    YEAR_OPTIONS.map((year) => [year, buildYearState(year)])
  );
}

function sanitizeMonthState(monthState) {
  const safe = monthState || {};
  // day 一律正規化成數字：bot 自建骨架曾把 day 寫成字串，「今天」列用 === 比對
  // 會整月失效（標記、高亮、自動捲動）；壞掉的 null 列也補回，避免 render 崩潰
  const rows = Array.isArray(safe.rows)
    ? safe.rows.map((r, i) =>
        r && typeof r === "object"
          ? { ...r, day: Number(r.day) || i + 1 }
          : { day: i + 1 }
      )
    : Array.from({ length: 31 }, (_, i) => ({ day: i + 1 }));
  const dynamicChannels = Array.isArray(safe.dynamicChannels)
    ? [...safe.dynamicChannels]
    : [...DEFAULT_DYNAMIC_CHANNELS];
  // 把列資料裡「不在通路清單上的鍵」補回清單：匯入異形備份或損毀資料時，
  // 不會出現看不到、算不到、卻永遠存在儲存層的幽靈欄位
  const known = new Set([
    "day",
    ...FIXED_CHANNELS.map((c) => c.key),
    ...dynamicChannels,
  ]);
  rows.forEach((r) => {
    Object.keys(r || {}).forEach((k) => {
      if (!known.has(k)) {
        known.add(k);
        dynamicChannels.push(k);
      }
    });
  });
  const rawOverrides =
    safe.orderOverrides && typeof safe.orderOverrides === "object"
      ? safe.orderOverrides
      : {};
  const adSpend =
    safe.adSpend && typeof safe.adSpend === "object" ? safe.adSpend : {};
  const adChannels = Array.isArray(safe.adChannels)
    ? [...safe.adChannels]
    : [...DEFAULT_AD_CHANNELS];
  // 自動餵數會寫 adSpend.google/fb：渠道被刪但金額鍵仍在時併回清單，
  // 避免「看不見卻天天回寫」的隱形花費漏出 MER/ROAS 計算
  Object.keys(adSpend).forEach((k) => {
    if (String(adSpend[k] ?? "").trim() !== "" && !adChannels.includes(k)) {
      adChannels.push(k);
    }
  });
  return {
    rows,
    dynamicChannels,
    adChannels,
    adSpend,
    // 訂單覆寫值一律正規化成數字字串，畸形值（物件/陣列）不會滲進輸入框變 [object Object]
    orderOverrides: Object.fromEntries(
      Object.entries(rawOverrides).map(([k, v]) => [
        k,
        typeof v === "object" && v !== null ? "" : sanitizeDigits(v),
      ])
    ),
  };
}

// 空白骨架很大（31 年 × 12 月 × 31 列 ≈ 1.1 萬個物件），快取起來避免
// 每次遠端快照都全量重建。骨架只作為預設值置入 state；全檔皆以不可變方式
// 更新 state（spread/map 產生新物件），共用參考安全
let _skeletonCache = null;
function getSkeleton() {
  if (!_skeletonCache) _skeletonCache = buildAllYears();
  return _skeletonCache;
}

function sanitizeAllYears(data) {
  const fallback = getSkeleton();
  if (!data || typeof data !== "object") return fallback;
  const result = { ...fallback };
  YEAR_OPTIONS.forEach((year) => {
    const yearData = data[year];
    if (!yearData || typeof yearData !== "object") return;
    result[year] = { ...fallback[year] };
    MONTH_TABS.forEach((month) => {
      result[year][month] = sanitizeMonthState(
        yearData[month] || fallback[year][month]
      );
    });
  });
  // 雲端還沒有的月份（例如 4/1 新年度第一天）：通路與廣告渠道照最近一個有的月份。
  // 原本用寫死的 MOMO／其他，PChome、Coupang、Pinkoi、Amazon 沒有地方打，
  // 而且一打字就把少欄的清單存上雲端，之後每個月都照抄（2026-12-22）
  // 只補到下一個年度：通路清單跟預設不同的月份會被當成「有資料」存下來，
  // 一路補到 2054 年的話，匯入備份那種整份寫入會超過雲端一份文件 1MB 的上限
  const nextFy = currentFiscalYear() + 1;
  let last = null;
  YEAR_OPTIONS.filter((year) => Number(year) <= nextFy).forEach((year) =>
    MONTH_TABS.forEach((month) => {
      if (data[year]?.[month]) {
        last = result[year][month];
        return;
      }
      if (!last || monthHasData(result[year][month])) return;
      if (result[year] === fallback[year]) result[year] = { ...fallback[year] };
      // 每一列的欄位也照新的通路重建：留著預設的「其他」，存檔再讀回來會多一欄
      const blank = (keys) => Object.fromEntries(keys.map((k) => [k, ""]));
      const keys = [...FIXED_CHANNELS.map((c) => c.key), ...last.dynamicChannels];
      result[year][month] = {
        ...result[year][month],
        rows: result[year][month].rows.map((r) => ({ day: r.day, ...blank(keys) })),
        dynamicChannels: [...last.dynamicChannels],
        adChannels: [...last.adChannels],
        adSpend: blank(last.adChannels),
      };
    })
  );
  return result;
}

// 一個月實際填了哪些數字（不管欄位順序與空格），用來判斷兩份資料是不是同一份
function monthSignature(ms) {
  if (!ms) return "";
  const pack = (o) =>
    Object.keys(o || {})
      .filter((k) => k !== "day" && String(o[k] ?? "").trim() !== "")
      .sort()
      .map((k) => `${k}=${o[k]}`)
      .join(",");
  return JSON.stringify([
    (ms.rows || []).map((r) => `${r.day}:${pack(r)}`),
    pack(ms.adSpend),
    pack(ms.orderOverrides),
  ]);
}

// 合併月份資料時保留「bot 代管欄位」的最新值（base 為底，auto 欄位取 authoritative）。
// 開機合併「上次沒存上雲的月份」時用——避免把 bot 已校正的自動欄位回滾成舊值
// handDay：進行中月份的「今天」——那一列的網店／POS／蝦皮是老闆白天手 key 的進度
// （拍板 #3），bot 次日才會寫，今天還不是 bot 代管；照 base 保留，否則復原鍵對它無效、
// 開機合併未上雲月份時會被雲端的空字串清掉（2026-09-23 稽核 LOW）
// perCellOnHandDay（開機合併用）：自動欄位逐格判斷——
//   · 今天那列：本機有值留本機，空的吃雲端（未上雲的編輯不一定在今天，整列留本機
//     會用空字串抹掉他機已上雲的今日進度）
//   · 其他天：雲端有值吃雲端（bot 真值），雲端還是空的（bot 尚未寫到，例如昨晚手 key、
//     07:31 前重開）就留本機，不讓手 key 被空值蓋掉幾個小時
// 復原／重做不傳，今天那列整列採用快照（讓復原鍵對今天的手 key 有效）
// laterTo：後來接上的平台各抓到這個月的幾號（沒有＝沒抓過）。到那天為止一律吃雲端，空白也是（空白＝那天沒賣，
// 整單取消時程式會把數字清掉）；後面的日子還是老闆自己打的，留本機
function mergeKeepAuto(base, authoritative, handDay = null, perCellOnHandDay = false, laterTo = {}) {
  if (!authoritative) return base;
  const revKeys = AUTO_REV_KEYS.filter((k) => !LATER_KEYS.includes(k));
  const pick = (src, keys) =>
    Object.fromEntries(
      keys
        .filter((k) => src?.[k] !== undefined)
        .map((k) => [k, src[k]])
    );
  const isBlank = (v) => v == null || String(v).trim() === "";
  return {
    ...base,
    rows: (base.rows || []).map((r, i) => {
      const onHandDay = !!handDay && Number(r?.day) >= handDay;
      if (!perCellOnHandDay) {
        return onHandDay
          ? r
          : { ...r, ...pick(authoritative.rows?.[i], revKeys) };
      }
      const remoteRow = authoritative.rows?.[i] || {};
      const next = { ...r };
      LATER_KEYS.forEach((k) => {
        if (Number(r?.day) <= (laterTo[k] || 0) && remoteRow[k] !== undefined) next[k] = remoteRow[k];
      });
      revKeys.forEach((k) => {
        if (remoteRow[k] === undefined) return;
        const takeRemote = onHandDay
          ? isBlank(r?.[k])
          : !isBlank(remoteRow[k]) || isBlank(r?.[k]);
        if (takeRemote) next[k] = remoteRow[k];
      });
      return next;
    }),
    adSpend: { ...(base.adSpend || {}), ...pick(authoritative.adSpend, AUTO_AD_KEYS) },
    orderOverrides: {
      ...(base.orderOverrides || {}),
      ...pick(authoritative.orderOverrides, [...revKeys, ...LATER_KEYS.filter((k) => laterTo[k])]),
    },
  };
}

// 判斷單一月份是否含有任何使用者資料（非空白骨架）。
// 以 WeakMap 依月份物件參考快取：state 不可變更新下，沒動過的月份直接命中，
// 讓「每次輸入都要掃 12 個月」的呼叫端（頁籤圓點、裁剪）成本趨近於零
const _monthHasDataCache = new WeakMap();
function monthHasData(monthState) {
  if (!monthState) return false;
  if (_monthHasDataCache.has(monthState))
    return _monthHasDataCache.get(monthState);
  const result = computeMonthHasData(monthState);
  _monthHasDataCache.set(monthState, result);
  return result;
}

function currentFiscalYear() {
  const t = new Date();
  return t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1;
}

// 這個月要不要存上雲端。下一個年度：一個數字都沒打、通路又跟今年 3 月一樣，
// 就是系統先補出來的空白月份，不存——存了以後，今年再加／刪通路就帶不過去（2026-12-22）
function shouldStoreMonth(all, year, monthTab) {
  const ms = all?.[year]?.[monthTab];
  if (!monthHasData(ms)) return false;
  const fy = currentFiscalYear();
  // 只有下一個年度會自動補通路；更後面的年度沒人補，有調過就要存
  if (Number(year) !== fy + 1 || monthHasNumbers(ms)) return true;
  const ref = all?.[String(fy)]?.["3月"];
  const same = (k) => (ms[k] || []).join(",") === (ref?.[k] || []).join(",");
  return !(ref && same("dynamicChannels") && same("adChannels"));
}

function monthHasNumbers(monthState) {
  if (
    (monthState.rows || []).some((r) =>
      Object.keys(r).some(
        (k) => k !== "day" && String(r[k] ?? "").trim() !== ""
      )
    )
  )
    return true;
  if (
    Object.values(monthState.adSpend || {}).some(
      (v) => String(v ?? "").trim() !== ""
    )
  )
    return true;
  if (
    Object.values(monthState.orderOverrides || {}).some(
      (v) => String(v ?? "").trim() !== ""
    )
  )
    return true;
  return false;
}

function computeMonthHasData(monthState) {
  if (monthHasNumbers(monthState)) return true;
  if (
    (monthState.dynamicChannels || []).join(",") !==
    DEFAULT_DYNAMIC_CHANNELS.join(",")
  )
    return true;
  if (
    (monthState.adChannels || []).join(",") !== DEFAULT_AD_CHANNELS.join(",")
  )
    return true;
  return false;
}

// 儲存前裁掉「完全空白的年度／月份」，大幅縮小 Firestore 文件與 localStorage 體積。
// 讀回時 sanitizeAllYears 會用預設骨架補齊，資料不會遺失。
// 有預載資料的年度一律完整保留（避免使用者清除預載值後被還原）。
function pruneAllYears(all) {
  const out = {};
  Object.keys(all || {}).forEach((year) => {
    const months = all[year] || {};
    if (PRELOADED_DATA[year]) {
      out[year] = months;
      return;
    }
    const kept = {};
    MONTH_TABS.forEach((m) => {
      if (shouldStoreMonth(all, year, m)) kept[m] = months[m];
    });
    if (Object.keys(kept).length) out[year] = kept;
  });
  return out;
}

/* =========================
   手機版（≤600px）的畫面與樣式
   2026-12-22：字級、間距、一個重點一張卡學出貨KPI v6；顏色全部用上面的主題變數，淺色／深色都跟電腦版一樣。
   規則：主要文字 16px 起、次要說明最小 14px、能按的 48px（最低 44px）、輸入格字 ≥16px
   （iPhone 點到 16px 以下的輸入格會自己把畫面放大）。
========================= */
const PHONE_QUERY = "(max-width: 600px)";
function useIsPhone() {
  const [is, setIs] = useState(() => {
    try {
      return window.matchMedia(PHONE_QUERY).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const m = window.matchMedia(PHONE_QUERY);
    const on = () => setIs(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return is;
}

// 較窄的電腦視窗（1100–1719px）：跟樣式表裡縮 --u／--t 的那一段同一個範圍，改一邊要改兩邊
const DENSE_QUERY = "(min-width: 1100px) and (max-width: 1719px)";
const DESK_QUERY = "(min-width: 1100px)"; // 主螢幕＋直立螢幕：圓環圖跟著格子放大，平板照舊固定大小
function useIsDense(query = DENSE_QUERY) {
  const [is, setIs] = useState(() => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setIs(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return is;
}

const PHONE_CSS = `
  .ph { padding: 12px 12px calc(28px + env(safe-area-inset-bottom)); max-width: 600px; margin: 0 auto; font-size: 16px; line-height: 1.5; color: var(--text-primary); display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
  .ph h1 { font-size: 22px; font-weight: 900; letter-spacing: -.02em; line-height: 1.3; }
  .ph h2 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; font-size: 18px; font-weight: 800; line-height: 1.4; }
  .ph h2 small { font-size: 15px; font-weight: 500; color: var(--text-dim); }
  .ph h3 { margin: 18px 0 8px; font-size: 16px; font-weight: 800; }
  .ph h3 small { margin-left: 8px; font-size: 15px; font-weight: 500; line-height: 1; color: var(--text-secondary); }
  /* 月份和金額不拆成兩行 */
  .ph-need { display: inline-block; vertical-align: top; margin-right: 10px; font-style: normal; white-space: nowrap; }
  .ph-line .ph-need b { font-size: inherit; color: var(--text-primary); }
  @media (max-width: 350px) { .ph-need { margin-right: 4px; font-size: 14px; } }
  .ph button, .ph select { -webkit-tap-highlight-color: transparent; }
  .ph svg { flex: 0 0 auto; }
  .ph .up { color: var(--green); }
  .ph .down { color: var(--red); }

  .ph-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .ph-icon { display: grid; place-items: center; width: 48px; height: 48px; border: 1px solid var(--border-bright); border-radius: 14px; background: var(--bg-surface); color: var(--text-primary); cursor: pointer; }
  .ph-month { display: grid; grid-template-columns: 48px minmax(0,1.3fr) minmax(0,1fr) 48px; gap: 8px; }
  .ph-month select, .ph-select {
    width: 100%; height: 48px; padding: 0 30px 0 14px; border: 1px solid var(--border-bright); border-radius: 14px;
    background: var(--bg-surface) no-repeat right 12px center / 12px 8px;
    background-image: linear-gradient(45deg, transparent 50%, var(--text-dim) 50%), linear-gradient(-45deg, transparent 50%, var(--text-dim) 50%);
    background-size: 6px 6px, 6px 6px; background-position: right 18px center, right 12px center;
    color: var(--text-primary); font-size: 18px; font-weight: 800; -webkit-appearance: none; appearance: none; outline-offset: 2px;
  }
  .ph-select { font-size: 16px; font-weight: 700; }
  .ph select option { background: var(--bg-surface); color: var(--text-primary); }
  /* 資料新鮮度：綠燈不顯示，有狀況才出現 */
  .ph-alerts:not(:has(.sync-error, .sync-syncing, .sync-idle)) { display: none; }
  .ph-alerts { display: grid; gap: 8px; }
  .ph-alerts .sync-badge { min-height: 48px; padding: 8px 14px; font-size: 16px; border-radius: 14px; }
  .ph-alerts .feed-badge.sync-synced { display: none; }

  .ph-card { padding: 16px; border: 1px solid var(--border); border-radius: 18px; background: var(--bg-surface); box-shadow: var(--shadow-card); }
  .ph-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .ph-pill { flex: 0 0 auto; padding: 3px 11px; border-radius: 99px; background: var(--bg-elevated); color: var(--text-secondary); font-size: 15px; font-weight: 700; white-space: nowrap; }
  .ph-pill.good { background: var(--green-dim); color: var(--green); }
  .ph-pill.warn { background: var(--warn-dim); color: var(--warn); }
  .ph-pill.bad { background: var(--red-dim); color: var(--red); }
  .ph-big, .ph-mid, .ph-two b, .ph-line b, .ph-ch b, .ph-day strong, .ph-cols, .ph-form input, .ph-order b { font-family: 'Noto Sans TC', sans-serif; letter-spacing: -.01em; }
  .ph-big { margin-top: 6px; font-size: clamp(38px, 12vw, 48px); font-weight: 700; line-height: 1.15; }
  .ph-mid { margin-top: 4px; font-size: clamp(28px, 8.6vw, 34px); font-weight: 700; line-height: 1.2; }
  .ph-yoy { margin-top: 4px; font-size: 17px; }
  .ph-yoy b { font-family: 'Noto Sans TC', sans-serif; font-size: 21px; }
  .ph-yet { margin-left: 10px; font-size: clamp(14px, 3.85vw, 15px); color: var(--text-secondary); white-space: nowrap; }
  .ph-goal { display: flex; align-items: baseline; justify-content: space-between; margin-top: 14px; }
  .ph-goal b { font-size: 18px; }
  .ph-goal span { font-size: 16px; color: var(--text-secondary); }
  /* 文字前面的小紅線＝下面橫條上那條紅線的說明 */
  .ph-goal span::before { content: ""; display: inline-block; width: 3px; height: 14px; margin-right: 6px; border-radius: 2px; background: var(--red); vertical-align: -2px; }
  .ph-bar { position: relative; height: 12px; margin-top: 6px; border-radius: 99px; background: var(--bg-elevated); }
  .ph-bar i { display: block; height: 100%; border-radius: 99px; background: var(--gold); }
  .ph-bar u { position: absolute; top: -4px; bottom: -4px; width: 3px; margin-left: -1px; border-radius: 2px; background: var(--red); }
  .ph-bar.thin { height: 8px; margin-top: 2px; }
  .ph-note { margin-top: 8px; font-size: 16px; color: var(--text-secondary); }
  .ph-two { display: grid; grid-template-columns: minmax(0,1.1fr) minmax(0,.9fr); gap: 10px; margin-top: 14px; }
  .ph-two > div { padding: 12px; border-radius: 14px; background: var(--bg-elevated); }
  .ph-two > div:only-child { grid-column: 1 / -1; }
  .ph-two span, .ph-two small { display: block; font-size: clamp(14px, 3.85vw, 15px); color: var(--text-secondary); line-height: 1.4; }
  .ph-two b { display: block; margin: 2px 0; font-size: clamp(17px, 5.4vw, 22px); font-weight: 700; line-height: 1.3; }

  .ph-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; padding: 8px 18px; border: 1px solid var(--border-bright); border-radius: 14px; background: var(--bg-surface); color: var(--text-primary); font-size: 16px; font-weight: 700; cursor: pointer; }
  .ph-btn.on { background: var(--gold); border-color: var(--gold); color: var(--on-gold); }
  .ph-btn.wide { width: 100%; margin-top: 12px; }
  .ph-hint { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .ph-hint .ph-btn { flex: 0 0 auto; }
  .ph-sync { font-size: 15px; color: var(--text-secondary); white-space: nowrap; }
  .ph-warn { margin-top: 10px; padding: 12px; border-radius: 14px; background: var(--bg-elevated); font-size: 16px; }
  .ph-warn .ph-btn { margin-top: 8px; }

  .ph-cols { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 4px; font-size: clamp(15px, 4.1vw, 16px); color: var(--text-secondary); text-align: right; }
  .ph-cols-head { margin-top: 12px; padding-bottom: 6px; font-family: inherit; letter-spacing: 0; font-weight: 700; border-bottom: 1px solid var(--border-bright); }
  .ph-day { border-bottom: 1px solid var(--border); }
  .ph-day.today { margin: 0 -16px; padding: 0 16px; background: var(--row-today-bg); }
  .ph-day-btn { display: block; width: 100%; min-height: 64px; padding: 8px 0; border: 0; background: none; color: inherit; text-align: left; cursor: pointer; }
  .ph-day-top { display: flex; align-items: center; gap: 6px; }
  .ph-day-top b { min-width: 1.35em; font-size: 19px; font-weight: 800; }
  .ph-day-top em { font-style: normal; font-size: 16px; color: var(--text-secondary); }
  .ph-day-top em.off { color: var(--warn); }
  .ph-day-top strong { margin-left: auto; font-size: 19px; font-weight: 700; white-space: nowrap; }
  .ph-day-top strong small { margin-right: 6px; font-size: 14px; font-weight: 500; color: var(--text-secondary); }
  .ph-tag { padding: 1px 8px; border-radius: 8px; background: var(--bg-elevated); color: var(--text-primary); font-style: normal; font-size: 14px; font-weight: 700; white-space: nowrap; }
  .ph-day.today .ph-tag:not(.low, .spike, .zero) { background: var(--gold); color: var(--on-gold); }
  .ph-tag.low { background: var(--red-dim); color: var(--red); }
  .ph-tag.late { background: var(--warn-dim); color: var(--warn); }
  .ph-cols em.late { color: var(--warn); font-style: normal; font-size: 15px; font-weight: 700; white-space: nowrap; }
  .ph-head h2 small.late { color: var(--warn); font-weight: 700; }
  .ph-form input.auto::placeholder { font-size: 15px; font-weight: 600; }
  .ph-tag.spike { background: var(--green-dim); color: var(--green); }
  .ph-chev { color: var(--text-dim); transition: transform .15s ease; }
  [aria-expanded="true"] .ph-chev { transform: rotate(180deg); }

  .ph-form { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; padding-bottom: 14px; }
  .ph-day .ph-form { grid-template-columns: repeat(6, minmax(0,1fr)); }
  .ph-day .ph-form label { grid-column: span 3; }
  .ph-blank { grid-column: 1 / -1; font-size: 16px; line-height: 1.4; color: var(--text-secondary); }
  .ph-day .ph-form label.auto { grid-column: span 2; }
  .ph-day .ph-form label.auto.first { grid-column: 1 / span 2; }
  .ph-form label span { display: block; margin-bottom: 4px; font-size: 16px; font-weight: 700; }
  .ph-form small { margin-left: 6px; font-size: 14px; font-weight: 500; color: var(--text-dim); }
  .ph-form input, .ph-rate input { width: 100%; height: 48px; padding: 0 12px; border: 1px solid var(--border-bright); border-radius: 12px; background: var(--bg-surface); color: var(--text-primary); font-size: 18px; font-weight: 700; text-align: right; outline: none; }
  .ph-form input:focus, .ph-rate input:focus { border-color: var(--gold); box-shadow: 0 0 0 3px var(--focus-ring); }
  .ph-form input::placeholder { color: var(--text-dim); }
  /* 系統每天會填的格子淡底，要自己打的（和今天）白底 */
  .ph-day .ph-form input.auto { padding: 0 10px; }
  @media (max-width: 350px) { .ph-day .ph-form input.auto { padding: 0 6px; font-size: 16px; } }
  .ph-form input.auto:not(:focus) { background: var(--bg-elevated); border-color: transparent; }

  .ph-ch { display: grid; grid-template-columns: minmax(0,1fr) auto 62px; align-items: baseline; gap: 2px 8px; padding: 9px 0 7px; }
  .ph-ch span { font-size: 17px; font-weight: 700; overflow-wrap: anywhere; }
  .ph-ch em { margin-left: 8px; font-style: normal; font-size: 15px; font-weight: 500; color: var(--text-secondary); white-space: nowrap; }
  .ph-ch em i { font-style: normal; } .ph-ch em i:last-child { font-weight: 700; }
  .ph-ch b { font-size: 19px; font-weight: 700; }
  .ph-ch small { font-size: 16px; color: var(--text-secondary); text-align: right; }
  .ph-ch .ph-bar { grid-column: 1 / -1; }

  .ph-fold { padding: 0; }
  .ph-fold-btn { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; min-height: 64px; padding: 12px 16px; border: 0; border-radius: 18px; background: none; color: inherit; text-align: left; cursor: pointer; }
  .ph-fold-btn b { display: block; font-size: 18px; font-weight: 800; }
  .ph-fold-btn small { display: block; font-size: 16px; color: var(--text-secondary); line-height: 1.45; }
  .ph-fold-body { padding: 0 16px 16px; }
  .ph-story { font-size: 16px; line-height: 1.45; font-weight: 600; color: var(--text-primary); }
  .ph-story span { display: inline-block; }
  .ph-line { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .ph-line small { display: block; font-size: 15px; color: var(--text-secondary); line-height: 1.4; }
  .ph-line b { flex: 0 0 auto; font-size: 18px; font-weight: 700; }
  .ph-rate span { flex: 1; }
  .ph-rate input { width: 96px; }
  .ph-rate small { text-wrap: balance; }
  .ph-chart { height: 270px; margin: 14px -12px 0 -8px; }
  .ph-chart .recharts-surface { overflow: visible; }
  .ph-range { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
  .ph-range > * { flex: 1; }
  .ph-range > span { flex: 0 0 auto; }
  .ph-orders { display: block; padding: 0; }
  .ph-order { display: grid; grid-template-columns: minmax(0,1fr) 92px 84px; align-items: center; gap: 8px; padding: 5px 0; }
  .ph-order > span { font-size: 16px; font-weight: 700; }
  .ph-order > span small { display: block; margin: -4px 0 0; }
  .ph-order b { font-size: 16px; font-weight: 700; text-align: right; }
  .ph-order.head { font-size: 15px; color: var(--text-secondary); }
  .ph-order.head span { font-size: 15px; font-weight: 500; }
  .ph-order.head span:not(:first-child) { text-align: right; }
  .ph-brief { padding: 10px 14px; border-radius: 14px; background: var(--bg-elevated); font-size: 16px; line-height: 1.5; white-space: pre-line; overflow-wrap: anywhere; }
  .ph-brief span { display: block; }
  .ph-brief span + span { margin-top: 8px; }
  .ph-form .ph-warn { grid-column: 1 / -1; margin-top: 0; }
  .ph-err { position: fixed; z-index: 50; left: 12px; right: 12px; bottom: calc(12px + env(safe-area-inset-bottom)); display: flex; align-items: center; justify-content: space-between; gap: 10px; max-width: 576px; margin: 0 auto; padding: 10px 10px 10px 16px; border-radius: 16px; background: var(--red); color: var(--bg-surface); font-size: 16px; font-weight: 700; box-shadow: 0 6px 24px rgba(0,0,0,.25); }
  .ph-err .ph-btn { flex: 0 0 auto; border-color: transparent; }
  .ph:has(.ph-err) { padding-bottom: 100px; }
  .ph-foot { padding: 4px 0; font-size: 15px; color: var(--text-dim); text-align: center; }

  .ph-w { font-style: normal; }
  .ph-lag { font-size: 16px; line-height: 1.4; color: var(--text-secondary); }
  /* 多了「少在…」那行，這張卡的間距收緊一點，整頁不變長 */
  .ph-hero .ph-big { margin-top: 2px; }
  .ph-hero .ph-yoy { margin-top: 0; }
  .ph-hero .ph-goal, .ph-hero .ph-two { margin-top: 8px; }
  .ph-hero .ph-note { margin-top: 5px; }
  .ph-top h1 { flex: 1; }
  /* 每天都要按的那顆，跟電腦版一樣黑底（深色畫面是淺底黑字） */
  .ph-fill { flex: 0 0 auto; padding: 8px 13px; white-space: nowrap; background: var(--gold); border-color: var(--gold); color: var(--on-gold); }
  .ph-form-nav { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr) 72px; gap: 8px; }
  .ph-form-nav .ph-sync { grid-column: 1 / -1; }
  .ph-form-nav .ph-btn { padding: 8px 4px; }
  .ph-btn:disabled { opacity: .4; cursor: default; }
  .ph-note.ph-w { font-size: clamp(14.5px, 4.1vw, 16px); }
  .ph-day-top i i, .ph-form small i { font-style: normal; }
  @media (max-width: 374px) { .ph-m { display: none; } }
  .ph-n { display: none; }
  @media (max-width: 350px) { .ph-n { display: block; } .ph-day-top .ph-tag:is(.low, .spike, .late) ~ strong small { display: none; } .ph-day .ph-form label:not(.auto) span { font-size: 15px; } .ph-day .ph-form small { margin-left: 2px; font-size: 12.5px; } }
  @media (max-width: 350px) { .ph-w { display: none; } .ph h1 { font-size: 20px; } .ph-brief { line-height: 1.4; } }
  @media (max-width: 389px) { .ph .ph-chart { max-height: 230px !important; margin-top: 10px; } .ph-chart ~ .ph-note { text-wrap: pretty; } }
  /* 小螢幕（320–350px）：四格排一列，左右鈕與內距收一點，年份才不會被箭頭蓋住 */
  @media (max-width: 350px) {
    .ph-month { grid-template-columns: 44px minmax(0,1.45fr) minmax(0,1fr) 44px; gap: 6px; }
    .ph-month .ph-icon { width: 44px; }
    .ph-month select { padding: 0 22px 0 10px; font-size: 17px; background-position: right 14px center, right 8px center; }
  }

  .ph .tooltip-card { min-width: 230px; padding: 14px 16px; }
  .ph .tooltip-label, .ph .tooltip-val, .ph .tooltip-val.sec, .ph .tooltip-yoy-box { font-size: 15px; }
  .ph .tooltip-running { font-size: 14px; }
`;

/* =========================
   Small Components
========================= */
function SyncBadge({ syncState, lastSyncedAt, onRetry }) {
  const meta = {
    idle: { icon: Cloud, text: "雲端同步已啟用", cls: "sync-idle" },
    syncing: {
      icon: Loader2,
      text: "同步中...",
      cls: "sync-syncing",
      spin: true,
    },
    synced: { icon: CheckCircle2, text: "已同步", cls: "sync-synced" },
    error: { icon: AlertTriangle, text: "同步失敗", cls: "sync-error" },
  }[syncState] || { icon: Cloud, text: "雲端同步已啟用", cls: "sync-idle" };
  const Icon = meta.icon;
  return (
    <div
      className={`sync-badge cloud-badge ${meta.cls}`}
      role="status"
      aria-live="polite"
      title={lastSyncedAt ? `最後同步：${lastSyncedAt}` : ""}
    >
      <Icon className={meta.spin ? "spin" : ""} size={13} />
      <span>{meta.text}</span>
      {lastSyncedAt ? (
        <span className="sync-time">
          · {lastSyncedAt.startsWith(new Date().toLocaleDateString("zh-TW")) ? lastSyncedAt.replace(/^\S+\s+/, "").replace(/:\d\d$/, "") : lastSyncedAt}
        </span>
      ) : null}
      {syncState === "error" && onRetry ? (
        <button type="button" className="sync-retry" onClick={onRetry}>
          重試
        </button>
      ) : null}
    </div>
  );
}

// 兩支心跳 → 新鮮度狀態（FeedBadge 與 copyBrief 共用同一口徑，不會分家）。
// dataEnd 優先用腳本實際回報的資料迄日（feedDataTo*，YYYY-MM-DD），
// 缺時才退回「較舊心跳的日期 −1 天」推算
function feedFreshness(feedAt, feedAtShopee, feedDataTo, feedDataToShopee) {
  if (!feedAt || !feedAtShopee) return null;
  const a = new Date(feedAt);
  const b = new Date(feedAtShopee);
  const oldest = a < b ? a : b;
  const hours = (Date.now() - oldest.getTime()) / 3600000;
  // 兩支都超過 26 小時沒跑＝三個通路都停了，不能只寫其中一邊
  const bothStale = Date.now() - Math.max(a.getTime(), b.getTime()) > 26 * 3600000;
  const which = bothStale ? "網店/POS/蝦皮" : a < b ? "網店/POS" : "蝦皮";
  const stale = hours > 26;
  const parseDay = (s) => {
    if (!s) return null;
    const [y, m, d] = String(s).split("-").map(Number);
    return y && m && d ? new Date(y, m - 1, d) : null;
  };
  const reported = [parseDay(feedDataTo), parseDay(feedDataToShopee)].filter(Boolean);
  const dataEnd =
    reported.length === 2
      ? reported[0] < reported[1]
        ? reported[0]
        : reported[1]
      : new Date(oldest.getTime() - 86400000);
  const yday = new Date();
  yday.setHours(0, 0, 0, 0);
  yday.setDate(yday.getDate() - 1);
  const dataEndDay = new Date(dataEnd.getFullYear(), dataEnd.getMonth(), dataEnd.getDate());
  const lagging = !stale && dataEndDay < yday;
  return {
    which,
    hours,
    stale,
    lagging,
    label: `${dataEnd.getMonth() + 1}/${dataEnd.getDate()}`,
    reported: reported.length === 2,
  };
}

// bot 餵數新鮮度徽章：同時監看兩支腳本的心跳（wr_feed 的 feedAt、shopee_feed 的
// feedAtShopee），取「較舊的一支」判斷——只要有一邊掛掉就轉紅，避免「網店有更新、
// 蝦皮已停擺」卻顯示綠燈的假安全（bot 靜默失敗的死活偵測）
function FeedBadge({ feedAt, feedAtShopee, feedDataTo, feedDataToShopee, loading }) {
  const stamps = [feedAt, feedAtShopee].filter(Boolean);
  const oldest =
    stamps.length === 2
      ? stamps.reduce((a, b) => (new Date(a) < new Date(b) ? a : b))
      : null;
  // 只有一支有紀錄＝另一支從未成功跑過，視同異常（顯示缺哪一支）
  const missing = !feedAt ? "網店/POS" : !feedAtShopee ? "蝦皮" : null;
  if (stamps.length && missing) {
    const h = (Date.now() - new Date(stamps[0]).getTime()) / 3600000;
    return (
      <div
        className="sync-badge feed-badge sync-error"
        role="status"
        aria-live="polite"
        title={`${missing}從來沒有自動更新成功過；另一邊最後更新 ${new Date(stamps[0]).toLocaleString("zh-TW")}`}
      >
        <AlertTriangle size={13} />
        <span>{missing}沒有更新紀錄</span>
      </div>
    );
  }
  const fr = feedFreshness(feedAt, feedAtShopee, feedDataTo, feedDataToShopee);
  if (fr) {
    const { stale, lagging, which, label, reported } = fr;
    // 正常態直接講「數據至哪一天」——老闆每天想確認的是這個，不是腳本幾小時前活過；
    // 「數據至」比昨天還舊（今晨兩班都還沒跑）給藍色「待今晨補數」不給綠勾；
    // 異常態才報中斷小時數
    const detail = `最後更新　網店/POS：${new Date(feedAt).toLocaleString("zh-TW")}；蝦皮：${new Date(
      feedAtShopee
    ).toLocaleString("zh-TW")}${reported ? "" : "（數字到哪一天是照更新時間推算的）"}`;
    return (
      <div
        className={`sync-badge feed-badge ${
          stale ? "sync-error" : lagging ? "sync-syncing" : "sync-synced"
        }`}
        role="status"
        aria-live="polite"
        aria-label={detail}
        title={detail.replace("；", "\n")}
      >
        {stale ? (
          <AlertTriangle size={13} />
        ) : lagging ? (
          <Cloud size={13} />
        ) : (
          <CheckCircle2 size={13} />
        )}
        <span>
          {stale
            ? `${which}沒更新，停在 ${label}`
            : lagging
            ? `數字到 ${label}（今天早上的還沒進來）`
            : `自動數字到 ${label}`}
        </span>
      </div>
    );
  }
  if (!feedAt) {
    // loading＝雲端資料還沒讀到。每次開頁的頭一兩秒都在這個狀態，
    // 原本一律顯示「無紀錄」，看起來像自動餵數沒在跑（2026-11-13）
    return (
      <div
        className="sync-badge sync-idle"
        role="status"
        title={
          loading
            ? "正在讀取雲端資料"
            : "還沒有自動更新的紀錄"
        }
      >
        <Cloud size={13} />
        <span>{loading ? "數字讀取中…" : "沒有自動更新紀錄"}</span>
      </div>
    );
  }
  const hours = (Date.now() - new Date(feedAt).getTime()) / 3600000;
  const stale = hours > 26;
  return (
    <div
      className={`sync-badge ${stale ? "sync-error" : "sync-synced"}`}
      role="status"
      aria-live="polite"
      title={`最後更新：${new Date(feedAt).toLocaleString("zh-TW")}`}
    >
      {stale ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
      <span>
        {stale
          ? `${Math.floor(hours)} 小時沒更新`
          : `自動更新 ${hours < 1.5 ? "1 小時內" : Math.floor(hours) + " 小時前"}`}
      </span>
    </div>
  );
}

function KPICard({
  title,
  helper,
  value,
  delta,
  tone,
  icon: Icon,
  muted,
  variant = "default",
  pill,
  aside,
  why,
  bar,
  foot,
}) {
  return (
    <div className={`card kpi-card ${variant}`}>
      <div className="kpi-head">
        <div className="icon-box">
          <Icon size={15} />
        </div>
        <div>
          <div className="kpi-title">{title}</div>
          <div className="kpi-helper">
              {/* 今天做多少是一天開好幾次最想看的，用粗字 */}
              {/^含今天/.test(helper || "") ? (
                <>
                  <b>{helper.split(/[（，]/)[0]}</b>
                  <span className="kpi-yet">{helper.slice(helper.split(/[（，]/)[0].length)}</span>
                </>
              ) : (
                helper
              )}
            </div>
        </div>
      </div>
      <div className="kpi-main">
        <div className="kpi-value">{value}</div>
        {pill && <span className={`exec-pill ${pill.tone}`}>{pill.text}</span>}
      </div>
      <div className={`kpi-delta ${muted ? "muted" : tone}`}>
        {aside ? <span>{delta}<small>{aside}</small></span> : delta}
        {why && <span className="kpi-why">{why}</span>}
      </div>
      {/* 這一行三張卡都留著，換月份、換年度時下面才不會跳 */}
      <div className="kpi-bar">
        {foot && <em>{foot}</em>}
        {bar && (
          <>
            {bar.label && <b>{bar.label}</b>}
            <div className="kpi-track">
              <i style={{ width: `${Math.max(0, Math.min(bar.pct, 100))}%` }} />
              {bar.due != null && <u style={{ left: `min(${bar.due}%, calc(100% - 2px))` }} />}
            </div>
            {bar.note && <span>{bar.note}</span>}
          </>
        )}
      </div>
    </div>
  );
}

function TooltipCard({
  active,
  payload,
  label,
  runningMonth,
  compare,
  projection,
}) {
  if (!active || !payload?.length) return null;
  const actual = (payload.find((p) => p.dataKey === "actual") || {}).value || 0;
  const lastYearFull =
    (payload.find((p) => p.dataKey === "lastYear") || {}).value || 0;
  const target = (payload.find((p) => p.dataKey === "target") || {}).value || 0;
  // 還沒過完、或數字還沒齊的月份：去年與百分比都用「有數字的那幾天」，跟卡片同一套；
  // 本月一天都還沒有時，去年那格是整月，百分比顯示「—」而不是假的負值
  const isRunning = label === runningMonth;
  const cmp = compare?.[label] || null;
  const lastYear = cmp ? cmp.lastYear : lastYearFull;
  // 今天已經打了數字時，今年這段比上面的金額少今天那一筆，要另外寫一行
  const cmpActual = cmp ? cmp.actual : actual;
  const yoy = cmp
    ? cmp.yoy
    : // 未來月份（本年實績還是 0）或沒有去年基期：顯示「—」，不印紅字 -100%
    !isRunning && lastYear > 0 && actual > 0
    ? round1(((actual - lastYear) / lastYear) * 100)
    : null;
  const achieve = target > 0 ? ((actual / target) * 100).toFixed(1) : "0.0";
  const yoyPositive = yoy != null && yoy >= 0;
  // 成長率 0 的時候目標＝去年整月，同一個數字不要寫兩次
  const sameGoal = target > 0 && target === lastYearFull;
  const goalWord = sameGoal ? "（也是目標）" : "";
  return (
    <div className="tooltip-card">
      <div className="tooltip-month">
        {label}
        {(isRunning || cmp) && (
          <span className="tooltip-running">{isRunning ? "這個月還沒過完" : "數字還沒齊"}</span>
        )}
      </div>
      <div className="tooltip-list">
        <div className="tooltip-row">
          <span className="tooltip-label-dot actual" />
          <span className="tooltip-label">今年</span>
          <strong className="tooltip-val mono">{num(actual)}</strong>
        </div>
        {cmpActual !== actual && (
          <div className="tooltip-row">
            <span className="tooltip-label sec">今年（{cmp.label}）</span>
            <span className="tooltip-val mono sec">{num(cmpActual)}</span>
          </div>
        )}
        <div className="tooltip-row">
          <span className="tooltip-label-dot last" />
          <span className="tooltip-label sec">
            {cmp
              ? `去年同期（${cmp.label}）`
              : isRunning
              ? `去年整月${goalWord}`
              : `去年同月${goalWord}`}
          </span>
          <span className="tooltip-val mono sec">{num(lastYear)}</span>
        </div>
        {cmp && lastYearFull > 0 && (
          <div className="tooltip-row">
            <span className="tooltip-label sec">去年整月{goalWord}</span>
            <span className="tooltip-val mono sec">{num(lastYearFull)}</span>
          </div>
        )}
        <div className="tooltip-yoy-box">
          <span>
            {isRunning || cmp ? "比去年同期" : "比去年"}
            {yoy != null && <b>{`${cmpActual < lastYear ? "少" : "多"} ${num(Math.abs(cmpActual - lastYear))}`}</b>}
          </span>
          <strong className={yoy == null ? "" : yoyPositive ? "yoy-pos" : "yoy-neg"}>
            {yoy == null ? "—" : `${yoyPositive ? "+" : ""}${yoy.toFixed(1)}%`}
          </strong>
        </div>
        {isRunning && projection > 0 && (
          <div className="tooltip-row">
            <span className="tooltip-label-dot next" />
            <span className="tooltip-label">月底預估</span>
            <strong className="tooltip-val mono">{num(projection)}</strong>
          </div>
        )}
        {target > 0 && !sameGoal && (
          <div className="tooltip-row">
            <span className="tooltip-label">目標</span>
            <strong className="tooltip-val mono">{num(target)}</strong>
          </div>
        )}
        {target > 0 && (!sameGoal || isRunning || cmp) && (
          <div className="tooltip-row">
            <span className="tooltip-label">達成率</span>
            <strong className="tooltip-val mono">{achieve}%</strong>
          </div>
        )}
      </div>
    </div>
  );
}

// 每日表格沒全露出來時，寫「還有哪幾天」，點一下捲過去。上面的寫在「日期」底下、下面的寫在總計底下，
// 不另外佔高度。第一列停在整列之後，少了被切一半的那列當提示，會以為前面幾天不見了（2026-12-25 評審三位都提）
function MoreDays({ tableRef, days, below }) {
  const [text, setText] = useState("");
  const daysRef = useRef(days);
  const readRef = useRef(null);
  useEffect(() => {
    const table = tableRef.current;
    const scroller = table?.parentElement;
    if (!scroller) return;
    const read = () => {
      const list = daysRef.current;
      const rows = table.tBodies[0]?.rows;
      let hidden = [];
      if (list.length > 1 && rows?.length === list.length) {
        const top = rows[0].getBoundingClientRect().top;
        const body = rows[rows.length - 1].getBoundingClientRect().bottom - top;
        const row = body / rows.length;
        const above = Math.round(scroller.scrollTop / row);
        const shown = Math.round((scroller.clientHeight - (table.getBoundingClientRect().height - body)) / row);
        hidden = below ? list.slice(above + shown) : list.slice(0, above);
      }
      const n = hidden.length;
      const from = hidden[0];
      const to = hidden[n - 1];
      setText(
        !n ? "" : `${below ? "↓" : "↑"} 還有 ${n === 1 ? `${from}日` : to - from === n - 1 ? `${from}–${to}日` : `${n} 天`}`
      );
    };
    readRef.current = read;
    read();
    scroller.addEventListener("scroll", read, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(read) : null;
    ro?.observe(scroller);
    ro?.observe(table);
    return () => {
      readRef.current = null;
      scroller.removeEventListener("scroll", read);
      ro?.disconnect();
    };
  }, [tableRef, below]);
  // 換月份、改日期範圍、搜尋時列會換，捲動位置不一定動
  useEffect(() => {
    daysRef.current = days;
    readRef.current?.();
  });
  if (!text) return below ? null : <small className="th-sub" />;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`th-sub more-days${below ? " below" : ""}`}
      title={below ? "捲到最後一天" : "捲到第一天"}
      onClick={() => {
        const scroller = tableRef.current?.parentElement;
        scroller?.scrollTo({ top: below ? scroller.scrollHeight : 0, behavior: "smooth" });
      }}
    >
      {text}
    </button>
  );
}

function SectionHeader({ icon: Icon, title, desc, right }) {
  return (
    <div className="section-header">
      <div>
        <div className="section-title-row">
          <Icon size={15} />
          <h2>{title}</h2>
        </div>
        <p>{desc}</p>
      </div>
      {right}
    </div>
  );
}

/* =========================
   Dashboard
========================= */
function Dashboard() {
  const clientIdRef = useRef(getClientId());
  const hydratedRef = useRef(false);
  const skipNextSaveRef = useRef(false);
  // 開機還原「上次尚未成功上雲的月份」：首次遠端快照會保留這些本機編輯並補寫上雲
  const [bootDirtyMonths] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(DIRTY_KEY) || "[]");
      // 新格式帶時間戳：超過 48 小時的未上雲清單直接作廢——
      // 這段期間 bot 的 14 天回刷已覆蓋自動欄位，陳年清單反而會把
      // 回刷窗外的自動校正整月回滾（舊格式純陣列視為有效，一次性相容）
      const months = Array.isArray(raw) ? raw : raw?.months;
      const at = Array.isArray(raw) ? null : raw?.at;
      if (at && Date.now() - new Date(at).getTime() > 48 * 3600000) return [];
      return Array.isArray(months)
        ? months.filter((k) => typeof k === "string")
        : [];
    } catch {
      return [];
    }
  });

  // 未上雲清單一律帶時間戳寫入（供上面的 48 小時判斷）
  const persistDirtyMonths = () => {
    try {
      localStorage.setItem(
        DIRTY_KEY,
        JSON.stringify({
          at: new Date().toISOString(),
          // 「已送出但雲端還沒確認」的月份也要算未上雲：離線時 updateDoc 會一直排隊不回應，
          // 這時關頁若只存 dirtyMonthsRef（送出前已清空），清單會變空、手 key 永久遺失
          months: Array.from(
            new Set([...dirtyMonthsRef.current, ...inflightRef.current.keys()])
          ),
        })
      );
    } catch {}
  };
  const dirtyRef = useRef(bootDirtyMonths.length > 0); // 本機有尚未寫入雲端的變更
  const dirtyMonthsRef = useRef(new Set(bootDirtyMonths)); // 尚未寫入雲端的月份（"年::月"），供逐月增量同步
  const inflightRef = useRef(new Map()); // 已送出、雲端尚未確認的月份 → 進行中寫入次數（重疊儲存不互相提早刪除）
  // 成長率只在「這個分頁真的改過」時才隨增量寫入推上雲：原本每次存任何一格都帶上它，
  // 沒重新整理的舊分頁會把別處改好的成長率無聲改回舊值
  const growthDirtyRef = useRef(false);
  // 尚未讀到雲端文件前一律不收編輯：離線開頁時本機副本可能舊很久，這段期間的輸入
  // 在上線合併時會以「整月本機」為底，把他機後來手 key 的 MOMO／Pinkoi 等手動欄位抹掉
  //（2026-09-23 修正複查 MED）。正常連線時解鎖只需約 1 秒，擋下時才顯示提示
  const [hydrated, setHydrated] = useState(false);
  const [preHydrateBlocked, setPreHydrateBlocked] = useState(false);
  const markHydrated = () => {
    hydratedRef.current = true;
    setHydrated(true);
  };
  const blockIfNotHydrated = () => {
    if (hydratedRef.current) return false;
    setPreHydrateBlocked(true);
    return true;
  };
  const fullWriteRef = useRef(false); // 需要整份覆寫（匯入還原等大範圍變更）
  const docExistsRef = useRef(false); // 遠端文件是否存在（不存在時 updateDoc 會失敗，需改走 setDoc）
  const saveTimerRef = useRef(null);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const isUndoingRef = useRef(false);
  const editSessionRef = useRef(0); // 每次聚焦輸入格 +1：復原以「一次編輯階段」為一步
  const handlersRef = useRef({}); // 讓全域鍵盤事件永遠拿到最新的 undo/redo
  const allYearsRef = useRef(null); // 供非 React 回呼（快照合併、beforeunload）讀最新 state
  const fileInputRef = useRef(null);
  const tableRef = useRef(null);
  const trendBoxRef = useRef(null); // 趨勢圖外框：提示框卡住時用來藏它（見下面「趨勢圖提示框的保險」）

  const [activeYear, setActiveYear] = useState(DEFAULT_YEAR);
  const [activeMonth, setActiveMonth] = useState(
    MONTH_TABS.includes(CURRENT_MONTH_TAB) ? CURRENT_MONTH_TAB : "4月"
  );
  const [allYears, setAllYears] = useState(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return sanitizeAllYears(raw ? JSON.parse(raw) : null);
    } catch {
      return buildAllYears();
    }
  });
  const [newRevenueChannel, setNewRevenueChannel] = useState("");
  // 電腦版 LINE 摘要平常只露標題和「複製」（內容跟旁邊的數字一樣），要看再打開
  const [briefOpen, setBriefOpen] = useState(false);
  // 刪平台、刪通路的垃圾桶平常收著（就在每天打字的格子旁邊，怕按錯），按「管理」才出現："" | "ads" | "orders"
  const [manage, setManage] = useState("");
  const manageButton = (key, what) => (
    <button
      type="button"
      className="btn-add"
      aria-pressed={manage === key}
      title={manage === key ? "收起垃圾桶" : `要刪除${what}時按這裡，垃圾桶才會出現`}
      onClick={() => setManage((m) => (m === key ? "" : key))}
    >
      {manage === key ? "完成" : "管理"}
    </button>
  );
  const [newAdChannel, setNewAdChannel] = useState("");
  const [search, setSearch] = useState("");
  // undo/redo 堆疊存在 ref，histVer 只是讓按鈕的 disabled 狀態跟著重繪
  const [histVer, setHistVer] = useState(0);
  // 目前聚焦中的輸入格 id：聚焦顯示原始數字、失焦顯示千分位
  const [focusedInput, setFocusedInput] = useState(null);
  const [cellDraft, setCellDraft] = useState(null);
  // 日期區間篩選（如 1~10 號、18~28 號）。切換月份/年份時保留，方便同區間比對；
  // rangeEnd 預設 31，換月時會自動夾到該月天數
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(31);
  // 電腦版：老闆自己選過日期範圍沒有
  const [rangePicked, setRangePicked] = useState(false);
  // 趨勢圖通路篩選："all" 或單一通路 key
  const [trendChannel, setTrendChannel] = useState("all");
  // 手機版專用的畫面狀態（哪一天點開、哪幾塊展開），不存檔
  const isPhone = useIsPhone();
  const isDense = useIsDense();
  const isDesk = useIsDense(DESK_QUERY);
  const [phoneDay, setPhoneDay] = useState(null);
  const phoneJumpRef = useRef(null);
  const [phoneAllDays, setPhoneAllDays] = useState(false);
  const [phoneAllCh, setPhoneAllCh] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState({});
  const phoneRangeSetRef = useRef(false);
  useEffect(() => {
    // 換月份時通常把打開的那天收起來；從「填今天／前一天」跳過來的就打開要去的那天
    setPhoneDay(phoneJumpRef.current?.day ?? null);
    setPhoneAllDays(!!phoneJumpRef.current?.all);
    phoneJumpRef.current = null;
  }, [activeYear, activeMonth]);
  const [targetGrowthRate, setTargetGrowthRate] = useState(() => {
    try {
      return localStorage.getItem("hq_warroom_growth_rate") || "5";
    } catch {
      return "5";
    }
  });
  const [authReady, setAuthReady] = useState(false);
  const [listenTick, setListenTick] = useState(0);
  const [syncState, setSyncState] = useState("idle");
  const [lastSyncedAt, setLastSyncedAt] = useState("");
  // 儲存失敗後的自動重試訊號（5 秒後 +1 重新觸發儲存 effect）
  const [retryTick, setRetryTick] = useState(0);
  // 戰情摘要「已複製」的短暫回饋
  const [briefCopied, setBriefCopied] = useState(false);
  // bot 最後餵數時間（文件 feedAt 欄位）；freshTick 每 5 分鐘重算新鮮度顯示
  const [feedAt, setFeedAt] = useState(null);
  const [feedAtShopee, setFeedAtShopee] = useState(null);
  // 腳本實際回報的資料迄日（YYYY-MM-DD），讓「數據至 M/D」字面為真
  const [feedDataTo, setFeedDataTo] = useState(null);
  const [feedDataToShopee, setFeedDataToShopee] = useState(null);
  // 後來接上的平台另外記：抓不到時只有那一欄會寫停在哪一天，不把上面「自動數字到」整顆變紅
  const [laterFeeds, setLaterFeeds] = useState({});
  const [freshTick, setFreshTick] = useState(0);
  // 手改自動欄位的一次性提醒（按過「知道了」後本次工作階段不再出現）
  // "auto"＝明天早上會被系統的數字蓋過；"old"＝太早的日子，自動更新不會改到它
  const [autoEditNotice, setAutoEditNoticeState] = useState(null);
  const autoEditDismissedRef = useRef(new Set());
  // 「太早了」那則提醒講的是哪一次改動：手機的「復原」只能退那一次
  const autoEditUndoRef = useRef(null);
  const autoEditFreshRef = useRef(false);
  const setAutoEditNotice = (v) => {
    // 雲端資料還沒讀到時，輸入會被擋下來（另有「暫時不能改」的提醒）——沒改到任何值，
    // 就不該再跳這一條；原本兩條一起出現，後面這條還會一直留著
    if (v && !hydratedRef.current) return;
    if (!v && autoEditNotice) autoEditDismissedRef.current.add(autoEditNotice);
    // 這一種按過「知道了」就不再跳；畫面上若還留著另一種的舊提醒，也一起收掉（講的是別格的事）
    if (v && autoEditDismissedRef.current.has(v)) {
      setAutoEditNoticeState(null);
      return;
    }
    setAutoEditNoticeState(v || null);
  };
  // 07:30 那班重寫的範圍：蝦皮、momo、酷澎＝昨天那個月和前一個月；網店／POS 的日格＝到昨天為止 14 天，
  // 單數、Google、Meta 是月累計，那 14 天碰到的月份整月重算（wr_feed.py --days 14、shopee_feed.py --recent 2、momo_feed.py、coupang_feed.py --recent 2）
  // 整塊貼上時傳「貼到的最後一天」和碰到的所有通路：有任何一格明早會被蓋掉，就講會被蓋掉的那句
  const noteAutoEdit = (keys, day) => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(activeYear, activeMonth);
    const t = new Date();
    const covered = [].concat(keys).some((key) => {
      if (key === "shopee" || LATER_KEYS.includes(key)) {
        const from = new Date(t.getFullYear(), t.getMonth() - 1, 1);
        return new Date(calendarYear, calendarMonth - 1, 1) >= from;
      }
      const from = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 13);
      return new Date(calendarYear, calendarMonth - 1, day || getDaysInMonth(activeYear, activeMonth)) >= from;
    });
    autoEditFreshRef.current = !covered;
    setAutoEditNotice(covered ? "auto" : "old");
  };
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem("hq_warroom_theme") || "light";
    } catch {
      return "light";
    }
  });
  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("hq_warroom_theme", next);
      } catch {}
      return next;
    });
  };

  // data-theme 需掛在 <html> 上，body 背景才會跟著主題切換
  // （修正淺色模式 overscroll 時露出深色底的問題）
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // 月份列是橫向捲動的（12 顆放不下一行）：手機上「9月」會停在畫面外，
  // 看起來像沒有在選中的月份。切月時把作用中那顆捲到中間——只動容器的 scrollLeft，
  // 不用 scrollIntoView（那個會連帶把整頁往下捲到表格）。
  // 視窗「寬度」變了也要重新置中（手機轉橫、桌機拉窄視窗）：置中位置是用當下的容器寬算的，
  // 寬度一變，作用中的月份又會跑到畫面外。只看寬度——手機捲動時網址列收合也會觸發 resize
  // （只有高度變），那種情況不能動，否則使用者自己橫捲去看別的月份會被拉回來（2026-11-13）。
  useEffect(() => {
    const center = () => {
      const wrap = document.querySelector(".toolbar-left");
      const el = wrap?.querySelector(".tab-btn.active");
      if (!wrap || !el) return;
      wrap.scrollLeft =
        el.offsetLeft - wrap.clientWidth / 2 + el.offsetWidth / 2;
    };
    center();
    let lastWidth = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      center();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [activeMonth, activeYear]);

  // 趨勢圖提示框的保險（2026-11-13，對著線上實際在跑的 recharts 3.8 才看到）：
  // recharts 3 靠 React 的 onMouseLeave 收提示框，有兩種情況它收不到——
  // ① 點／觸控長條跳月份時長條會重畫，原本游標底下那個元素不在了，瀏覽器就不送 mouseout；
  // ② 滑鼠移動改成每個畫格才處理一次，離開事件如果先到，晚到的那次移動又把提示框打開。
  // 結果是提示框卡在圖上：手機上它幾乎蓋住整張圖，點別的地方也收不掉。
  // 這裡直接聽瀏覽器原生事件：游標離開圖表、或在圖表外面按下（含觸控）就把提示框藏起來
  // （CSS 的 .tip-off），回到圖上再放出來。只切 class、不動 React 狀態，不會讓整頁重畫。
  useEffect(() => {
    const box = trendBoxRef.current;
    if (!box) return undefined;
    const hide = () => box.classList.add("tip-off");
    const show = () => box.classList.remove("tip-off");
    const onDown = (e) => (box.contains(e.target) ? show() : hide());
    box.addEventListener("mouseenter", show);
    box.addEventListener("mouseleave", hide);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      box.removeEventListener("mouseenter", show);
      box.removeEventListener("mouseleave", hide);
      document.removeEventListener("pointerdown", onDown, true);
    };
    // 手機版的走勢圖點開才有，外框出現（或手機／電腦版互換）時要重新掛
  }, [isPhone, phoneOpen.trend]);

  // 分頁名稱：宿主頁面預設叫「React」，手機分頁列／書籤只看得到那四個字。
  // 這裡直接設成戰情室名稱，不管貼到哪個宿主都會對（與 viewport 同屬宿主頁面修補）。
  useEffect(() => {
    document.title = "總部營收戰情室";
  }, []);

  // 手機檢視的前提：宿主頁面若沒有 viewport meta，行動瀏覽器會用 980px 虛擬寬度整頁縮放，
  // 底下所有 @media 規則等於不存在（字縮成螞蟻、要一直捏放大）。缺了才補一顆，不覆寫宿主既有設定。
  useEffect(() => {
    if (document.querySelector('meta[name="viewport"]')) return;
    const m = document.createElement("meta");
    m.name = "viewport";
    m.content = "width=device-width, initial-scale=1";
    document.head.appendChild(m);
  }, []);

  useEffect(() => {
    allYearsRef.current = allYears;
  });

  // 關閉/重整頁面時同步落盤本機備份與未上雲清單，補上 debounce 的空窗
  useEffect(() => {
    const flush = () => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(pruneAllYears(allYearsRef.current || {}))
        );
        persistDirtyMonths();
      } catch {}
    };
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, []);

  // 每 5 分鐘重算一次餵數新鮮度顯示（>26h 會轉紅警示）
  useEffect(() => {
    const bump = () => setFreshTick((v) => v + 1);
    const t = setInterval(bump, 5 * 60 * 1000);
    // 切回這個分頁時立刻重算一次：日期、月份、更新狀態都可能已經過了一夜
    const onShow = () => {
      if (!document.hidden) bump();
    };
    // 剛點進一格＝正要打字，跨月自動換頁要等一下。只認真的點下去：
    // 切回視窗時瀏覽器會自己把游標放回原本那格，那不算
    const onPointer = (e) => {
      if (e.target?.closest?.("input")) lastEditAtRef.current = Date.now();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      clearInterval(t);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, []);

  // 分頁從月底開到隔月：畫面還停在上個月，照著「1 日」那列打會蓋掉上個月 1 號的數字。
  // 本來就在看「當時的本月」才自動換；正在看別的月份不動；3 分鐘內還在打字就先等，不半路換掉
  const runningKeyRef = useRef(null);
  const lastEditAtRef = useRef(0);
  useEffect(() => {
    const t = new Date();
    const m = `${t.getMonth() + 1}月`;
    const y = String(t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1);
    const key = `${y}::${m}`;
    const prev = runningKeyRef.current;
    if (!prev || prev === key || `${activeYear}::${activeMonth}` !== prev) {
      runningKeyRef.current = key;
      return;
    }
    // 晚半秒多再換：從別的視窗點回來時，瀏覽器先通知「視窗回來了」、才輪到點進去的那一格。
    // 馬上換的話，點「31 日」補昨天的數字，會打進新月份的 31 日
    const timer = setTimeout(() => {
      if (Date.now() - lastEditAtRef.current < 3 * 60 * 1000) return;
      runningKeyRef.current = key;
      document.activeElement?.blur?.();
      setSearch("");
      setRangePicked(false);
      setRangeStart(1);
      setRangeEnd(31);
      setActiveYear(y);
      setActiveMonth(m);
    }, 700);
    return () => clearTimeout(timer);
  }, [freshTick, activeYear, activeMonth]);

  const monthData = allYears[activeYear][activeMonth];
  const loadMonth = (month) => setActiveMonth(month);

  const ensureYearExists = (year) => {
    setAllYears((prev) => {
      if (prev[year]) return prev;
      return { ...prev, [year]: buildYearState(year) };
    });
  };

  useEffect(() => {
    ensureYearExists(activeYear);
  }, [activeYear]);

  // Undo：只快照「被更動的月份」而非整包年度資料。
  // coalesceKey 讓同一格的連續輸入只留第一筆快照（一格 = 一步復原），
  // 避免打一個數字吃掉多格歷史；任何新編輯都會清空 redo。
  const pushUndo = (months, coalesceKey = null) => {
    redoStackRef.current = [];
    const stack = undoStackRef.current;
    const top = stack[stack.length - 1];
    if (
      coalesceKey &&
      top &&
      top.coalesceKey === coalesceKey &&
      top.year === activeYear
    )
      return;
    undoStackRef.current = [
      ...stack.slice(-49),
      {
        year: activeYear,
        months: JSON.parse(JSON.stringify(months)),
        coalesceKey,
      },
    ];
    setHistVer((v) => v + 1);
  };

  const updateActiveMonth = (updater, coalesceKey = null) => {
    const isNoticed = autoEditFreshRef.current;
    autoEditFreshRef.current = false;
    if (blockIfNotHydrated()) return;
    lastEditAtRef.current = Date.now();
    // coalesce key 帶入編輯階段序號：同一格「聚焦→連續輸入」合併為一步，
    // 失焦後再回來改就是新的一步（中間值可以復原回來）
    if (!isUndoingRef.current)
      pushUndo(
        { [activeMonth]: monthData },
        coalesceKey
          ? `${editSessionRef.current}|${activeMonth}|${coalesceKey}`
          : null
      );
    if (isNoticed)
      autoEditUndoRef.current = undoStackRef.current[undoStackRef.current.length - 1];
    dirtyRef.current = true;
    dirtyMonthsRef.current.add(`${activeYear}::${activeMonth}`);
    setAllYears((prev) => {
      const safeYear = prev[activeYear] || buildYearState(activeYear);
      return {
        ...prev,
        [activeYear]: {
          ...safeYear,
          [activeMonth]: updater(safeYear[activeMonth]),
        },
      };
    });
  };

  // 通路屬於整個年度：新增／刪除通路時套用到該年度所有月份
  const updateYearMonths = (updater) => {
    if (blockIfNotHydrated()) return;
    if (!isUndoingRef.current)
      pushUndo(allYears[activeYear] || buildYearState(activeYear));
    dirtyRef.current = true;
    MONTH_TABS.forEach((m) =>
      dirtyMonthsRef.current.add(`${activeYear}::${m}`)
    );
    setAllYears((prev) => {
      const safeYear = prev[activeYear] || buildYearState(activeYear);
      const nextYear = {};
      MONTH_TABS.forEach((m) => {
        nextYear[m] = updater(safeYear[m]);
      });
      return { ...prev, [activeYear]: nextYear };
    });
  };

  // 還原 / 重做共用：套用快照、標記待同步月份、跳回該年月
  const applyHistory = (entry) => {
    isUndoingRef.current = true;
    dirtyRef.current = true;
    Object.keys(entry.months).forEach((m) =>
      dirtyMonthsRef.current.add(`${entry.year}::${m}`)
    );
    setAllYears((prev) => {
      const safeYear = prev[entry.year] || buildYearState(entry.year);
      const restored = { ...safeYear };
      Object.keys(entry.months).forEach((m) => {
        // 整份照快照還原，自動欄位也一樣（2026-12-22）：原本網店／POS 等自動欄位不還原，
        // 誤改 14 天以前的格子就永遠救不回來（每天早上只重寫近 14 天），還會倒掉別的步驟。
        // 不會把自動更新倒回舊值：別台或餵數程式的數字一進來，復原紀錄就全部清空
        restored[m] = sanitizeMonthState(entry.months[m]);
      });
      return { ...prev, [entry.year]: restored };
    });
    setCellDraft(null);
    setActiveYear(entry.year);
    const monthKeys = Object.keys(entry.months);
    if (monthKeys.length === 1) setActiveMonth(monthKeys[0]);
    setHistVer((v) => v + 1);
    // pushUndo 只會由使用者事件觸發，applyHistory 的 setState 不會連鎖呼叫它，
    // 同步重置即可——不留時間窗，緊接著的輸入照常建立復原紀錄、照常清空 redo
    isUndoingRef.current = false;
  };

  const snapshotMonths = (year, monthKeys) => {
    const yearState = allYears[year] || buildYearState(year);
    const out = {};
    monthKeys.forEach((m) => {
      out[m] = JSON.parse(JSON.stringify(yearState[m]));
    });
    return out;
  };

  const handleUndo = () => {
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    redoStackRef.current.push({
      year: entry.year,
      months: snapshotMonths(entry.year, Object.keys(entry.months)),
    });
    applyHistory(entry);
  };

  const handleRedo = () => {
    const entry = redoStackRef.current.pop();
    if (!entry) return;
    undoStackRef.current.push({
      year: entry.year,
      months: snapshotMonths(entry.year, Object.keys(entry.months)),
      coalesceKey: null,
    });
    applyHistory(entry);
  };

  // 每次 render 更新 ref，全域快捷鍵才不會拿到過期的 closure
  useEffect(() => {
    handlersRef.current = { undo: handleUndo, redo: handleRedo };
  });

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && k !== "y") return;
      // 只攔「資料格」（日表/廣告/訂單輸入）的復原快捷鍵；
      // 搜尋框、成長率、通路名稱等一般輸入框保留瀏覽器原生文字復原
      const t = e.target;
      const isFormField =
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT");
      if (
        isFormField &&
        !(t.classList?.contains("cell-input") || t.dataset?.undo === "1")
      )
        return;
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        handlersRef.current.undo?.();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        handlersRef.current.redo?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 正在看的這個月，哪幾個通路是早上自動寫的
  const autoKeys = autoRevKeys(activeYear, activeMonth);

  const setRowValue = (day, key, raw) => {
    const typed = cleanTyped(raw);
    if (typed === null) return;
    const value = toIntText(typed);
    if (autoKeys.includes(key)) noteAutoEdit(key, day);
    updateActiveMonth(
      (prev) => ({
        ...prev,
        rows: prev.rows.map((r) =>
          r.day === day
            ? { ...r, [key]: String(value) }
            : r
        ),
      }),
      `r-${day}-${key}`
    );
  };

  // 通路/渠道名稱驗證：擋保留字（day/total）、特殊符號（逗號會弄壞 CSV）與重複
  const validateChannelKey = (key, existingList) => {
    if (!key) return null;
    if (!CHANNEL_KEY_RE.test(key)) {
      window.alert(
        "名稱限 12 字內的中英數字、底線或連字號（不可含逗號、空白等符號）。"
      );
      return null;
    }
    if (
      RESERVED_CHANNEL_KEYS.includes(key) ||
      FIXED_CHANNELS.some((c) => c.key === key) ||
      existingList.includes(key)
    ) {
      window.alert(`「${key}」是保留字或已存在，請換個名稱。`);
      return null;
    }
    return key;
  };

  const addRevenueChannel = () => {
    const key = validateChannelKey(
      newRevenueChannel.trim().toLowerCase(),
      monthData.dynamicChannels
    );
    if (!key) return;
    updateYearMonths((prev) =>
      prev.dynamicChannels.includes(key)
        ? prev
        : {
            ...prev,
            dynamicChannels: [...prev.dynamicChannels, key],
            rows: prev.rows.map((r) => ({ ...r, [key]: r[key] ?? "" })),
            orderOverrides: { ...(prev.orderOverrides || {}), [key]: "" },
          }
    );
    setNewRevenueChannel("");
  };

  const removeRevenueChannel = (key) => {
    // 看的是哪一年就刪哪一年：那一年有任何一個月是自動的才擋
    if (MONTH_TABS.some((m) => autoRevKeys(activeYear, m).includes(key))) {
      window.alert(`${labelOf(key)} 的營收每天早上 07:30 會自動寫回來，所以不能刪。`);
      return;
    }
    if (
      !window.confirm(
        `確定要刪除通路「${labelOf(
          key
        )}」？將移除 ${activeYear} 年度所有月份的此通路資料（可按 Ctrl+Z 復原）。`
      )
    )
      return;
    updateYearMonths((prev) => {
      if (!prev.dynamicChannels.includes(key)) return prev;
      const nextOverrides = { ...(prev.orderOverrides || {}) };
      delete nextOverrides[key];
      return {
        ...prev,
        dynamicChannels: prev.dynamicChannels.filter((k) => k !== key),
        rows: prev.rows.map((r) => {
          const x = { ...r };
          delete x[key];
          return x;
        }),
        orderOverrides: nextOverrides,
      };
    });
  };

  const setAdSpendValue = (key, raw) => {
    const typed = cleanTyped(raw);
    if (typed === null) return;
    const value = toIntText(typed);
    if (AUTO_AD_KEYS.includes(key)) noteAutoEdit(key);
    updateActiveMonth(
      (prev) => ({
        ...prev,
        adSpend: {
          ...prev.adSpend,
          [key]: String(value),
        },
      }),
      `a-${key}`
    );
  };

  const addAdChannel = () => {
    const key = validateChannelKey(
      newAdChannel.trim().toLowerCase(),
      monthData.adChannels
    );
    if (!key) return;
    updateYearMonths((prev) =>
      prev.adChannels.includes(key)
        ? prev
        : {
            ...prev,
            adChannels: [...prev.adChannels, key],
            adSpend: { ...prev.adSpend, [key]: prev.adSpend?.[key] ?? "" },
          }
    );
    setNewAdChannel("");
  };

  const removeAdChannel = (key) => {
    if (AUTO_AD_KEYS.includes(key)) {
      window.alert(
        "Google、Meta、蝦皮的廣告費每天早上 07:30 會自動寫回來，所以不能刪。"
      );
      return;
    }
    if (
      !window.confirm(
        `確定要刪除廣告渠道「${labelOf(
          key
        )}」？將移除 ${activeYear} 年度所有月份的此渠道金額（可按 Ctrl+Z 復原）。`
      )
    )
      return;
    updateYearMonths((prev) => {
      const next = { ...prev.adSpend };
      delete next[key];
      return {
        ...prev,
        adSpend: next,
        adChannels: prev.adChannels.filter((k) => k !== key),
      };
    });
  };

  const setOrderOverride = (key, raw) => {
    const typed = cleanTyped(raw);
    if (typed === null) return;
    const value = toIntText(typed);
    if (autoKeys.includes(key)) noteAutoEdit(key);
    updateActiveMonth(
      (prev) => ({
        ...prev,
        orderOverrides: {
          ...(prev.orderOverrides || {}),
          [key]: String(value),
        },
      }),
      `o-${key}`
    );
  };

  const changeGrowthRate = (value) => {
    if (blockIfNotHydrated()) return;
    const v = sanitizeRate(value);
    // 值沒變（多按一個小數點、打字母）就不立旗標：React 不會重繪、存檔不會跑，
    // 旗標卡在 true 會讓這個分頁略過所有遠端更新，下次編輯再拿舊資料蓋回雲端
    if (v === targetGrowthRate) return;
    dirtyRef.current = true;
    growthDirtyRef.current = true;
    setTargetGrowthRate(v);
  };

  // Firebase auth
  const signInRef = useRef(null);
  useEffect(() => {
    // 第一次登入沒成功（網路剛好斷）：自動再試，間隔 15、30、60…最多 5 分鐘，網路恢復就馬上試；
    // 不然畫面寫「連上會自動解鎖」，其實只有重新整理才會好。不能更密：
    // 同一個網路短時間登入太多次，Google 會擋得更久（12-22 踩過）
    let timer = null;
    let wait = 15000;
    let stopped = false;
    const signIn = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        await signInAnonymously(fbAuth);
      } catch (err) {
        console.error(err);
        if (stopped) return;
        setSyncState("error");
        timer = setTimeout(signIn, wait);
        wait = Math.min(wait * 2, 300000);
      }
    };
    const onOnline = () => {
      if (timer) signIn();
    };
    window.addEventListener("online", onOnline);
    signInRef.current = signIn;
    const unsub = onAuthStateChanged(fbAuth, (user) => {
      if (user) setAuthReady(true);
      else signIn();
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      if (unsub) unsub();
    };
  }, []);

  // Firestore listener
  // - 忽略本機 pending write 的回音（hasPendingWrites）
  // - 本機有未儲存變更時不套用遠端快照，避免打字中被覆蓋
  useEffect(() => {
    if (!authReady) return;
    let relistenTimer = null;
    const ref = doc(fbDb, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID);
    const unsub = onSnapshot(
      ref,
      (snap) => {
        try {
          if (snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) {
            // 離線開頁（或後端 10 秒沒回應）時，SDK 會先送一個「快取裡沒有」的快照。
            // 那不是雲端真的沒文件——若照單全收會解鎖儲存，第一次輸入就用本機舊副本
            // 整份 setDoc 蓋掉雲端（心跳欄位一併被刪）。快取的「不存在」一律不算數，
            // 等伺服器快照到了走正常合併路徑（2026-09-23 稽核 HIGH）
            if (snap.metadata.fromCache) {
              setSyncState("error");
              return;
            }
            docExistsRef.current = false;
            markHydrated();
            setSyncState("idle");
            return;
          }
          docExistsRef.current = true;
          const remote = snap.data() || {};
          // bot 新鮮度：無論後續是否套用資料，都先更新餵數時間
          if (remote.feedAt) setFeedAt(remote.feedAt);
          if (remote.feedAtShopee) setFeedAtShopee(remote.feedAtShopee);
          if (remote.feedDataTo) setFeedDataTo(remote.feedDataTo);
          if (remote.feedDataToShopee) setFeedDataToShopee(remote.feedDataToShopee);
          setLaterFeeds((prev) => {
            const got = laterFieldsOf(remote);
            return Object.keys(got).some((f) => got[f] !== prev[f]) ? { ...prev, ...got } : prev;
          });
          const isOwnEcho = remote.updatedBy === clientIdRef.current;
          if (hydratedRef.current && isOwnEcho) {
            setSyncState("synced");
            setLastSyncedAt(new Date().toLocaleString("zh-TW"));
            // 回音文件可能含「編輯期間被略過」的 bot/他機資料——
            // 乾淨狀態下照樣套用，避免整天顯示舊數＋綠色已同步
            if (!dirtyRef.current) {
              skipNextSaveRef.current = true;
              const echoYears = sanitizeAllYears(remote.allYears);
              // 回音裡夾帶了別台或餵數程式改過的月份：舊的復原紀錄會把那些改動倒回去，清掉
              const touchedMonths = new Set(
                [...undoStackRef.current, ...redoStackRef.current].flatMap((en) =>
                  Object.keys(en.months).map((m) => `${en.year}::${m}`)
                )
              );
              if (
                [...touchedMonths].some((k) => {
                  const [y, m] = k.split("::");
                  return (
                    monthSignature(allYearsRef.current?.[y]?.[m]) !==
                    monthSignature(echoYears?.[y]?.[m])
                  );
                })
              ) {
                undoStackRef.current = [];
                redoStackRef.current = [];
                setHistVer((v) => v + 1);
              }
              setAllYears(echoYears);
              // 編輯期間被略過的他機成長率也一併帶上（本分頁沒改成長率時）
              if (!growthDirtyRef.current && remote.targetGrowthRate != null)
                setTargetGrowthRate(String(remote.targetGrowthRate));
            }
            return;
          }
          if (hydratedRef.current && dirtyRef.current) return;
          const remoteYears = sanitizeAllYears(remote.allYears);
          // 首次載入時，若本機還有「上次未成功上雲」的月份：以本機月份為底
          // 保住手 key，但 bot 代管欄位（web/pos 日格、廣告費、單數）一律吃遠端
          // 最新——避免舊分頁把 14 天回刷窗以外的自動校正整月回滾
          if (!hydratedRef.current && dirtyMonthsRef.current.size) {
            const localYears = allYearsRef.current;
            dirtyMonthsRef.current.forEach((key) => {
              const [y, m] = key.split("::");
              const localMonth = localYears?.[y]?.[m];
              const remoteMonth = remoteYears?.[y]?.[m];
              if (!localMonth) return;
              // 本機月份為底（保住未上雲的手 key），bot 代管欄位一律吃遠端最新
              // 今天那列逐格判斷：本機有值才保留本機，空的就吃雲端——
              // 未上雲的編輯不一定在今天，不可讓本機空字串抹掉他機已上雲的今日進度
              const merged = mergeKeepAuto(
                localMonth,
                remoteMonth,
                runningDayOf(y, m),
                true,
                Object.fromEntries(LATER_KEYS.map((k) => [k, laterCoverOf(remote, k, y, m)]))
              );
              remoteYears[y] = { ...(remoteYears[y] || {}), [m]: merged };
            });
          }
          // 遠端資料（bot/他機）即將套用：舊復原快照與現實脫鉤，全部作廢
          undoStackRef.current = [];
          redoStackRef.current = [];
          setHistVer((v) => v + 1);
          const remoteTargetGrowthRate =
            typeof remote.targetGrowthRate === "string"
              ? remote.targetGrowthRate
              : String(remote.targetGrowthRate || "5");
          // 有待補寫的月份時不跳過下一次儲存，讓它們立即上雲
          skipNextSaveRef.current = dirtyMonthsRef.current.size === 0;
          setAllYears(remoteYears);
          setTargetGrowthRate(remoteTargetGrowthRate);
          markHydrated();
          setSyncState("synced");
          setLastSyncedAt(new Date().toLocaleString("zh-TW"));
        } catch (err) {
          console.error(err);
          markHydrated();
          setSyncState("error");
        }
      },
      (err) => {
        console.error(err);
        // 尚未成功讀到雲端文件前不解鎖儲存：避免在讀取失敗的狀態下，
        // 第一次輸入就把本機骨架整份 setDoc 蓋掉雲端既有資料
        if (docExistsRef.current) markHydrated();
        setSyncState("error");
        // 讀取一出錯，監聽就停了、之後別台或早上更新的數字都進不來：1 分鐘後自己重新接上
        relistenTimer = setTimeout(() => setListenTick((v) => v + 1), 60000);
      }
    );
    return () => {
      if (relistenTimer) clearTimeout(relistenTimer);
      unsub();
    };
  }, [authReady, listenTick]);

  // Local storage backup（debounce + 裁掉空白年度，避免每個按鍵全量序列化）
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(pruneAllYears(allYears))
        );
        persistDirtyMonths();
      } catch (err) {
        console.error(err);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [allYears]);

  useEffect(() => {
    try {
      localStorage.setItem("hq_warroom_growth_rate", targetGrowthRate);
    } catch {}
  }, [targetGrowthRate]);

  // Firestore save：只把「有變更的月份」用 FieldPath 增量寫入，
  // 多裝置同時編輯不同月份時不會互相覆蓋整份文件；
  // 匯入還原或文件不存在時才整份 setDoc。
  useEffect(() => {
    if (!authReady || !hydratedRef.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      const pendingMonths = Array.from(dirtyMonthsRef.current);
      const fullWrite = fullWriteRef.current || !docExistsRef.current;
      // 只是雲端送來新數字、自己沒有改任何東西：不用寫回去
      if (!fullWrite && !pendingMonths.length && !growthDirtyRef.current) {
        dirtyRef.current = false;
        return;
      }
      const inflight = inflightRef.current;
      pendingMonths.forEach((k) => inflight.set(k, (inflight.get(k) || 0) + 1));
      const settleInflight = () =>
        pendingMonths.forEach((k) => {
          const c = (inflight.get(k) || 0) - 1;
          if (c > 0) inflight.set(k, c);
          else inflight.delete(k);
        });
      // 送出前就先清旗標（與 dirtyRef 同一套）：寫入途中又改了成長率，下一次儲存照樣會推
      const growthWasDirty = growthDirtyRef.current;
      growthDirtyRef.current = false;
      try {
        setSyncState("syncing");
        dirtyRef.current = false;
        dirtyMonthsRef.current = new Set();
        const ref = doc(fbDb, FIRESTORE_COLLECTION, FIRESTORE_DOC_ID);
        if (fullWrite) {
          await setDoc(ref, {
            allYears: pruneAllYears(allYears),
            targetGrowthRate,
            updatedAt: serverTimestamp(),
            updatedAtClient: new Date().toISOString(),
            updatedBy: clientIdRef.current,
            // 整份覆寫會刪掉不在 payload 的欄位：保留兩支 bot 的餵數心跳，
            // 否則匯入還原後新鮮度徽章會誤報「無紀錄」直到次日 07:31
            ...(feedAt ? { feedAt } : {}),
            ...(feedAtShopee ? { feedAtShopee } : {}),
            ...(feedDataTo ? { feedDataTo } : {}),
            ...(feedDataToShopee ? { feedDataToShopee } : {}),
            ...laterFeeds,
          });
          fullWriteRef.current = false;
          docExistsRef.current = true;
        } else {
          // FieldPath 才能容納「2026」「7月」這類非識別字欄位名；
          // 變空白的月份用 deleteField 從雲端移除（防止誤觸骨架永久佔文件空間，
          // 同時保留「清空一個月」能正確同步、不會被雲端舊值復活）
          const args = [];
          pendingMonths.forEach((k) => {
            const [y, m] = k.split("::");
            const monthVal = allYears[y]?.[m];
            if (monthVal)
              args.push(
                new FieldPath("allYears", y, m),
                shouldStoreMonth(allYears, y, m) ? monthVal : deleteField()
              );
          });
          if (growthWasDirty)
            args.push(new FieldPath("targetGrowthRate"), targetGrowthRate);
          args.push(new FieldPath("updatedAt"), serverTimestamp());
          args.push(
            new FieldPath("updatedAtClient"),
            new Date().toISOString()
          );
          args.push(new FieldPath("updatedBy"), clientIdRef.current);
          await updateDoc(ref, ...args);
        }
        settleInflight();
        persistDirtyMonths();
        setSyncState("synced");
        setLastSyncedAt(new Date().toLocaleString("zh-TW"));
      } catch (err) {
        console.error(err);
        if (err?.code === "not-found") docExistsRef.current = false;
        dirtyRef.current = true;
        if (growthWasDirty) growthDirtyRef.current = true;
        settleInflight();
        pendingMonths.forEach((k) => dirtyMonthsRef.current.add(k));
        setSyncState("error");
        // 5 秒後自動重試（僅在仍有未上雲變更時）：瞬斷不再需要手動點重試，
        // 也避免錯誤期間一直忽略遠端更新
        setTimeout(() => {
          if (dirtyRef.current) setRetryTick((t) => t + 1);
        }, 5000);
      }
    }, 700);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [allYears, targetGrowthRate, authReady, retryTick]);

  // memo 化：讓依賴它的 useMemo 不會因為每次 render 產生新陣列而失效
  const currentChannels = useMemo(
    () => [...FIXED_CHANNELS.map((c) => c.key), ...monthData.dynamicChannels],
    [monthData.dynamicChannels]
  );

  const tc = useMemo(
    () =>
      theme === "dark"
        ? {
            // 2026-11-14 深色改版：圖表跟著 CSS 變數那組走（長條＝米白，同淺色版的「近黑」）
            gold: "#E6E3DA",
            goldDim: "#A6A49B",
            goldGlow: "rgba(240,238,230,0.06)",
            textDim: "#A6A49B",
            border: "rgba(240,238,230,0.08)",
            bgDeep: "#1F1E1D",
            bgSurface: "#262624",
            red: "#EA9485",
            green: "#7DBD96",
          }
        : {
            gold: "#1C1C1E",
            goldDim: "#5C5C60",
            goldGlow: "rgba(28,28,30,0.04)",
            textDim: "#64646B",
            border: "rgba(28,28,30,0.08)",
            bgDeep: "#F7F6F3",
            bgSurface: "#FFFFFF",
            red: "#A63228",
            green: "#2D6A4F",
          },
    [theme]
  );

  const daysInMonth = useMemo(
    () => getDaysInMonth(activeYear, activeMonth),
    [activeYear, activeMonth]
  );

  // 當月每一天的曆法資訊（星期、假日名、是否休假日）。
  // 全檔唯一的「平日/假日」判定來源：日均統計、異常偵測、表格徽章、CSV 都吃這份，
  // 未來要加補班日規則只需改這裡
  const dayInfo = useMemo(() => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      activeMonth
    );
    const map = {};
    for (let d = 1; d <= daysInMonth; d++) {
      const wd = new Date(calendarYear, calendarMonth - 1, d).getDay();
      const holiday = getHolidayName(calendarYear, calendarMonth, d);
      map[d] = { wd, holiday, isOff: wd === 0 || wd === 6 || !!holiday };
    }
    return map;
  }, [activeYear, activeMonth, daysInMonth]);

  // 每次 render 重算的「今天」鍵（freshTick 每 5 分鐘重繪一次）：分頁跨夜開著時，
  // 依賴它的 memo 會在午夜後幾分鐘內換日——原本 todayDay 只依年／月，「今天」標記
  // 會停在昨天那列，與快選「1-本日」互相矛盾（2026-09-23 稽核 LOW）
  const todayKey = localDateStr();

  // 檢視的月份若是「現在這個月」，回傳今天的日期，用於高亮與自動捲動
  const todayDay = useMemo(() => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      activeMonth
    );
    const t = new Date();
    return t.getFullYear() === calendarYear &&
      t.getMonth() + 1 === calendarMonth
      ? t.getDate()
      : null;
  }, [activeYear, activeMonth, todayKey]);

  // 只加總「當月實際存在的天數」，避免隱藏列（如 2 月的 29~31 日）被計入
  const totals = useMemo(() => {
    const base = Object.fromEntries(currentChannels.map((k) => [k, 0]));
    monthData.rows
      .filter((r) => r.day <= daysInMonth)
      .forEach((r) => {
        currentChannels.forEach((k) => {
          base[k] += n(r[k]);
        });
      });
    return { ...base, total: currentChannels.reduce((s, k) => s + base[k], 0) };
  }, [monthData.rows, currentChannels, daysInMonth]);

  // 比值專用的營收（ROAS／MER／廣告佔營收／客單價／日均單量）：只算到 ratioCutoffDay。
  // 廣告費與 bot 單數都是「月累計至昨日」，老闆白天手 key 的今天進度若算進分子，
  // 分子分母就不同窗口——ROAS 虛高、客單價偏高，9/21 晚上「廣告佔營收」9.12% 被算成
  // 8.41% 而沒有標紅（2026-09-23 稽核 MED）。營收 KPI、配速、排名照舊用含今天的 totals
  // 切點＝min(昨天, 兩支 bot 回報的資料迄日)：清晨 bot 還沒跑時，昨天那列可能是手 key、
  // 廣告費與單數卻只到前天，只排除今天仍會錯開一天（2026-09-23 修正複查）
  const ratioCutoffDay = useMemo(() => {
    if (!todayDay) return null;
    let cut = todayDay - 1;
    const ends = [feedDataTo, feedDataToShopee]
      .map((s) => String(s || "").split("-").map(Number))
      .filter(([y, m, d]) => y && m && d);
    if (ends.length === 2) {
      const [y, m, d] = ends.reduce((a, b) =>
        a[0] * 10000 + a[1] * 100 + a[2] <= b[0] * 10000 + b[1] * 100 + b[2] ? a : b
      );
      const { calendarYear, calendarMonth } = getCalendarYearMonth(
        activeYear,
        activeMonth
      );
      const endKey = y * 100 + m;
      const monthKey = calendarYear * 100 + calendarMonth;
      cut = Math.min(cut, endKey < monthKey ? 0 : endKey > monthKey ? cut : d);
    }
    return cut;
  }, [todayDay, feedDataTo, feedDataToShopee, activeYear, activeMonth]);

  // 小字「算到昨天／算到 N 日」：過完的月份是整月，不寫
  const ratioUpTo = !ratioCutoffDay
    ? ""
    : ratioCutoffDay === todayDay - 1
    ? "算到昨天"
    : `算到 ${ratioCutoffDay} 日`;

  // 左欄要打的廣告費、單數都是「1 號累計到現在」，不是一天的數字：標題旁邊寫明
  const monthUpTo = ratioUpTo ? ratioUpTo.replace("算到", "累計到") : `${activeMonth}累計`;

  const ratioTotals = useMemo(() => {
    if (ratioCutoffDay == null) return totals;
    const base = Object.fromEntries(currentChannels.map((k) => [k, 0]));
    monthData.rows
      .filter((r) => r.day <= ratioCutoffDay)
      .forEach((r) => {
        currentChannels.forEach((k) => {
          base[k] += n(r[k]);
        });
      });
    return { ...base, total: currentChannels.reduce((s, k) => s + base[k], 0) };
  }, [monthData.rows, currentChannels, ratioCutoffDay, totals]);

  const chartData = useMemo(() => {
    const factor = 1 + n(targetGrowthRate) / 100;
    const prevYear = String(Number(activeYear) - 1);
    const prevYearState = allYears[prevYear];
    return BASE_TREND.map((item) => {
      const currentState =
        allYears[activeYear]?.[item.month] ||
        buildYearState(activeYear)[item.month];
      const dim = getDaysInMonth(activeYear, item.month);
      const currentCh = [
        ...FIXED_CHANNELS.map((c) => c.key),
        ...currentState.dynamicChannels,
      ];
      const actual = currentState.rows
        .filter((row) => row.day <= dim)
        .reduce(
          (sum, row) =>
            sum + currentCh.reduce((rs, key) => rs + n(row[key]), 0),
          0
        );
      let lastYearActual = item.lastYear;
      if (prevYearState?.[item.month]) {
        const prevState = prevYearState[item.month];
        const prevDim = getDaysInMonth(prevYear, item.month);
        const prevCh = [
          ...FIXED_CHANNELS.map((c) => c.key),
          ...prevState.dynamicChannels,
        ];
        lastYearActual = prevState.rows
          .filter((row) => row.day <= prevDim)
          .reduce(
            (sum, row) =>
              sum + prevCh.reduce((rs, key) => rs + n(row[key]), 0),
            0
          );
      }
      return {
        ...item,
        lastYear: lastYearActual,
        target: Math.round(lastYearActual * factor),
        actual,
      };
    });
  }, [allYears, activeYear, targetGrowthRate]);

  // 該年度出現過的所有通路（趨勢圖通路選單用）
  const yearChannels = useMemo(() => {
    const set = new Set(FIXED_CHANNELS.map((c) => c.key));
    const yearState = allYears[activeYear] || {};
    MONTH_TABS.forEach((m) =>
      (yearState[m]?.dynamicChannels || []).forEach((k) => set.add(k))
    );
    return Array.from(set);
  }, [allYears, activeYear]);

  // 年度切換後，若趨勢圖選中的通路在新年度不存在就重設，
  // 避免殘留失效篩選（空白下拉＋整年全零的假象）
  useEffect(() => {
    if (trendChannel !== "all" && !yearChannels.includes(trendChannel)) {
      setTrendChannel("all");
    }
  }, [yearChannels, trendChannel]);

  // 趨勢圖資料：全部通路時沿用 chartData（KPI 也吃它，口徑不變）；
  // 選單一通路時另外計算，目標同樣 = 該通路去年同期 × (1 + 成長率)
  const trendChartData = useMemo(() => {
    if (trendChannel === "all") return chartData;
    const factor = 1 + n(targetGrowthRate) / 100;
    const prevYear = String(Number(activeYear) - 1);
    const prevYearState = allYears[prevYear];
    return BASE_TREND.map((item) => {
      const currentState =
        allYears[activeYear]?.[item.month] ||
        buildYearState(activeYear)[item.month];
      const dim = getDaysInMonth(activeYear, item.month);
      const actual = currentState.rows
        .filter((row) => row.day <= dim)
        .reduce((sum, row) => sum + n(row[trendChannel]), 0);
      let lastYearActual = 0;
      if (prevYearState?.[item.month]) {
        const prevDim = getDaysInMonth(prevYear, item.month);
        lastYearActual = prevYearState[item.month].rows
          .filter((row) => row.day <= prevDim)
          .reduce((sum, row) => sum + n(row[trendChannel]), 0);
      }
      return {
        month: item.month,
        actual,
        lastYear: lastYearActual,
        target: Math.round(lastYearActual * factor),
      };
    });
  }, [chartData, allYears, activeYear, targetGrowthRate, trendChannel]);

  const donutData = useMemo(() => {
    const arr = FIXED_CHANNELS.map((c) => ({
      key: c.key,
      name: c.label,
      value: totals[c.key],
      color: colorOf(c.key, 0, theme),
    }));
    monthData.dynamicChannels.forEach((k, i) => {
      arr.push({
        key: k,
        name: labelOf(k),
        value: totals[k],
        color: colorOf(k, i, theme),
      });
    });
    return arr.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  }, [monthData.dynamicChannels, totals, theme]);

  // 各通路跟去年比（營收結構那格用）：進行中的月份比去年同一段日子，其他月份整月比整月，
  // 跟「當月營收」卡片同一個算法。去年沒有這個通路就不給數字
  // 回傳 undefined＝這時候不比、null＝去年這個月沒賣、"later"＝去年有賣但不在這幾天、數字＝百分比
  const channelYoY = (key, value, p = viewPeriod) => {
    const prevYearKey = String(Number(activeYear) - 1);
    const prev = allYears[prevYearKey]?.[activeMonth];
    if (!prev || !monthHasData(prev)) return undefined;
    // 月初頭幾天各通路一天多一單就差好幾倍，跟月底預估同一個門檻：滿 5 天才比
    if (p.running && p.daysOf(key).length < MONTH_PROJECTION_MIN_DAYS)
      return undefined;
    const ly = lastYearSame(activeMonth, p, key);
    // 取整數才回傳：畫面寫 0% 就不會是紅字，也不會印出「-0%」
    if (ly > 0) return Math.round(((value - p.partial(key) - ly) / ly) * 100) || 0;
    return sumMonthRange(prev, 1, getDaysInMonth(prevYearKey, activeMonth), key) > 0
      ? "later"
      : null;
  };

  // 本月落後時，點出少掉最多錢的通路（最多兩個；少的金額不到缺口的一成五就不提）
  const laggardText = () => {
    const rows = currentChannels
      .map((k) => {
        const pct = channelYoY(k, totals[k] || 0);
        if (typeof pct !== "number" || pct >= 0) return null;
        const ly = lastYearSame(activeMonth, viewPeriod, k);
        return { k, pct, short: ly - ((totals[k] || 0) - viewPeriod.partial(k)) };
      })
      .filter(Boolean)
      .sort((a, b) => b.short - a.short);
    const gap = rows.reduce((t, r) => t + r.short, 0);
    return rows
      .filter((r) => r.short >= gap * 0.15)
      .slice(0, 2)
      .map((r) => `${labelOf(r.k)} ${r.pct}%`)
      .join("、");
  };

  // 電腦版：圓環佔左邊幾列。四個通路以內整排；再多的話，剩下的要能兩個一排、圓環又不能太矮
  const donutRows = (() => {
    const k = donutData.length;
    if (k <= 4) return Math.max(k, 1);
    let r = k % 2 ? 3 : 2;
    while (r < 0.389 * k) r += 2;
    return r;
  })();

  // 圖表以低優先權更新：連續輸入時先保持打字流暢，圖表隨後跟上
  const deferredTrendData = useDeferredValue(trendChartData);
  const ring = useMemo(() => {
    const total = donutData.reduce((t, d) => t + d.value, 0);
    const small = donutData.filter((d) => d.value < total * SMALL_SHARE);
    const merged = small.length > 1;
    const smallTotal = small.reduce((t, d) => t + d.value, 0);
    const slices = merged
      ? [
          ...donutData.filter((d) => d.value >= total * SMALL_SHARE),
          { key: "__small", name: "小通路", value: smallTotal, color: SMALL_COLOR[theme] || SMALL_COLOR.dark },
        ]
      : donutData;
    return {
      slices: slices.map((d) => ({ ...d, draw: Math.max(d.value, total * MIN_SLICE) })),
      smallKeys: merged ? small.map((d) => d.key) : [],
      smallText: merged ? `小通路 ${((smallTotal / total) * 100).toFixed(1)}%` : "",
    };
  }, [donutData, theme]);
  const deferredRing = useDeferredValue(ring);
  // 有「小通路」時：大通路排圓環右邊，小通路在下面排成同一排（主螢幕一排最多五張、直立螢幕四張，再多才換行）。
  // 格子切成 half × 2 欄：圓環與大通路各佔一半、小通路一張兩欄；一張太窄放不下一行字就疊成三行
  const smallCount = isDesk ? ring.smallKeys.length : 0;
  const half = smallCount ? Math.ceil(smallCount / Math.ceil(smallCount / (isDense ? 4 : 5))) : 1;
  const smallStack = half > (isDense ? 2 : 3);
  // 圓環內圈：電腦版是格子的百分比、平板是 px。「小通路」那行字的位置也用它算（recharts 給的內圈是 0，不能用）
  const ringInner = isDense ? 68 : isDesk ? 73 : 78;

  const adSpendEntries = useMemo(
    () => monthData.adChannels.map((k) => [k, monthData.adSpend[k] || ""]),
    [monthData.adChannels, monthData.adSpend]
  );

  const maxAdSpend = useMemo(
    () => Math.max(...adSpendEntries.map(([, v]) => n(v)), 1),
    [adSpendEntries]
  );

  const currentRevenue = totals.total;
  // 這個月一塊錢都還沒有時，卡片上要說的話（跟手機版同一套說法）
  const noRevenueText = (() => {
    const { calendarYear: cy, calendarMonth: cm } = getCalendarYearMonth(activeYear, activeMonth);
    const now = new Date();
    const d = cy * 12 + cm - (now.getFullYear() * 12 + now.getMonth() + 1);
    return d > 0 ? "這個月還沒開始" : d === 0 ? "還沒有數字" : "這個月沒有營收資料";
  })();
  const currentChart = chartData.find((item) => item.month === activeMonth) || {
    lastYear: 0,
    target: 0,
  };
  const currentTarget = currentChart.target || 0;
  const achieveRate = currentTarget
    ? (currentRevenue / currentTarget) * 100
    : 0;

  // YTD 同比：本年與去年都「只計已有實績的月份」，避免拿部分年度對整年比較
  const monthsWithActual = chartData.filter((i) => i.actual > 0);
  const ytd = monthsWithActual.reduce((s, i) => s + i.actual, 0);

  // ── 進行中月份的同期口徑 ──
  // 月初的部分月資料不能拿去對「去年整月」比較（7月才5天33萬 vs 去年整個7月
  // 會把年增、預估、配速全部拖歪）。同比、預估、剩餘產能一律用「到今天為止」：
  const _today = new Date();
  const _isRunningMonth = (m) => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      m
    );
    return (
      calendarYear === _today.getFullYear() &&
      calendarMonth === _today.getMonth() + 1
    );
  };
  // 還沒自己選過範圍時，沒過完的月份先看「1 號到今天」；過了半夜會跟著變成新的今天
  const autoRange = !rangePicked && !isPhone && _isRunningMonth(activeMonth);
  const effRangeEnd = autoRange ? _today.getDate() : Math.min(rangeEnd, daysInMonth);
  const effRangeStart = Math.max(1, Math.min(rangeStart, effRangeEnd));
  const isFullRange = effRangeStart === 1 && effRangeEnd === daysInMonth;

  const runningMonthTab = MONTH_TABS.find((m) => _isRunningMonth(m)) || null;
  const runningDim = runningMonthTab
    ? getDaysInMonth(activeYear, runningMonthTab)
    : 0;
  const runningHasActual =
    !!runningMonthTab &&
    monthsWithActual.some((i) => i.month === runningMonthTab);
  // 今天那列有數字就把今天算進去（老闆白天會手 key 進度），否則算到昨天
  const runningState = runningMonthTab
    ? allYears[activeYear]?.[runningMonthTab]
    : null;
  const todayHasData =
    !!runningState &&
    sumMonthRange(runningState, _today.getDate(), _today.getDate()) > 0;
  // 日曆上過了幾天：「剩 N 天」「時間過 N%」用這個，跟更新有沒有進來無關
  const calElapsed = !runningMonthTab
    ? 0
    : todayHasData
    ? _today.getDate()
    : Math.max(_today.getDate() - 1, 0);
  // 每個月「拿來比的是哪幾天」：已經過去、而且數字有進來的日子。
  // 還沒進來的（07:30 更新之前、或哪天更新沒跑成）今年跟去年都不算，
  // 不然會拿少一天的今年去比去年完整天數，憑空多掉幾個百分點；
  // 就算今天已經手打了數字，中間缺的那幾天一樣要扣掉。
  // 哪一支沒來就只扣那一支管的通路：只有蝦皮沒來時，那天的網店／POS 照算——
  // 整天丟掉的話，剛好碰到大單的日子，同期比會差十幾個百分點（2026-12-22 用 484 天回放過）
  // lastDay：只看到那一天為止（月底預估、平均用，今天還沒過完不能當一整天）
  const periodOf = (monthTab, lastDay) => {
    const running = monthTab === runningMonthTab;
    const dim = getDaysInMonth(activeYear, monthTab);
    const { calendarYear, calendarMonth } = getCalendarYearMonth(activeYear, monthTab);
    const ahead =
      (calendarYear - _today.getFullYear()) * 12 + calendarMonth - (_today.getMonth() + 1);
    const state = allYears[activeYear]?.[monthTab];
    const end = running ? lastDay ?? calElapsed : dim;
    const gaps = missingFeedDays(
      ahead > 0 ? null : state,
      feedDataTo,
      feedDataToShopee,
      activeYear,
      monthTab,
      running ? _today.getDate() - 1 : dim
    );
    // 網店／POS 佔大宗：這個月他們一天數字都還沒有時，只憑蝦皮那一點不比，等於整天都還沒進來
    const coreDays = end - gaps.web.length;
    const both =
      running && coreDays <= 0
        ? gaps.web
        : gaps.web.filter((d) => gaps.shopee.includes(d));
    const missing = [...new Set([...gaps.web, ...gaps.shopee])].sort((a, b) => a - b);
    // 今天已經打了數字、但這裡只看到昨天：今天那格跟「還沒進來」一樣要扣掉
    // 後來接上的平台停在比較早的日子（換 IP 被擋）：還沒抓到的那幾天，那個通路今年跟去年都不算；已經自己打的照算
    const laterGap = {};
    LATER_KEYS.forEach((k) => {
      if (ahead > 0 || !laterDataTo(laterFeeds, k) || !autoRevKeys(activeYear, monthTab).includes(k)) return;
      laterGap[k] = [];
      for (let d = laterCoverOf(laterFeeds, k, activeYear, monthTab) + 1; d <= (running ? _today.getDate() - 1 : dim); d++)
        if (!both.includes(d) && sumMonthRange(state, d, d, k) === 0) laterGap[k].push(d);
    });
    const cutToday = running && end < _today.getDate() ? [_today.getDate()] : [];
    const skipOf = (key) =>
      key === "web" || key === "pos" ? gaps.web : key === "shopee" ? gaps.shopee : laterGap[key] ? [...both, ...laterGap[key]] : both;
    const daysOf = (key) => {
      const out = [];
      for (let d = 1; d <= end; d++) if (!skipOf(key).includes(d)) out.push(d);
      return out;
    };
    return {
      running,
      dim,
      end,
      missing,
      both,
      skipOf,
      daysOf,
      days: daysOf(),
      coreDays,
      whole: !running && !missing.length,
      // 只有一支沒來：寫得出是哪個通路；兩支缺的日子不一樣就不點名
      uneven: missing.length > both.length,
      gapName: !gaps.web.length ? "蝦皮" : !gaps.shopee.length ? "網店/POS" : "",
      // 兩支都沒來的那幾天，已經有的零星數字（例如手打的 MOMO）、還沒過完的今天：比較時不算
      partial: (key) => [...both, ...cutToday].reduce((t, d) => t + sumMonthRange(state, d, d, key), 0),
    };
  };
  const sumPeriod = (state, p, key, maxDay = 31) => {
    const keys = key
      ? [key]
      : [...FIXED_CHANNELS.map((c) => c.key), ...(state?.dynamicChannels || [])];
    const last = Math.min(p.end, maxDay);
    return (state?.rows || []).reduce(
      (t, r) =>
        r.day > last
          ? t
          : t + keys.reduce((v, k) => (p.skipOf(k).includes(r.day) ? v : v + n(r[k])), 0),
      0
    );
  };
  // 去年同一段日子的營收：整個月都齊的月份＝去年整月；其他＝去年同樣那幾天
  const lastYearSame = (monthTab, p, key) => {
    const prevYearKey = String(Number(activeYear) - 1);
    const prevState = allYears[prevYearKey]?.[monthTab];
    const hasDaily = !!prevState && monthHasData(prevState);
    const prevDim = getDaysInMonth(prevYearKey, monthTab);
    if (p.whole)
      return key
        ? hasDaily ? sumMonthRange(prevState, 1, prevDim, key) : 0
        : chartData.find((i) => i.month === monthTab)?.lastYear || 0;
    if (!p.days.length) return 0;
    if (hasDaily) return sumPeriod(prevState, p, key, prevDim);
    // 去年只有月總額：按天數比例折算
    const full = key ? 0 : chartData.find((i) => i.month === monthTab)?.lastYear || 0;
    return Math.round((full * p.days.length) / p.dim);
  };
  // 跟去年比：今天打了數字就把今天算進去，跟去年同一天比（2026-12-27 老闆：「今天自己打的時候沒辦法比較去年同期」；
  // 12-25 改成只到昨天的那版收回）。白天才打到一半時百分比會偏低，旁邊多寫「到昨天 -12.7%」。
  // 推月底、推全年、平均一天多少，照舊只算到昨天：用 runningPeriod
  const runningPeriod = runningMonthTab ? periodOf(runningMonthTab, _today.getDate() - 1) : null;
  // 有數字的天數（配速的「目前每天」、滿 5 天門檻、累計幾天都用它）
  const runningElapsed = runningPeriod ? runningPeriod.days.length : 0;
  // 「滿 5 天才預估」看網店／POS 有幾天數字，只有蝦皮的日子不能拿來推整個月
  const runningCoreDays = runningPeriod ? runningPeriod.coreDays : 0;
  const viewPeriod = periodOf(activeMonth);
  const viewMissing = viewPeriod.missing;
  const viewMissingKey = viewMissing.join(",");
  const viewLastDay = viewPeriod.days[viewPeriod.days.length - 1] || 0;
  // 缺的都在最後面、而且完全空白＝「到 N 日」就講得清楚；不然要把缺哪幾天寫出來
  const viewGapText =
    viewMissing.length === 0
      ? null
      : viewPeriod.uneven
      ? `${dayListText(viewMissing)}${
          viewPeriod.gapName ? `${viewPeriod.gapName}還沒進來` : "還沒齊"
        }`
      : viewLastDay > 0 && viewMissing[0] > viewLastDay && viewPeriod.partial() === 0
      ? `到 ${viewLastDay} 日`
      : `${dayListText(viewMissing)}還沒進來`;
  // 卡片上的「含今天／到昨天／到 N 日」：電腦版、手機版同一句
  const runningUpTo =
    viewGapText && currentRevenue > 0
      ? viewGapText.startsWith("到 ")
        ? viewGapText
        : `${todayHasData ? "含今天，" : ""}${viewGapText}`
      : todayHasData
      ? "含今天"
      : runningElapsed === 0
      ? "剛開始"
      : "到昨天";
  // 當月營收大卡的小字：直接寫今天、昨天做多少，不用捲到表格才看得到
  const recentDaysText = (() => {
    if (!_isRunningMonth(activeMonth) || viewGapText || !todayDay) return "";
    const sumOf = (d) => {
      const r = d > 0 && monthData.rows.find((x) => Number(x.day) === d);
      return r ? rowTotal(r, currentChannels) : 0;
    };
    const t = sumOf(todayDay);
    const y = sumOf(todayDay - 1);
    // 去年今天做多少放在旁邊，今天打完馬上看得出差多少；去年沒有每日資料、或那天沒做生意就不寫
    const prev = allYears[String(Number(activeYear) - 1)]?.[activeMonth];
    const lt = prev ? sumMonthRange(prev, todayDay, todayDay) : 0;
    return [
      t > 0 ? `含今天 ${money(t)}${lt > 0 ? `（去年今天 ${money(lt)}）` : ""}` : "",
      y > 0 ? `昨天 ${money(y)}` : "",
    ].filter(Boolean).join("，");
  })();
  // 剛過完的月份，最後幾天可能還沒進來（1 號早上 07:30 前、或那天更新沒跑成）：
  // 不能寫「整個月」。整個月都齊了＝null
  const pastGapText =
    !_isRunningMonth(activeMonth) && currentRevenue > 0 ? viewGapText : null;
  const pastUpTo = !pastGapText
    ? "整個月"
    : pastGapText.startsWith("到 ")
    ? `${pastGapText}，還沒齊`
    : pastGapText;
  const runningFrac = runningMonthTab
    ? Math.min(runningElapsed / runningDim, 1)
    : 0;
  const runningRemainDays = runningMonthTab
    ? Math.max(runningDim - calElapsed, 0)
    : 0;
  const completedMonthsCount =
    monthsWithActual.length - (runningHasActual ? 1 : 0);
  // 已用月數（本月按進度折算）：月均、預估退路都用這個，不把 5 天當一個月
  const effectiveMonthsUsed =
    completedMonthsCount + (runningHasActual ? runningFrac : 0);

  // 去年同期（精確口徑）：整月都齊的月份比整月，其他月份只比「數字有進來的那幾天」
  const periods = Object.fromEntries(
    monthsWithActual.map((i) => [i.month, periodOf(i.month)])
  );
  const ytdLastYear = monthsWithActual.reduce(
    (s, i) => s + lastYearSame(i.month, periods[i.month]),
    0
  );
  // 跟去年比時用的累計：扣掉「還沒進來」那幾天的零星數字，兩邊才是同樣的日子
  const ytdCmp = monthsWithActual.reduce(
    (s, i) => s + i.actual - periods[i.month].partial(),
    0
  );
  const ytdYoY = ytdLastYear ? round1(((ytdCmp - ytdLastYear) / ytdLastYear) * 100) : 0;
  const revenueCmp = currentRevenue - viewPeriod.partial();
  // 推月底、推全年用的（只到昨天）：本月到昨天做多少、去年同一段做多少，和年度累計
  const runningActual = runningMonthTab
    ? chartData.find((i) => i.month === runningMonthTab)?.actual || 0
    : 0;
  const doneCmp = runningHasActual ? runningActual - runningPeriod.partial() : 0;
  const doneLastYear = runningHasActual ? lastYearSame(runningMonthTab, runningPeriod) : 0;
  const ytdDone = runningHasActual
    ? ytdCmp - (runningActual - periods[runningMonthTab].partial()) + doneCmp
    : ytdCmp;
  const ytdDoneLastYear = runningHasActual
    ? ytdLastYear - lastYearSame(runningMonthTab, periods[runningMonthTab]) + doneLastYear
    : ytdLastYear;

  // 本月預估落點（進行中月份）：本月至昨日實績 ÷ 去年同日區間佔全月比重（季節加權），
  // 去年無日資料時退回線性推算——月底「需日均」達不到時，老闆真正要的是這個數字。
  // 最小樣本門檻 5 天：月初 1~4 天的去年單日佔比雜訊太大（週末/檔期首日可差 ±50%），
  // 不能讓一個 1 天樣本的整月預估被複製進 LINE
  const MONTH_PROJECTION_MIN_DAYS = 5;
  const runningProjection = (() => {
    const row = chartData.find((i) => i.month === runningMonthTab);
    if (runningCoreDays < MONTH_PROJECTION_MIN_DAYS || !row?.actual) return null;
    const done = row.actual;
    const sp = doneLastYear;
    const fullLY = row.lastYear || 0;
    // 去年同期佔比 <5% 屬病態基期（去年頭幾天近零），退回線性推算避免爆值
    // 不會比已經做到的還少
    if (sp > 0 && fullLY > 0 && sp / fullLY >= 0.05)
      return Math.max(Math.round(doneCmp / (sp / fullLY)), done);
    return Math.max(Math.round((doneCmp / runningElapsed) * runningDim), done);
  })();
  const monthProjection = _isRunningMonth(activeMonth) ? runningProjection : null;
  // 到昨天為止平均一天做多少：讓「每天還要做」有對照，一眼看出可不可及。
  // 今天還沒過完，不算進去——跟表格上面的平日平均、假日平均同一個算法（2026-12-25 老闆點頭）
  const avgPeriod = _isRunningMonth(activeMonth) ? runningPeriod : null;
  const currentDailyAvg = avgPeriod?.days.length
    ? Math.round(
        avgPeriod.uneven
          ? currentChannels.reduce((t, k) => {
              const days = avgPeriod.daysOf(k).length;
              return days ? t + sumPeriod(monthData, avgPeriod, k) / days : t;
            }, 0)
          : sumPeriod(monthData, avgPeriod) / avgPeriod.days.length
      )
    : null;
  // 更新還沒進來時照實寫到哪一天；缺在中間、或只缺一個通路，就只寫「平均」
  const avgLast = avgPeriod?.days[avgPeriod.days.length - 1];
  const avgWord = !avgPeriod?.missing.length
    ? "到昨天平均"
    : !avgPeriod.uneven && avgPeriod.missing[0] > avgLast
    ? `到 ${avgLast}日平均`
    : "平均";
  // 「到昨天」：更新還沒進來就照實寫到幾號
  const cmpLast = runningPeriod?.days[runningPeriod.days.length - 1];
  const cmpUpTo =
    runningPeriod && !runningPeriod.uneven && runningPeriod.missing[0] > cmpLast
      ? `到 ${cmpLast}日`
      : "到昨天";

  // 趨勢圖提示框用：還沒過完、或數字還沒齊的月份，跟卡片一樣只比「有數字的那幾天」，
  // 依 trendChannel 口徑（全通路或單一通路）——去年、百分比要跟卡片對得起來
  const trendCompare = Object.fromEntries(
    monthsWithActual
      .filter((i) => !periods[i.month].whole)
      .map((i) => {
        const p = periods[i.month];
        const chKey = trendChannel === "all" ? undefined : trendChannel;
        const prevState = allYears[String(Number(activeYear) - 1)]?.[i.month];
        const days = p.daysOf(chKey);
        if (!days.length || !prevState || !monthHasData(prevState)) return [i.month, null];
        // 只看一個通路、而這個通路整個月都有：照一般月份顯示，不標「還沒齊」
        if (!p.running && chKey && days.length === p.dim) return [i.month, null];
        const sp = lastYearSame(i.month, p, chKey);
        const actual = sumPeriod(allYears[activeYear]?.[i.month], p, chKey);
        return [
          i.month,
          {
            lastYear: sp,
            yoy: sp > 0 ? round1(((actual - sp) / sp) * 100) : null,
            actual,
            days: days.length,
            label:
              !chKey && p.uneven
                ? "同樣的日子"
                : days[days.length - 1] === days.length
                ? `1-${days.length}`
                : `同樣 ${days.length} 天`,
          },
        ];
      })
  );

  // 當月 YoY：進行中月份比「去年同日區間」（今天打了就到今天）——與年度同期口徑一致，
  // 不再拿部分月比去年整月（那會讓每月前三週天天亮假紅字）；其他月份維持整月對整月
  const monthYoyBase = lastYearSame(activeMonth, viewPeriod);
  const yoy = monthYoyBase
    ? round1(((revenueCmp - monthYoyBase) / monthYoyBase) * 100)
    : 0;
  // 今天打了數字時，旁邊多寫「到昨天 -12.7%」：白天才打到一半，看得出是今天拉低的。寫出來一樣就不多寫
  const yoyDone =
    _isRunningMonth(activeMonth) && todayHasData && !viewPeriod.uneven && doneCmp > 0 && doneLastYear > 0
      ? round1(((doneCmp - doneLastYear) / doneLastYear) * 100)
      : null;
  const yoyAside =
    yoyDone === null || !monthYoyBase || yoyDone.toFixed(1) === yoy.toFixed(1)
      ? ""
      : `${cmpUpTo} ${yoyDone >= 0 ? "+" : ""}${yoyDone.toFixed(1)}%`;
  // 本月狀況：跟年度用同一把尺＝做到「同期目標」的幾成。到了＝正常、差不到一成＝小幅落後、差一成以上＝需注意。
  // 從第 1 天就顯示、旁邊固定放同期比較（老闆 2026-09-02）。分界 2026-12-24 用 2025-04～2026-11
  // 第 5 天起共 529 天回測：原本少兩成才提醒，真的落後的月份只有 29% 的日子有提醒；少一成就提醒是 68%
  //（沒落後卻提醒的從 4% 變 14%，多半在月初）
  const monthPaceRaw = monthYoyBase
    ? (revenueCmp / (monthYoyBase * (1 + (Number(targetGrowthRate) || 0) / 100))) * 100
    : 0;
  const monthPaceRate =
    monthPaceRaw < 100 ? Math.min(99, Math.round(monthPaceRaw)) : Math.round(monthPaceRaw);
  const monthState =
    currentRevenue === 0 || !monthYoyBase
      ? null
      : monthPaceRate >= 100 || achieveRate >= 100
      ? { text: "✓ 正常", tone: "good" }
      : monthPaceRate >= 90
      ? { text: "小幅落後", tone: "warn" }
      : { text: "⚠ 需注意", tone: "bad" };
  // 當月營收大卡：落後時寫少在哪個通路；看不出是哪個通路，就寫差多少（目標比去年高時，比去年多也可能落後）
  const monthWhy = !["bad", "warn"].includes(monthState?.tone)
    ? ""
    : laggardText()
    ? `少在${laggardText()}`
    : monthState.tone === "bad"
    ? "比同期目標少一成以上"
    : "比同期目標少不到一成";
  // 照去年走勢，這個月現在該做到月目標的幾 %（月、年用同一種算法；去年沒有每日資料就沒有）
  const monthDuePct =
    monthYoyBase > 0 && currentTarget > 0
      ? Math.min(
          100,
          ((monthYoyBase * (1 + (Number(targetGrowthRate) || 0) / 100)) / currentTarget) * 100
        )
      : null;
  const yoyWord = viewPeriod.whole ? "同月" : "同期";
  const annualTarget = chartData.reduce((s, i) => s + i.target, 0);
  // 同期目標（僅已有實績月份的目標加總）→ 用來判斷 AHEAD / ON TRACK / BEHIND
  // 同期目標：過去月份計整月、進行中月份依時間進度折算——
  // 避免月初就被整月目標拖成 BEHIND 的假警報
  // 進行中月份的同期目標：優先用「去年同日區間 ×(1+成長率)」（季節加權），
  // 與年增、預估落點同一基期；去年無日資料才退回線性折算——否則前淡後旺的月份
  // 線性目標會高估，老闆明明追上去年同期、摘要第一行卻寫「落後」
  const ytdTarget = monthsWithActual.reduce((s, i) => {
    const p = periods[i.month];
    if (p.whole) return s + (i.target || 0);
    const sp = lastYearSame(i.month, p);
    if (sp > 0)
      return s + Math.round(sp * (1 + (Number(targetGrowthRate) || 0) / 100));
    return s + Math.round(((i.target || 0) * p.days.length) / p.dim);
  }, 0);
  // 取整數再判斷，標籤才會跟畫面的數字一致；差一點點就是還沒到，最多寫 99%，
  // 不然會一邊寫「超前」、一邊寫「比目標少」
  const paceRaw = ytdTarget ? (ytdCmp / ytdTarget) * 100 : 0;
  const paceRate = paceRaw < 100 ? Math.min(99, Math.round(paceRaw)) : Math.round(paceRaw);
  // 年度狀態：沒有目標、或一天完整的數字都還沒進來時，不判超前或落後
  const annualDuePct =
    ytdTarget > 0 && annualTarget > 0 && (ytdTarget < annualTarget || runningMonthTab)
      ? Math.min((ytdTarget / annualTarget) * 100, 100)
      : null;
  const paceState =
    ytd === 0
      ? { text: "還沒有資料", pill: "neutral", ph: "" }
      : ytdTarget <= 0
      ? { text: annualTarget > 0 ? "剛開始" : "沒有目標", pill: "neutral", ph: "" }
      : paceRate >= 100
      ? { text: "超前", pill: "good", ph: "good" }
      : paceRate >= 90
      ? { text: "小幅落後", pill: "warn", ph: "warn" }
      : { text: "落後", pill: "bad", ph: "bad" };
  // 年度預估：優先以「去年同期（到昨天）佔全年比重」加權，反映季節性
  // 且不受月初部分資料污染；去年無資料時退回月均（本月按進度折算）×12
  const fullLastYear = chartData.reduce((s, i) => s + (i.lastYear || 0), 0);
  // 新年度頭幾天只有一兩天的數字，拿去推全年會跳到上億或腰斬（4/1 只佔去年全年千分之一）：
  // 跟月底預估同一個門檻，滿 5 天才給
  const projectionReady =
    completedMonthsCount > 0 || runningCoreDays >= MONTH_PROJECTION_MIN_DAYS;
  const projectedAnnual = !projectionReady
    ? 0
    : ytdDoneLastYear > 0 && fullLastYear > 0
      ? Math.max(Math.round(ytdDone / (ytdDoneLastYear / fullLastYear)), ytd)
      : effectiveMonthsUsed > 0
      ? Math.max(Math.round((ytdDone / effectiveMonthsUsed) * 12), ytd)
      : 0;
  const annualRate = annualTarget ? (ytd / annualTarget) * 100 : 0;
  const gapToTarget = currentRevenue - currentTarget;

  // 年度配速：距年度目標還差多少、剩餘產能需要的月均（對照折算後月均）。
  // 剩餘產能 = 完整未開始的月份＋本月剩餘天數，不把進行中的月份當已用完；
  // 月均比較未含季節性，達標與否的判斷以季節加權的 projectedAnnual 為準
  const gapToAnnual = annualTarget - ytd;
  const fullRemainingMonths = runningMonthTab
    ? Math.max(12 - completedMonthsCount - 1, 0)
    : Math.max(12 - monthsWithActual.length, 0);
  const remainingCapacity = runningMonthTab
    ? fullRemainingMonths + runningRemainDays / (runningDim || 1)
    : fullRemainingMonths;
  const remainLabel =
    runningMonthTab && runningRemainDays > 0
      ? `${fullRemainingMonths} 個月＋本月 ${runningRemainDays} 天`
      : `${fullRemainingMonths} 個月`;
  const remainShort =
    runningMonthTab && runningRemainDays > 0
      ? `${fullRemainingMonths} 個月＋${runningRemainDays} 天`
      : `${fullRemainingMonths} 個月`;
  const needMonthly =
    remainingCapacity > 0
      ? Math.max(0, Math.ceil(gapToAnnual / remainingCapacity))
      : 0;
  // 會計年度最後一個月（3 月）進行中：「剩餘需月均」＝差額 ÷（剩餘天數/31），
  // 3/31 早上會算出三億多的「月均」還被複製進 LINE。這時改講「剩 N 天需日均」
  const lastFiscalMonth = !!runningMonthTab && fullRemainingMonths === 0;
  const needDailyAnnual =
    runningRemainDays > 0
      ? Math.max(0, Math.ceil(gapToAnnual / runningRemainDays))
      : 0;
  const avgMonthly =
    effectiveMonthsUsed > 0 ? Math.round(ytdDone / effectiveMonthsUsed) : 0;
  // 正在看還沒開始的年度：目標＝前一年度的營收，前一年度還沒過完就會繼續變
  const prevYearOpen =
    Number(activeYear) > (_today.getMonth() >= 3 ? _today.getFullYear() : _today.getFullYear() - 1);
  const noTargetText = prevYearOpen
    ? "前一年這個月還沒過完，目標還沒出來"
    : "去年這個月沒有資料，算不出目標";
  const usedSeasonalProjection = ytdDoneLastYear > 0 && fullLastYear > 0;
  // 沒有百分比可以給時要說的原因：去年真的沒資料，跟「今年的還沒進來」是兩回事
  const noCompareText = (lastYearFull, running) =>
    !(lastYearFull > 0)
      ? "去年沒有資料可以比"
      : running && todayHasData && _today.getDate() === 1
      ? "去年這天沒有營收可以比"
      : "數字還沒進來，先不比";
  // 12 個月都過完了：不能再說「預估」
  const yearDone =
    !runningMonthTab && remainingCapacity === 0 && periodOf("3月").missing.length === 0;
  // 年度進度講差多少錢：還在走＝跟現在該到的比，走完了＝跟目標比。
  // 不寫「少 6%」：旁邊就是 76.0% 跟 71.2%，相減是 4.8，會像算錯（2026-12-24）
  const paceDiff = Math.round(ytdCmp - ytdTarget);
  const paceBase = yearDone ? "年度目標" : "現在該到的";
  const paceGapText = paceDiff === 0 ? "剛好" : `${paceDiff < 0 ? "少" : "多"} ${money(Math.abs(paceDiff))}`;

  // 年度那塊最大的字：照目前走勢全年會比目標多還是少（還估不出來、或年度走完了就不用這個）
  const annualGap =
    projectionReady && !yearDone && annualTarget > 0 && ytd > 0 && ytdTarget > 0
      ? projectedAnnual - annualTarget
      : null;
  // 目標和預估並排，大字就是兩個相減；「離目標還差」跟「每個月還要做」放在一起
  const annualPair = annualGap !== null && gapToAnnual > 0;
  // 剩下的日子要比去年同一段多做幾成（每個月平均要多少看不出難不難，去年 2、3 月本來就少）
  const restLastYear = fullLastYear - ytdLastYear;
  const restNeedPct =
    ytdLastYear > 0 && restLastYear > 0 && gapToAnnual > 0
      ? (gapToAnnual / restLastYear - 1) * 100
      : null;
  // 接下來每個月各要做多少：去年同月 × 同一個倍數，淡季少、旺季多。
  // 平均分的話 2、3 月也叫人做 367 萬，去年各只有約 250 萬（2026-12-25 老闆點頭改）。
  // 這個月先當作會照月底預估收尾，剩下不夠的才分給後面幾個月：照著做完剛好到年度目標。
  // 不能當作這個月會補到目標——那樣一換月，後面幾個月會突然多十幾個百分點。
  // 月初還沒有月底預估時，這個月也列進去一起分；去年資料不齊就照舊寫平均
  const aheadMonths = chartData.filter((i) => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(activeYear, i.month);
    return (calendarYear - _today.getFullYear()) * 12 + calendarMonth - (_today.getMonth() + 1) > 0;
  });
  const runningRow = chartData.find((i) => i.month === runningMonthTab);
  const needGap = runningProjection
    ? gapToAnnual - (runningProjection - (runningRow?.actual || 0))
    : gapToAnnual;
  const needBase = runningProjection ? aheadMonths.reduce((t, i) => t + i.lastYear, 0) : restLastYear;
  const needTimes = needGap > 0 && needBase > 0 ? needGap / needBase : 0;
  const monthNeeds =
    needTimes > 0 &&
    aheadMonths.length > 0 &&
    aheadMonths.length === fullRemainingMonths &&
    aheadMonths.every((i) => i.lastYear > 0)
      ? [
          ...(runningRow && !runningProjection
            ? [{
                month: runningRow.month,
                need: runningRow.actual + (runningRow.lastYear - lastYearSame(runningRow.month, periods[runningRow.month] || periodOf(runningRow.month))) * needTimes,
              }]
            : []),
          ...aheadMonths.map((i) => ({ month: i.month, need: i.lastYear * needTimes })),
        ].map((i) => ({ month: i.month, wan: num(Math.round(i.need / 10000)) }))
      : null;
  const needPct = monthNeeds ? Math.round((needTimes - 1) * 100) : 0;
  const needPctText =
    needPct === 0 ? "跟去年一樣" : `比去年${needPct > 0 ? "多" : "少"} ${Math.abs(needPct)}%`;
  const needPctLine = `${needPct <= 0 ? "" : monthNeeds.length > 3 ? "每月要" : monthNeeds.length > 1 ? "都要" : "要"}${needPctText}`;
  const needNote = runningProjection
    ? `${runningMonthTab}照預估收尾的話，
${needPctLine}${needPct > 0 ? "" : " 就夠"}`
    : `${needPctLine}，
${needPct > 0 ? "才" : "就"}做得到年度目標`;
  // 手機「還差」那一列要寫明含這個月剩下的幾天，不然跟下面三個月加起來會像算錯
  const needRestDays = monthNeeds && runningProjection && monthNeeds.length <= 3 ? runningRemainDays : 0;
  const needLabel = monthNeeds?.length === 1 ? "接下來要做" : "接下來每個月要做";

  // ROAS／MER — 歸因規則（老闆定案）：
  //   網店 ROAS = 網店營收 ÷ (Google + Meta 廣告費)
  //   蝦皮 ROAS = 蝦皮營收 ÷ 蝦皮廣告費
  //   MOMO ROAS = MOMO營收 ÷ MOMO廣告費
  //   POS 與廣告無關，不做歸因；MER = 總營收 ÷ 總廣告費
  const roasStats = useMemo(() => {
    const spendOf = (k) => n(monthData.adSpend?.[k]);
    const adChannels = monthData.adChannels || [];
    const totalSpend = adChannels.reduce((s, k) => s + spendOf(k), 0);
    // 依 AD_ATTRIBUTION 歸因表把廣告費彙整到營收通路；表上查無但有同名營收通路者
    // 歸自己，其餘列入「未歸因」提醒——之後新增渠道不會被靜默漏算
    const spendByRevenue = {};
    let unattributed = 0;
    adChannels.forEach((k) => {
      const spend = spendOf(k);
      if (!spend) return;
      const target =
        AD_ATTRIBUTION[k] || (currentChannels.includes(k) ? k : null);
      if (target)
        spendByRevenue[target] = (spendByRevenue[target] || 0) + spend;
      else unattributed += spend;
    });
    const ratio = (rev, sp) => (sp > 0 ? rev / sp : null);
    const channelRoas = Object.fromEntries(
      Object.entries(spendByRevenue).map(([rev, sp]) => [
        rev,
        ratio(ratioTotals[rev] || 0, sp),
      ])
    );
    const rev = ratioTotals.total;
    return {
      totalSpend,
      mer: ratio(rev, totalSpend),
      web: channelRoas.web ?? null,
      shopee: channelRoas.shopee ?? null,
      channelRoas,
      unattributed,
      adPct: rev > 0 && totalSpend > 0 ? (totalSpend / rev) * 100 : null,
    };
  }, [
    monthData.adSpend,
    monthData.adChannels,
    ratioTotals,
    currentChannels,
  ]);

  const roasFmt = (v) => (v === null ? "—" : v.toFixed(1) + "x");

  // 廣告費跟去年同月比。進行中的月份只花到昨天，拿「平均一天花多少」比才公平；
  // 去年那個月沒有廣告費、或這個月才過幾天，就不寫
  const adYoy = useMemo(() => {
    const prevKey = String(Number(activeYear) - 1);
    const prevSpend = allYears[prevKey]?.[activeMonth]?.adSpend || {};
    const prevDays = getDaysInMonth(prevKey, activeMonth);
    const days = ratioCutoffDay == null ? daysInMonth : ratioCutoffDay;
    const sum = (spend, channel) =>
      Object.keys(spend || {}).reduce(
        (t, k) => t + (!channel || AD_ATTRIBUTION[k] === channel ? n(spend[k]) : 0),
        0
      );
    const pct = (channel) => {
      const now = sum(monthData.adSpend, channel) / days;
      const then = sum(prevSpend, channel) / prevDays;
      return now > 0 && then > 0 ? (now / then - 1) * 100 : null;
    };
    const ready = days >= (ratioCutoffDay == null ? 1 : MONTH_PROJECTION_MIN_DAYS);
    const prevTotal = sum(prevSpend);
    return {
      total: ready ? pct() : null,
      web: ready ? pct("web") : null,
      shopee: ready ? pct("shopee") : null,
      share:
        prevTotal > 0 && currentChart.lastYear > 0
          ? (prevTotal / currentChart.lastYear) * 100
          : null,
    };
  }, [allYears, activeYear, activeMonth, monthData.adSpend, ratioCutoffDay, daysInMonth, currentChart.lastYear]);
  // 廣告費少很多、營收也少的月份，直接用一句話寫出來（綠色 ROAS 只代表花得划算，不代表賣得多）
  // 這塊標題寫「都算到昨天」，營收比去年也只比到昨天，跟廣告費同一段日子
  const costYoY = (key) =>
    channelYoY(key, totals[key] || 0, _isRunningMonth(activeMonth) ? runningPeriod : viewPeriod);
  const adStory = (() => {
    if (adYoy.total === null || adYoy.total > -30) return "";
    const fell = ["web", "shopee"].filter((k) => {
      const v = costYoY(k);
      return typeof v === "number" && v <= -10;
    });
    return fell.length
      ? `廣告費比去年少 ${Math.abs(adYoy.total).toFixed(0)}%，${fell.map(labelOf).join("、")}的營收也比去年少`
      : "";
  })();
  // ROAS 格子裡的兩行：廣告費、營收各比去年多少
  const roasVsLastYear = (channel) => {
    const rev = costYoY(channel);
    if (adYoy[channel] === null || typeof rev !== "number") return null;
    return (
      <div className="roas-vs">
        <div>廣告比去年 {adYoyText(adYoy[channel])}</div>
        <div>
          營收比去年 <b className={rev >= 0 ? "up" : "down"}>{rev > 0 ? "+" : ""}{rev}%</b>
        </div>
      </div>
    );
  };
  const adYoyText = (v) => (v === null ? "" : `${v >= 0 ? "+" : ""}${v.toFixed(0)}%`);

  // 達標配速：本月剩幾天、每天要做多少才能達標
  const paceInfo = useMemo(() => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      activeMonth
    );
    const today = new Date();
    const ty = today.getFullYear();
    const tm = today.getMonth() + 1;
    const isCurrent = ty === calendarYear && tm === calendarMonth;
    const isPast =
      calendarYear < ty || (calendarYear === ty && calendarMonth < tm);
    const hasTarget = currentTarget > 0;
    if (!isCurrent)
      return { status: isPast ? "past" : "future", hasTarget };
    // 剩幾天、時間過幾成是日曆上的事：更新還沒進來也不會多出一天（2026-12-22）
    const remaining = Math.max(daysInMonth - calElapsed, 1);
    const needDaily = Math.max(
      0,
      Math.ceil((currentTarget - currentRevenue) / remaining)
    );
    return {
      status: "current",
      hasTarget,
      remaining,
      needDaily,
      timePct: (calElapsed / daysInMonth) * 100,
    };
  }, [
    activeYear,
    activeMonth,
    daysInMonth,
    currentTarget,
    currentRevenue,
    calElapsed,
  ]);
  const daysInTitle = isDense && !!currentDailyAvg && paceInfo.status === "current" && paceInfo.hasTarget && paceInfo.needDaily > 0;

  // 自動生成的戰情摘要：年度 → 本月，一鍵複製直接貼 LINE 回報，不用自己抄數字。
  // 一行只講一件事，用平常講話的寫法（2026-12-25 老闆點頭改）；年度、本月中間空一行
  const moreLess = (v) => `${v < 0 ? "少" : "多"} ${money(Math.abs(v))}`;
  // 累計算到哪一天：沒過完的月份寫日期（今天打了就到今天），過完的寫到哪個月
  const briefFrom = monthsWithActual[0]?.month;
  const briefTo = runningHasActual
    ? `${runningMonthTab.replace("月", "")}/${todayHasData ? _today.getDate() : cmpLast || _today.getDate()}`
    : monthsWithActual[monthsWithActual.length - 1]?.month;
  const briefSpan = yearDone
    ? "全年"
    : briefFrom === briefTo
    ? briefTo
    : runningHasActual && briefFrom === runningMonthTab
    ? `到 ${briefTo} `
    : `${briefFrom}到${runningHasActual ? ` ${briefTo} ` : briefTo}`;
  // 成長率 0：目標＝去年，「比去年少多少」跟「比現在該到的少多少」是同一個數字，寫一行就好
  const briefSame = ytdLastYear > 0 && Math.round(ytdLastYear) === Math.round(ytdTarget);
  const briefVs = yearDone ? "比去年" : "比去年同期";
  const briefYoy = `${ytdYoY >= 0 ? "+" : ""}${ytdYoY.toFixed(1)}%`;
  const execBrief =
    ytd === 0
      ? `【${activeYear} 年度戰情摘要】\n還沒有營收資料`
      : [
          [
            `【${activeYear} 年度戰情摘要】`,
            `${briefSpan}做了 ${money(ytd)}`,
            annualTarget > 0 && `達成年度目標 ${annualRate.toFixed(1)}%${ytdTarget > 0 ? `，${paceState.text}` : ""}`,
            ytdLastYear > 0 &&
              (briefSame
                ? `${briefVs}${paceDiff === 0 ? "一樣" : moreLess(paceDiff)}（${briefYoy}）`
                : `${briefVs} ${briefYoy}`),
            ytdTarget > 0 && !briefSame && `比${paceBase}${paceGapText}`,
            !yearDone &&
              (projectionReady
                ? `預估全年 ${money(projectedAnnual)}（${usedSeasonalProjection ? "照去年走勢" : "照目前平均"}）`
                : `滿 ${MONTH_PROJECTION_MIN_DAYS} 天後才會預估全年`),
            !yearDone && projectionReady && annualTarget > 0 && `比年度目標${moreLess(projectedAnnual - annualTarget)}`,
            remainingCapacity > 0 &&
              ((lastFiscalMonth ? needDailyAnnual : needMonthly) <= 0
                ? "年度目標已經達到"
                : lastFiscalMonth
                ? `剩 ${runningRemainDays} 天，每天要 ${money(needDailyAnnual)} 才到年度目標`
                : !monthNeeds
                ? `剩下每月要 ${money(needMonthly)}`
                : needPct <= 0
                ? `${needLabel.replace("要做", "").replace("每個月", "每月")}${needPctText}就夠`.replace("%就", "% 就")
                : `${needLabel.replace("做", "").replace("每個月", "每月")}${needPctText}`),
          ],
          paceInfo.status === "future" && currentRevenue === 0
            ? [`【${activeMonth}】還沒開始${currentTarget > 0 ? `，目標 ${money(currentTarget)}` : ""}`]
            : [
                `【${activeMonth}】${
                  paceInfo.status !== "past" ? "做了" : !pastGapText ? "整個月" : pastGapText.startsWith("到 ") ? `${pastGapText}做了` : "做了"
                } ${money(currentRevenue)}${currentTarget > 0 ? `，達成 ${achieveRate.toFixed(1)}%` : ""}`,
                paceInfo.status === "past" && pastGapText && !pastGapText.startsWith("到 ") && pastGapText,
                monthProjection &&
                  currentTarget > 0 &&
                  `月底預估 ${money(monthProjection)}，目標的 ${((monthProjection / currentTarget) * 100).toFixed(0)}%`,
                paceInfo.status === "current" &&
                  paceInfo.hasTarget &&
                  (paceInfo.needDaily > 0 ? `剩 ${paceInfo.remaining} 天，每天要 ${money(paceInfo.needDaily)}` : "本月已達標"),
                paceInfo.status === "current" &&
                  paceInfo.hasTarget &&
                  paceInfo.needDaily > 0 &&
                  currentDailyAvg &&
                  `${avgWord} ${money(currentDailyAvg)}`,
              ],
        ]
          .map((lines) => lines.filter(Boolean).join("\n"))
          .join("\n\n");
  // 畫面上年度、本月分兩塊；複製出去的是同一段字
  const briefBlocks = execBrief.split("\n\n").map((t) => <span key={t}>{t}</span>);

  const copyBrief = async () => {
    // 防線：全通路已自動餵數，唯一風險是排程沒跑（數字停在更早的日子）——
    // 餵數逾時就先確認再複製，避免低報數字直接進 LINE
    const warns = [];
    const fr = feedFreshness(feedAt, feedAtShopee, feedDataTo, feedDataToShopee);
    if (fr?.stale) warns.push(`${fr.which}的數字停在 ${fr.label}，還沒更新`);
    else if (fr?.lagging)
      warns.push(`數字只到 ${fr.label}，今天早上的還沒進來`);
    [
      ["網店/POS", feedAt],
      ["蝦皮", feedAtShopee],
    ].forEach(([name, ts]) => {
      if (!ts) warns.push(`${name}沒有自動更新的紀錄`);
    });
    if (
      warns.length &&
      !window.confirm(`⚠ ${warns.join("；")}。摘要的數字會偏低，還是要複製嗎？`)
    )
      return;
    try {
      await navigator.clipboard.writeText(execBrief);
      setBriefCopied(true);
      setTimeout(() => setBriefCopied(false), 2000);
    } catch (err) {
      console.error(err);
      window.alert("複製失敗，請用滑鼠選取摘要文字再複製。");
    }
  };

  // 搜尋改為「包含」比對：輸入 1 會列出 1、10~19、21、31
  const filteredRows = useMemo(() => {
    const validRows = monthData.rows.filter(
      (r) =>
        r.day <= daysInMonth && r.day >= effRangeStart && r.day <= effRangeEnd
    );
    const q = search.trim().replace(/[^0-9]/g, "");
    if (!q) return validRows;
    return validRows.filter((r) => String(r.day).includes(q));
  }, [monthData.rows, search, daysInMonth, effRangeStart, effRangeEnd]);

  // 區間彙總（各通路）與比對：同區間 vs 去年同月、vs 上一個月
  const rangeTotals = useMemo(() => {
    const base = Object.fromEntries(currentChannels.map((k) => [k, 0]));
    monthData.rows
      .filter((r) => r.day >= effRangeStart && r.day <= effRangeEnd)
      .forEach((r) => {
        currentChannels.forEach((k) => {
          base[k] += n(r[k]);
        });
      });
    return { ...base, total: currentChannels.reduce((s, k) => s + base[k], 0) };
  }, [monthData.rows, currentChannels, effRangeStart, effRangeEnd]);

  // 區間比較一律照「選取的區間」算：選 1-15 就比去年 1-15。
  // ⚠ 2026-09-04 教訓：曾把對照窗口自動砍到「有資料的最後一天」，結果選 1-15 卻顯示
  // 「去年同期(1-4日)」＝ UI 偷改老闆的選擇，看起來像卡住。數字不動手腳，
  // 改成在進行中月份選到「還沒有資料的天數」時掛一片提醒 chip，讓偏低的年增有解釋。
  // 今天打了數字就連今天一起比；還沒打的時候只比到昨天，旁邊寫明「比較不含今天」
  //（跟最上面的「比去年同期」同一把尺，2026-12-27 老闆）。選到今天以後、或整個月，照舊整段比
  const rangeTodayOnly = !!todayDay && effRangeStart === todayDay && effRangeEnd === todayDay;
  const rangeSkipToday = !!todayDay && effRangeEnd === todayDay && !todayHasData && !rangeTodayOnly;
  const rangeCmpEnd = rangeSkipToday ? todayDay - 1 : effRangeEnd;
  const lastDataDay = viewPeriod.whole ? effRangeEnd : viewLastDay;
  // 區間裡完全沒有數字的日子（還沒到的、該進來卻還沒進來的），跟只進來一部分的日子
  const inRange = (d) => d >= effRangeStart && d <= effRangeEnd;
  const rangeEmptyCount = viewPeriod.whole
    ? 0
    : rangeCmpEnd - effRangeStart + 1 - viewPeriod.days.filter((d) => inRange(d) && d <= rangeCmpEnd).length;
  const rangeUneven = viewMissing.filter((d) => inRange(d) && !viewPeriod.both.includes(d));
  const rangeGaps = viewPeriod.both.filter((d) => inRange(d) && d < lastDataDay);
  const rangeIncomplete = rangeEmptyCount > 0 || rangeUneven.length > 0;
  // 平日／假日平均不把今天算進去（今天還沒過完），今天有數字時要寫出來，不然天數加起來會少一天
  const rangeHasToday = todayHasData && !!todayDay && inRange(todayDay);
  const rangeNote =
    lastDataDay === 0
      ? "這個月的數字還沒進來"
      : [
          rangeCmpEnd > lastDataDay
            ? lastDataDay === todayDay
              ? `今天才 ${lastDataDay} 日`
              : `數字只到 ${lastDataDay} 日`
            : "",
          rangeGaps.length ? `${dayListText(rangeGaps)}還沒進來` : "",
          rangeUneven.length
            ? `${dayListText(rangeUneven)}${
                viewPeriod.gapName ? `${viewPeriod.gapName}還沒進來` : "還沒齊"
              }`
            : "",
        ]
          .filter(Boolean)
          .join("，");

  const rangeStats = useMemo(() => {
    const prevYearKey = String(Number(activeYear) - 1);
    const lastYearState = allYears[prevYearKey]?.[activeMonth];
    const lastYear = lastYearState
      ? sumMonthRange(
          lastYearState,
          effRangeStart,
          Math.min(rangeCmpEnd, getDaysInMonth(prevYearKey, activeMonth))
        )
      : // 2023 年度只留了每月總額：看整個月就用總額比，看某幾天就說沒有每日資料
      effRangeStart === 1 && rangeCmpEnd >= daysInMonth
      ? currentChart.lastYear || null
      : null;
    const idx = MONTH_TABS.indexOf(activeMonth);
    const prevMonthTab = idx === 0 ? MONTH_TABS[11] : MONTH_TABS[idx - 1];
    const prevMonthYear =
      idx === 0 ? String(Number(activeYear) - 1) : activeYear;
    const prevMonthState = allYears[prevMonthYear]?.[prevMonthTab];
    const prevMonth = prevMonthState
      ? sumMonthRange(
          prevMonthState,
          effRangeStart,
          Math.min(rangeCmpEnd, getDaysInMonth(prevMonthYear, prevMonthTab))
        )
      : 0;
    // 選到整個月時，去年、上個月也是拿整個月在比：名字要寫「整月」，不能跟大卡的「同期」同名
    const fromFirst = effRangeStart === 1;
    const lastYearWhole =
      fromFirst && rangeCmpEnd >= daysInMonth && rangeCmpEnd >= getDaysInMonth(prevYearKey, activeMonth);
    const prevWhole =
      fromFirst && rangeCmpEnd >= daysInMonth && rangeCmpEnd >= getDaysInMonth(prevMonthYear, prevMonthTab);
    return { lastYear, prevMonth, prevMonthTab, lastYearWhole, prevWhole };
  }, [allYears, activeYear, activeMonth, effRangeStart, rangeCmpEnd, daysInMonth, currentChart.lastYear]);

  // 區間裡一天都還沒發生（2026-11-13）：還沒開始的月份、每月 1 號早上資料還沒進來、
  // 或進行中月份選到的全是未來的天數。合計一定是 0，照算會顯示「去年同期 -100.0%」
  // 「上月同區間 -100.0%」，看起來像業績歸零——這種時候不算百分比，顯示「—」。
  // 已經過完的日子真的做 0 元，照舊顯示 -100%（那是事實）
  const _activeCal = getCalendarYearMonth(activeYear, activeMonth);
  const _activeIsFuture =
    _activeCal.calendarYear > _today.getFullYear() ||
    (_activeCal.calendarYear === _today.getFullYear() &&
      _activeCal.calendarMonth > _today.getMonth() + 1);
  const rangeNotStarted =
    (_activeIsFuture && rangeTotals.total === 0) ||
    rangeEmptyCount === rangeCmpEnd - effRangeStart + 1;
  const rangeYoY =
    !rangeNotStarted && rangeStats.lastYear > 0
      ? round1(((rangeTotals.total - rangeStats.lastYear) / rangeStats.lastYear) * 100)
      : null;
  const rangeMoM =
    !rangeNotStarted && rangeStats.prevMonth > 0
      ? round1(((rangeTotals.total - rangeStats.prevMonth) / rangeStats.prevMonth) * 100)
      : null;

  // 表格底部總計：全月時顯示月總計，選了區間就顯示區間總計
  const displayTotals = isFullRange ? totals : rangeTotals;

  // 欄名下面那行：自動的寫數字到哪一天（今天是自己先打的，不算）；手打的寫最近一次有賣是哪一天
  const lastFilledDay = useMemo(() => {
    const out = {};
    monthData.rows.forEach((r) => {
      if (r.day > daysInMonth) return;
      monthData.dynamicChannels.forEach((k) => {
        if (n(r[k]) !== 0) out[k] = Math.max(out[k] || 0, r.day);
      });
      FIXED_CHANNELS.forEach(({ key }) => {
        if (r.day !== todayDay && String(r[key] ?? "").trim() !== "") out[key] = Math.max(out[key] || 0, r.day);
      });
    });
    return out;
  }, [monthData.rows, monthData.dynamicChannels, daysInMonth, todayDay]);

  // 這些平台沒賣的日子是空白，看不出是沒賣還是還沒抓：直接用程式回報的「資料到哪一天」。
  // 沒列在裡面＝這個月不是自動的（或還沒抓過）；late＝落後網店、蝦皮（半夜到 07:30 大家都還沒更新，不算）
  const othersCover = Math.min(feedCoverDay(feedDataTo, feedDataToShopee, activeYear, activeMonth) ?? 0, daysInMonth);
  const laterInfo = {};
  LATER_KEYS.forEach((k) => {
    if (!autoKeys.includes(k) || !laterDataTo(laterFeeds, k)) return;
    const cover = Math.min(laterCoverOf(laterFeeds, k, activeYear, activeMonth), daysInMonth);
    laterInfo[k] = { cover, late: cover < othersCover };
  });
  const lateKeys = LATER_KEYS.filter((k) => laterInfo[k]?.late);
  const isMissing = (row, k) =>
    !!laterInfo[k]?.late && row.day > laterInfo[k].cover && row.day <= othersCover && n(row[k]) === 0;
  const lateNames = lateKeys.map(labelOf).join("、");
  const lateCovers = [...new Set(lateKeys.map((k) => laterInfo[k].cover))];
  const lateText = lateCovers.length > 1 ? "還沒抓齊" : lateCovers[0] ? `只到 ${lateCovers[0]}日` : "還沒抓到";
  // 哪幾個通路是自動的：後面接中文時，英文名字後面空一格
  const autoNames = () =>
    ["POS", "網店", "蝦皮", ...LATER_KEYS.map(labelOf)].join("、").replace(/([A-Za-z])$/, "$1 ");

  // 每一欄「最長的那個數字」有幾個字（含千分位）。輸入框寬度是 100%，表格一擠就會被壓到
  // 比數字還窄、尾數被切掉（實測 768px 時 11,580 顯示成 11,58；1281–1296px 的桌機也有 6 格）。
  // 這個字數經 CSS 變數 --min-ch 變成該欄輸入框的最小寬度：只有真的放不下的那幾欄會被撐開，
  // 數字短的欄位不受影響（統一給一個固定下限會讓 1366px 筆電平白多出橫向捲動）。
  const cellMinCh = useMemo(() => {
    const out = {};
    for (const k of currentChannels) {
      let longest = 0;
      for (const r of monthData.rows) {
        const s = String(r[k] ?? "");
        if (s !== "") longest = Math.max(longest, num(s).length, s.length);
      }
      out[k] = longest;
    }
    return out;
  }, [monthData.rows, currentChannels]);

  // 平假日分析：週六日「加上國定假日」都算假日，分別統計日均（只計有營收的天）
  const dayTypeStats = useMemo(() => {
    let wdSum = 0,
      wdDays = 0,
      weSum = 0,
      weDays = 0;
    monthData.rows
      .filter((r) => r.day >= effRangeStart && r.day <= effRangeEnd)
      .forEach((r) => {
        const total = rowTotal(r, currentChannels);
        if (total <= 0) return;
        // 今天還沒過完，半天的數字不能當一整天去平均（跟異常標記同一個道理）
        if (runningDayOf(activeYear, activeMonth) === Number(r.day)) return;
        // 只進來一部分的日子（例如只有蝦皮）也不能當一整天
        if (viewMissing.includes(Number(r.day))) return;
        if (dayInfo[r.day]?.isOff) {
          weSum += total;
          weDays++;
        } else {
          wdSum += total;
          wdDays++;
        }
      });
    const avgWeekday = wdDays ? Math.round(wdSum / wdDays) : 0;
    const avgWeekend = weDays ? Math.round(weSum / weDays) : 0;
    const diffPct =
      avgWeekday > 0 && avgWeekend > 0
        ? Math.round(((avgWeekend - avgWeekday) / avgWeekday) * 100) || 0
        : null;
    return { avgWeekday, avgWeekend, wdDays, weDays, diffPct };
  }, [monthData.rows, currentChannels, effRangeStart, effRangeEnd, dayInfo, activeYear, activeMonth, todayKey, viewMissingKey]);

  // 異常偵測 — 平日/假日（含國定假日）分開比較基準，
  // 避免正常的週末或連假高峰被誤標「異常高」；
  // 「無營收」只標記已過去的日期，未來日期不視為異常
  const [anomalyFlags, anomalyTexts] = useMemo(() => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      activeMonth
    );
    const today = new Date();
    const monthStart = new Date(calendarYear, calendarMonth - 1, 1);
    const isCurrentMonth =
      today.getFullYear() === calendarYear &&
      today.getMonth() === calendarMonth - 1;
    const lastFlaggableDay =
      monthStart > today ? 0 : isCurrentMonth ? today.getDate() - 1 : daysInMonth;
    // 進行中月份的「今天」那列是老闆手 key 到一半的進度（拍板 #3），不是完整的一天：
    // 不可拿來打「異常低／異常高」，也不可拉低其他天的比較基準（14 個早上有 3 個被誤標）。
    // 更新還沒寫到的日子只是「還沒進來」，不是「無營收」或「異常低」，同樣整天不看
    const dailyTotals = monthData.rows
      .filter(
        (r) =>
          r.day <= daysInMonth &&
          !(isCurrentMonth && Number(r.day) >= today.getDate()) &&
          !viewMissing.includes(Number(r.day))
      )
      .map((row) => ({
        day: row.day,
        isOff: !!dayInfo[row.day]?.isOff,
        total: rowTotal(row, currentChannels),
      }));
    const withRevenue = dailyTotals.filter((d) => d.total > 0);
    if (withRevenue.length < 3) return [{}, {}];
    const avgOf = (list) =>
      list.length ? list.reduce((s, d) => s + d.total, 0) / list.length : 0;
    const avgAll = avgOf(withRevenue);
    const weekdayDays = withRevenue.filter((d) => !d.isOff);
    const offDays = withRevenue.filter((d) => d.isOff);
    // 同類型有資料的天數太少時，退回全月平均當基準
    const avgWeekday = weekdayDays.length >= 3 ? avgOf(weekdayDays) : avgAll;
    const avgOffday = offDays.length >= 3 ? avgOf(offDays) : avgAll;
    const flags = {};
    const texts = {};
    dailyTotals.forEach((d) => {
      const base = d.isOff ? avgOffday : avgWeekday;
      const who = (d.isOff ? offDays : weekdayDays).length >= 3 ? (d.isOff ? "假日" : "平日") : "平均";
      if (
        d.total === 0 &&
        d.day <= lastFlaggableDay &&
        withRevenue.length > 5
      ) {
        flags[d.day] = "zero";
      } else if (d.total > base * 2.2) {
        flags[d.day] = "spike";
        texts[d.day] = `▲ ${who} ${(d.total / base).toFixed(1)}倍`;
      } else if (d.total > 0 && d.total < base * 0.3) {
        flags[d.day] = "low";
        texts[d.day] = `▼ ${who} ${Math.max(1, Math.round((d.total / base) * 10))}成`;
      }
    });
    return [flags, texts];
  }, [
    monthData.rows,
    daysInMonth,
    currentChannels,
    activeYear,
    activeMonth,
    dayInfo,
    viewMissingKey,
    todayKey,
  ]);

  // 月份頁籤資料指示點：該月任一儲存格有值就亮

  // 聚焦顯示原始數字並全選；失焦回千分位顯示。
  // 同時開啟新的「編輯階段」：復原(Ctrl+Z)以一次聚焦到失焦為一步
  const handleCellFocus = (e, id) => {
    editSessionRef.current += 1;
    setFocusedInput(id);
    const el = e.target;
    requestAnimationFrame(() => el.select());
  };

  const handleCellBlur = () => {
    imeRef.current = null;
    setFocusedInput(null);
    setCellDraft(null);
  };

  // imeRef：這一格剛擋掉過「沒有數字」的輸入，之後還混著注音／字母的輸入一律再全選，
  // 直到真的打進數字為止（組字結束時瀏覽器會把注音補到舊數字後面，再打就變 7601580）
  const imeRef = useRef(null);
  const typeCell = (id, commit) => (e) => {
    const el = e.target;
    const raw = el.value.normalize("NFKC");
    const typed = cleanTyped(raw);
    if (typed === null || (imeRef.current === id && /[^0-9.,\s]/.test(raw))) {
      imeRef.current = id;
      requestAnimationFrame(() => {
        if (document.activeElement === el) el.select();
      });
      return;
    }
    imeRef.current = null;
    setCellDraft(hydratedRef.current && typed.includes(".") ? { id, text: typed } : null);
    commit(typed);
  };
  // 廣告費、單數格的貼上：跟每日表格同一套規則（1,860.50 → 1861），只取第一格
  const pasteOne = (commit) => (e) => {
    e.preventDefault();
    const text = (e.clipboardData?.getData("text") ?? "").trim();
    const v = parsePastedNumber(text.split(/[\n\t]/)[0]);
    if (v === null) return;
    setCellDraft(null);
    commit(v);
  };

  const displayCell = (raw, id) => {
    if (focusedInput === id && cellDraft?.id === id) return cellDraft.text;
    const s = String(raw ?? "");
    if (focusedInput === id || s === "") return s;
    return num(s);
  };

  const handleCellKeyDown = (e) => {
    if (e.key !== "Tab" && e.key !== "Enter") return;
    const table = tableRef.current;
    if (!table) return;

    if (e.key === "Enter") {
      // Enter → 下一天的同一通路。以 data 屬性定位而非扁平索引：
      // 不受欄位數變動影響，篩選中也維持「往下一天」的語意（跳過被隱藏的日期）
      const day = Number(e.target.dataset.day);
      const ch = e.target.dataset.ch;
      if (!day || !ch) return;
      for (let d = day + 1; d <= daysInMonth; d++) {
        const next = table.querySelector(
          `tbody .cell-input[data-day="${d}"][data-ch="${CSS.escape(ch)}"]`
        );
        if (next) {
          e.preventDefault();
          next.focus();
          return;
        }
      }
      return;
    }

    // Tab：沿 DOM 順序左右移動；到表格邊界時不攔截，讓瀏覽器自然移出
    const inputs = Array.from(table.querySelectorAll("tbody .cell-input"));
    const idx = inputs.indexOf(e.target);
    if (idx === -1) return;
    const target = e.shiftKey ? idx - 1 : idx + 1;
    if (target >= 0 && target < inputs.length) {
      e.preventDefault();
      inputs[target].focus();
    }
  };

  // Excel 多格貼上：換行 = 往下天數、Tab = 往右通路；
  // 空白格略過不覆寫，超出當月天數或通路數的部分自動丟棄
  const handleCellPaste = (day, startKey) => (e) => {
    // 這一格剛打過小數時畫面顯示的是草稿：不清掉，貼上的數字看不到，接著打還會把它蓋掉
    setCellDraft(null);
    const text = e.clipboardData?.getData("text") ?? "";
    // 只去掉結尾一個換行（Excel 複製必帶），不可整段 trim：範圍開頭的空白格
    // （\r\n、\t）是「往下／往右位移」的一部分，trim 掉數字就落到錯的日子或通路
    const body = text.replace(/\r/g, "").replace(/\n$/, "");
    if (!/[\n\t]/.test(body)) {
      // 單一數值也走 parsePastedNumber：預設貼上會被 setRowValue 刪掉小數點與 E+，
      // 「1.5E+04」變 1504、「1234.6」變 12346（2026-09-23 稽核 MED）
      e.preventDefault();
      const v = parsePastedNumber(body);
      if (v !== null) setRowValue(day, startKey, v);
      return;
    }
    e.preventDefault();
    const lines = body.split("\n");
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    if (!lines.length) return;
    const startCol = currentChannels.indexOf(startKey);
    if (startCol === -1) return;
    // 整塊貼上是一天接一天往下寫：搜尋中或只看某幾天時，會寫到畫面上看不見的日期，
    // 先把整段都顯示出來
    if (lines.length > 1) showAllDaysFor(day, Math.min(day + lines.length - 1, daysInMonth));
    // 多格貼上若覆蓋到自動欄位（web/pos），同樣要出提醒（單格輸入已有）
    const maxCols = Math.max(...lines.map((l) => l.split("\t").length));
    const touched = currentChannels.slice(startCol, startCol + maxCols);
    const touchedAuto = touched.filter((k) => autoKeys.includes(k));
    if (touchedAuto.length)
      noteAutoEdit(touchedAuto, Math.min(day + lines.length - 1, daysInMonth));
    updateActiveMonth((prev) => ({
      ...prev,
      rows: prev.rows.map((r) => {
        const li = r.day - day;
        if (li < 0 || li >= lines.length || r.day > daysInMonth) return r;
        const next = { ...r };
        lines[li].split("\t").forEach((cell, ci) => {
          const ch = currentChannels[startCol + ci];
          if (!ch) return;
          const v = parsePastedNumber(cell);
          if (v !== null) next[ch] = v;
        });
        return next;
      }),
    }));
  };

  // 每日表格的可視高度剛好裝整數列：一打開、換月份時，表頭下面第一列不會被切掉一半（2026-12-24 老闆點頭）。
  // 高度上限照舊寫在樣式表，這裡只往下收不到一列；每一列一樣高才成立。
  // 列高或天數變了（換月份、視窗拖到另一台螢幕）就重新對齊到同一天；只是打字不會動到捲動
  useEffect(() => {
    const table = tableRef.current;
    const scroller = table?.parentElement;
    if (!scroller) return;
    // 上一次的樣子：列高、天數、最上面是第幾列、是不是捲到底（預設看 1 號到今天，捲到底＝今天）。
    // 視窗一變，瀏覽器會先把捲動量夾掉才輪到這裡，所以要自己記
    const last = { row: 0, count: 0, first: 0, end: false };
    const remember = () => {
      const max = scroller.scrollHeight - scroller.clientHeight;
      last.first = last.row ? scroller.scrollTop / last.row : 0;
      last.end = max > 1 && scroller.scrollTop >= max - Math.max(1, last.row / 4);
    };
    const fit = () => {
      const rows = table.tBodies[0]?.rows;
      const at = scroller.scrollTop;
      scroller.style.maxHeight = "";
      if (!rows?.length || scroller.scrollHeight - scroller.clientHeight <= 1) {
        remember();
        return;
      }
      const body =
        rows[rows.length - 1].getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top;
      const fixed = table.getBoundingClientRect().height - body; // 表頭＋總計
      const row = body / rows.length;
      const spare = scroller.clientHeight - fixed;
      if (spare > row) scroller.style.maxHeight = `${scroller.offsetHeight - (spare % row)}px`;
      const sameDays = rows.length === last.count;
      if (sameDays && last.end) scroller.scrollTop = scroller.scrollHeight;
      else if (last.count && (!sameDays || Math.abs(row - last.row) > 0.01))
        scroller.scrollTop = Math.round(last.first) * row;
      else scroller.scrollTop = at;
      last.row = row;
      last.count = rows.length;
      remember();
    };
    fit();
    window.addEventListener("resize", fit);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    ro?.observe(table);
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", remember);
      window.removeEventListener("resize", fit);
      ro?.disconnect();
    };
  }, [isPhone]);

  // 檢視當月時自動捲到今天附近
  useEffect(() => {
    if (!todayDay) return;
    const timer = setTimeout(() => {
      const table = tableRef.current;
      const scroller = table?.parentElement;
      const rowEl = table?.querySelector('tr[data-today="true"]');
      if (scroller && rowEl) {
        // 停在整列：捲動量取列高的整數倍
        const row = rowEl.getBoundingClientRect().height;
        const want = Math.max(0, rowEl.offsetTop - scroller.clientHeight / 2);
        scroller.scrollTop = row ? Math.floor(want / row) * row : want;
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [todayDay, activeYear, activeMonth]);

  // 匯出當月每日表格為 CSV（含 BOM，Excel 直接開不亂碼）
  const exportCsv = () => {
    const { calendarYear, calendarMonth } = getCalendarYearMonth(
      activeYear,
      activeMonth
    );
    const header = ["日期", "星期", ...currentChannels.map(labelOf), "小計"];
    const lines = [header.join(",")];
    monthData.rows
      .filter((r) => r.day <= daysInMonth)
      .forEach((r) => {
        const info = dayInfo[r.day] || {};
        const subtotal = rowTotal(r, currentChannels);
        lines.push(
          [
            `${calendarYear}/${calendarMonth}/${r.day}`,
            WEEKDAY_NAMES[info.wd] +
              (info.holiday ? `(${info.holiday})` : ""),
            ...currentChannels.map((k) => n(r[k])),
            subtotal,
          ].join(",")
        );
      });
    lines.push(
      ["月總計", "", ...currentChannels.map((k) => totals[k]), totals.total].join(
        ","
      )
    );
    downloadFile(
      "﻿" + lines.join("\n"),
      `營收_${activeYear}年度_${activeMonth}.csv`,
      "text/csv;charset=utf-8"
    );
  };

  // 匯出完整 JSON 備份（所有年度＋成長率設定）
  const exportJson = () => {
    downloadFile(
      JSON.stringify(
        {
          app: "hq-revenue-warroom",
          version: 1,
          exportedAt: new Date().toISOString(),
          targetGrowthRate,
          allYears: pruneAllYears(allYears),
        },
        null,
        2
      ),
      `營收戰情室備份_${localDateStr()}.json`,
      "application/json"
    );
  };

  // 從 JSON 備份還原：整份覆蓋本機與雲端（fullWrite），並清空復原歷史
  const handleImportFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!hydratedRef.current) {
      // 還沒讀到雲端就匯入：伺服器快照一到會把匯入內容整份蓋掉，而且完全沒寫出去
      window.alert("還沒連上雲端，請連上後再匯入備份。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== "object" || !parsed.allYears)
          throw new Error("invalid backup");
        if (
          !window.confirm(
            `確定要用備份還原？將覆蓋目前所有資料（含雲端）。\n備份時間：${
              parsed.exportedAt
                ? new Date(parsed.exportedAt).toLocaleString("zh-TW")
                : "未知"
            }\n\n注意：自動更新只會更正近 14 天。備份比較舊的話，` +
              `更早的網店、POS、廣告費會變回備份裡的數字，不會自動改回來。`
          )
        )
          return;
        undoStackRef.current = [];
        redoStackRef.current = [];
        setHistVer((v) => v + 1);
        dirtyRef.current = true;
        fullWriteRef.current = true;
        const importedYears = sanitizeAllYears(parsed.allYears);
        // 匯入的每個有資料的月份都登記成未上雲：整份 setDoc 在離線時會一直排隊，
        // 這時關頁若清單是空的，重開後匯入內容會被雲端舊資料無聲蓋掉
        Object.entries(importedYears).forEach(([y, months]) =>
          Object.keys(months || {}).forEach((m) => {
            if (shouldStoreMonth(importedYears, y, m)) dirtyMonthsRef.current.add(`${y}::${m}`);
          })
        );
        setAllYears(importedYears);
        if (parsed.targetGrowthRate != null) {
          setTargetGrowthRate(sanitizeRate(parsed.targetGrowthRate) || "5");
        }
      } catch (err) {
        console.error(err);
        window.alert("備份檔格式錯誤，無法還原。");
      }
    };
    reader.onerror = () => {
      window.alert("讀取備份檔失敗，請確認檔案可存取後重試。");
    };
    reader.readAsText(file);
  };

  const canUndo = histVer >= 0 && undoStackRef.current.length > 0;
  const canRedo = redoStackRef.current.length > 0;

  const retrySync = () => {
    setSyncState("idle");
    // 還沒登入成功過：要先登入，光重讀雲端會被擋回來
    if (!authReady) {
      signInRef.current?.();
      return;
    }
    setAuthReady(false);
    setTimeout(() => setAuthReady(true), 100);
  };

  // 跳到「昨日」那一列（快速查看最新一天的各通路數字，全通路已自動餵數）。
  // 用真正的昨日日期推月份與年度：每月 1 日會正確跳到上個月最後一天
  //（4/1 連會計年度都會正確切到前一年度的 3 月）
  // 切到「上一會計月」（4月→前一年度 3月），月初回看收官用——不借用「昨日」推算，
  // 2、3 號昨日仍在本月會跳不出去
  const jumpToPrevMonth = () => {
    const idx = MONTH_TABS.indexOf(activeMonth);
    if (idx <= 0) {
      setActiveYear(String(Number(activeYear) - 1));
      setActiveMonth(MONTH_TABS[MONTH_TABS.length - 1]);
    } else {
      setActiveMonth(MONTH_TABS[idx - 1]);
    }
    setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 50);
  };

  const showAllDaysFor = (from, to) => {
    if (search) setSearch("");
    if (from < effRangeStart || to > effRangeEnd) {
      setRangePicked(true);
      setRangeStart(1);
      setRangeEnd(31);
    }
  };

  const jumpToDay = (offset) => {
    const t = new Date();
    const y = new Date(t.getFullYear(), t.getMonth(), t.getDate() + offset);
    const fy =
      y.getMonth() + 1 >= 4 ? String(y.getFullYear()) : String(y.getFullYear() - 1);
    setActiveYear(fy);
    setActiveMonth(`${y.getMonth() + 1}月`);
    const day = y.getDate();
    // 正在搜尋、或選的日期區間不含昨天時，那一列不在表格裡，按了會像沒反應
    showAllDaysFor(day, day);
    // 換回沒選過的樣子：沒過完的月份看 1 號到今天，其他月份看整個月，要找的那天一定在裡面
    if (day < effRangeStart || day > effRangeEnd) setRangePicked(false);
    setTimeout(() => {
      const el = tableRef.current?.querySelector(
        `tbody .cell-input[data-day="${day}"]${offset ? '[data-ch="web"]' : ""}`
      );
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      // 「填今天」：游標直接停在今天第一格，可以馬上打
      if (!offset) el.focus({ preventScroll: true });
    }, 250);
  };

  // 日均單量的天數與 bot 單數同窗口（至昨日）：排除今天那列（見 ratioTotals 註解）
  const activeDaysWithRevenue = monthData.rows.filter(
    (row) =>
      row.day <= daysInMonth &&
      (ratioCutoffDay == null || row.day <= ratioCutoffDay) &&
      rowTotal(row, currentChannels) > 0
  ).length;

  // 訂單數：沒填就寫「未填」，也不算進總單數（2026-12-24 老闆；以前用「營收 ÷ 10,000」估，
  // MOMO 賣了好幾天卻寫約 2 單，看了不可信）。營收和單數都算到昨天，跟自動寫的單數同一段日子。
  // 出貨KPI 帶入單量是另一支腳本（kpi_month_feed.py），沒填的仍照舊估，不受這裡影響
  const orderInfos = currentChannels.map((key) => {
    const amount = totals[key] || 0;
    const ratioAmount = ratioTotals[key] || 0;
    const ov = monthData.orderOverrides?.[key];
    const hasOverride = ov !== undefined && String(ov).trim() !== "";
    return {
      key,
      amount,
      ratioAmount,
      hasOverride,
      missing: !hasOverride && ratioAmount > 0,
      count: hasOverride ? n(ov) : 0,
      inputValue: hasOverride ? String(ov) : "",
    };
  });
  const totalOrdersAllChannels = orderInfos.reduce((s, o) => s + o.count, 0);
  const missingOrders = orderInfos.filter((o) => o.missing).map((o) => labelOf(o.key));
  const missingOrdersText = !missingOrders.length
    ? ""
    : "未填的通路沒算進來";
  // 有賣但一格都沒填：總單數、平均都算不出來，不要寫 0
  const ordersUnknown = totalOrdersAllChannels === 0 && missingOrders.length > 0;
  // 沒填的通路佔營收一成以上（2025 年度以前的 POS、網店），平均就不準了，寫「—」
  const avgUnknown =
    orderInfos.reduce((t, o) => t + (o.missing ? o.ratioAmount : 0), 0) >= ratioTotals.total * 0.1 &&
    missingOrders.length > 0;

  const avgDailyOrdersAllChannels =
    avgUnknown
      ? "—"
      : activeDaysWithRevenue > 0
      ? (totalOrdersAllChannels / activeDaysWithRevenue).toFixed(1)
      : "0.0";
  const avgOrderValueAllChannels =
    avgUnknown
      ? "—"
      : totalOrdersAllChannels > 0
      ? `$${num(
          Math.round(
            orderInfos.reduce((t, o) => t + (o.hasOverride ? o.ratioAmount : 0), 0) /
              totalOrdersAllChannels
          )
        )}`
      : "$0";
  const yoyMuted = currentRevenue === 0;
  const targetMuted = currentRevenue === 0;

  // 月底預估畫成虛線框，疊在這個月的長條上：這個月還沒過完，長條短不是衰退
  const trendRest =
    monthProjection && trendChannel === "all" && activeMonth === runningMonthTab
      ? Math.max(monthProjection - currentRevenue, 0)
      : 0;
  const trendRows = useMemo(
    () =>
      trendRest
        ? deferredTrendData.map((e) => (e.month === runningMonthTab ? { ...e, rest: trendRest } : e))
        : deferredTrendData,
    [deferredTrendData, trendRest, runningMonthTab]
  );
  // 每個月比去年多或少（整數）：沒過完、還沒齊的月份跟提示框同一個算法；沒得比就不寫
  const trendDelta = Object.fromEntries(
    deferredTrendData.map((e) => {
      const cmp = trendCompare[e.month];
      const v = cmp
        ? cmp.yoy
        : e.month !== runningMonthTab && e.lastYear > 0 && e.actual > 0
        ? ((e.actual - e.lastYear) / e.lastYear) * 100
        : null;
      return [e.month, v == null ? null : Math.round(v) || 0];
    })
  );
  // 手機一格只有二十幾 px：% 寫在圖下面那句，數字排成一排。
  // 先算排不排得下，隔壁兩個月會黏在一起才一上一下錯開
  const phoneOneRow = window.innerWidth < 390 ? 12.5 : 13;
  const phoneTwoRows = trendRows.some((row, i) => {
    const wide = (r) => {
      const d = r && trendDelta[r.month];
      return d == null ? 0 : (String(Math.abs(d)).length * 0.6 + (d > 0 ? 0.6 : d < 0 ? 0.36 : 0)) * phoneOneRow;
    };
    const [a, b] = [wide(row), wide(trendRows[i + 1])];
    return a > 0 && b > 0 && (a + b) / 2 + 3 > (window.innerWidth - 82) / 12;
  });
  const phoneDeltaSize = !phoneTwoRows ? phoneOneRow : window.innerWidth < 350 ? 13 : 14;
  const monthTick = (phone) => ({ x, y, payload, index }) => {
    const d = trendDelta[payload.value];
    return (
      <g transform={`translate(${x},${y})`} style={{ fontFamily: "'Noto Sans TC', sans-serif" }}>
        <text y={13} textAnchor="middle" fill={tc.textDim} fontSize={phone || isDense ? 14 : 16}>
          {phone ? payload.value.replace("月", "") : payload.value}
        </text>
        {d != null && (
          <text
            y={phone ? (phoneTwoRows && index % 2 ? 48 : 32) : 34}
            textAnchor="middle"
            fill={d >= 0 ? tc.green : tc.red}
            fontSize={phone ? phoneDeltaSize : isDense ? 13.5 : 15}
            fontWeight={700}
          >
            {d > 0 ? "+" : ""}{d}{phone || isDense ? "" : "%"}
          </text>
        )}
      </g>
    );
  };
  // 手機左邊的刻度：到千萬才需要比較寬，平常留給長條和月份
  const phoneAxisW = trendRows.some((e) => Math.max(e.actual + (e.rest || 0), e.lastYear, e.target || 0) > 8000000) ? 52 : 44;
  // 走勢圖本體：電腦版與手機共用，手機只把字放大、長條變細
  const trendChart = (phone) => (
      <ComposedChart
        data={trendRows}
        {...(phone ? { margin: { top: 5, right: 0, bottom: 0, left: 0 } } : {})}
        barCategoryGap={phone ? 6 : isDense ? "20%" : 28}
        accessibilityLayer={false}
      >
        <CartesianGrid
          vertical={false}
          stroke={tc.border}
          strokeDasharray="3 6"
        />
        <XAxis
          dataKey="month"
          {...(phone || isDense ? { interval: 0 } : {})}
          tickLine={false}
          axisLine={false}
          height={phone ? (phoneTwoRows ? 60 : 44) : 44}
          tick={monthTick(phone)}
        />
        <YAxis
          {...(phone ? { width: phoneAxisW } : {})}
          tickFormatter={(v) =>
            Math.round(Number(v) / 10000) + "萬"
          }
          tickLine={false}
          axisLine={false}
          tick={{
            fill: tc.textDim,
            fontSize: phone ? 13 : 16,
            fontFamily: "'Noto Sans TC', sans-serif",
          }}
        />
        <Tooltip
          content={
            <TooltipCard
              runningMonth={runningMonthTab}
              compare={trendCompare}
              projection={trendRest ? monthProjection : 0}
            />
          }
          cursor={{ fill: tc.goldGlow }}
          offset={phone ? 10 : 24}
        />
        {/* 去年那條線先墊一圈底色再畫：線壓在長條上時才分得出來。
            三條線都不要動畫：recharts 會把線長記在開頁那一刻，視窗拖到大螢幕、圖變大之後線就斷在半路 */}
        <Line
          type="monotone"
          dataKey="lastYear"
          isAnimationActive={false}
          stroke={tc.bgSurface}
          strokeWidth={phone ? 5 : 6}
          dot={false}
          activeDot={false}
          tooltipType="none"
        />
        <Line
          type="monotone"
          dataKey="lastYear"
          isAnimationActive={false}
          stroke={tc.gold}
          strokeWidth={2}
          dot={{ r: 3, fill: tc.gold, stroke: tc.bgSurface, strokeWidth: 1.5 }}
          activeDot={{ r: 4 }}
        />
        <Line
          type="monotone"
          dataKey="target"
          isAnimationActive={false}
          // 成長率 0 時跟去年那條完全重疊，疊著會變成一段段的灰點；提示框還要讀它的數字，所以只藏不拿掉
          strokeOpacity={Number(targetGrowthRate) === 0 ? 0 : 1}
          stroke={tc.goldDim}
          strokeWidth={1.2}
          dot={false}
          strokeDasharray="4 4"
        />
        {/* 只有長條本身可點擊跳月（避免整張圖誤觸）；
            目前檢視的月份以全彩＋描邊突顯，其餘降透明度 */}
        <Bar
          dataKey="actual"
          stackId="month"
          fill={
            trendChannel === "all"
              ? tc.gold
              : colorOf(trendChannel, 0, theme)
          }
          radius={[6, 6, 0, 0]}
          {...(isDense && !phone ? { maxBarSize: 34 } : { barSize: phone ? 16 : 34 })}
          cursor="pointer"
          onClick={(d) => {
            if (d && d.month) loadMonth(d.month);
          }}
        >
          {deferredTrendData.map((entry) => {
            const isRun = entry.month === runningMonthTab;
            const isAct = entry.month === activeMonth;
            return (
              <Cell
                key={entry.month}
                // 進行中月份：半透明＋虛線框＝「這根還沒長完」，
                // 避免月中被誤讀成衰退
                // 進行中且正在檢視（每天開頁的預設）：保留較高不透明度＋虛線框；
                // 進行中但沒在看：降到 0.45 當背景
                radius={isRun && trendRest > 0 ? [0, 0, 0, 0] : [6, 6, 0, 0]}
                fillOpacity={isRun ? (isAct ? 0.8 : 0.4) : isAct ? 0.9 : 0.4}
                stroke={isRun && trendRest > 0 ? "none" : isRun || isAct ? tc.gold : "none"}
                strokeWidth={isAct ? 1.5 : isRun ? 1.2 : 0}
                strokeDasharray={isRun ? "4 3" : undefined}
              />
            );
          })}
        </Bar>
        {trendRest > 0 && (
          <Bar
            dataKey="rest"
            stackId="month"
            fill="transparent"
            stroke={tc.textDim}
            strokeWidth={1.5}
            strokeDasharray="4 3"
            radius={[6, 6, 0, 0]}
            {...(isDense && !phone ? { maxBarSize: 34 } : { barSize: phone ? 16 : 34 })}
            isAnimationActive={false}
            tooltipType="none"
            cursor="pointer"
            onClick={() => loadMonth(runningMonthTab)}
          />
        )}
      </ComposedChart>
  );

  // ── 手機版（≤600px）──────────────────────────────────────────────
  // 2026-12-22 老闆：「出貨KPI 新樣式不錯，字又大，要套到其他系統嗎」→「先做戰情室」。
  // 手機原本是電腦版縮小（九成文字不到 14px、表格輸入格 38px），這裡改成另一套畫面：
  // 字 16px 起、按鈕與輸入格 48px，本月／去年同期／達標排最前面，細的收起來點了再看。
  // 只換畫面：數字、存檔、合併、自動餵數全部用上面同一套變數與函式，沒有另外算。
  // 手機「填今天」和「前一天／後一天」。btn＝按的是前後天那顆：換過去之後按鈕留在手指下面，可以連續按；
  // 正在打字時才把游標帶到下一天（鍵盤不會收起來），只是翻著看就不叫出鍵盤
  const fiscalOf = (d) => String(d.getFullYear() - (d.getMonth() + 1 >= 4 ? 0 : 1));
  const phoneGoDay = (date, btn) => {
    const fy = fiscalOf(date);
    const month = `${date.getMonth() + 1}月`;
    const day = date.getDate();
    if (!YEAR_OPTIONS.includes(fy)) return;
    const go = btn?.dataset.go;
    const top = btn?.getBoundingClientRect().top;
    const typing = !btn || !!document.activeElement?.closest?.(".ph-day .ph-form input");
    if (btn && typing) document.activeElement.blur();
    const land = () => {
      const box = document.querySelector(".ph-day.open");
      if (!box) return;
      if (go) window.scrollBy(0, box.querySelector(`[data-go="${go}"]`).getBoundingClientRect().top - top);
      else window.scrollBy(0, box.getBoundingClientRect().top - 12);
      const cell = typing && (box.querySelector("input:not(.auto)") || box.querySelector("input")); // 今天那列每格都要自己打
      if (!cell) return;
      cell.focus({ preventScroll: true });
      const r = cell.getBoundingClientRect();
      if (r.top < 40 || r.bottom > window.innerHeight) cell.scrollIntoView({ block: "center" });
    };
    if (fy === activeYear && month === activeMonth) {
      flushSync(() => {
        setPhoneDay(day);
        // 要去的那天不在最近 7 天裡，就把整個月打開
        if (!document.querySelector(`.ph-day[data-day="${day}"]`)) setPhoneAllDays(true);
      });
      land();
    } else {
      // 往後跳到下個月 1 日：不在最近 7 天裡，要把整個月打開才看得到
      phoneJumpRef.current = { day, all: go === "1" && !(fy === fiscalOf(_today) && date.getMonth() === _today.getMonth() && _today.getDate() <= 7) };
      setActiveYear(fy);
      setActiveMonth(month);
      setTimeout(land, 250);
    }
  };
  const phoneMonthStep = (d) => {
    const i = MONTH_TABS.indexOf(activeMonth) + d;
    const y = String(Number(activeYear) + (i < 0 ? -1 : i > 11 ? 1 : 0));
    if (!YEAR_OPTIONS.includes(y)) return;
    setActiveYear(y);
    setActiveMonth(MONTH_TABS[(i + 12) % 12]);
  };
  const phoneFold = (key, title, sub, body) => (
    <section className="ph-card ph-fold" data-zone={title}>
      <button
        type="button"
        className="ph-fold-btn"
        aria-expanded={!!phoneOpen[key]}
        onClick={() => {
          // 進行中的月份第一次點開「跟去年、上月比」：先看「1 號到今天」，跟最上面的百分比對得起來。
          // 只在第一次給預設；之後老闆自己選的範圍一律不動
          if (key === "compare" && !phoneRangeSetRef.current) {
            phoneRangeSetRef.current = true;
            if (isFullRange && _isRunningMonth(activeMonth)) setRangeEnd(_today.getDate());
          }
          setPhoneOpen((p) => ({ ...p, [key]: !p[key] }));
        }}
      >
        <span>
          <b>{title}</b>
          <small>{sub}</small>
        </span>
        <ChevronDown size={22} className="ph-chev" />
      </button>
      {phoneOpen[key] && <div className="ph-fold-body">{body()}</div>}
    </section>
  );
  const phoneLine = (label, value, note, tone) => (
    <div className="ph-line" key={label.key || label}>
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <b className={tone || ""}>{value}</b>
    </div>
  );
  // 手機鍵盤的「前往／Enter」：跳同一天的下一個通路，最後一格就收鍵盤；手打的打完不會跳進自動的格子
  const phoneNextInput = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const all = Array.from(e.target.closest(".ph-form").querySelectorAll("input"));
    const next = all[all.indexOf(e.target) + 1];
    const isAutoCell = (i) => i.classList.contains("auto");
    if (next && (isAutoCell(e.target) || !isAutoCell(next))) next.focus();
    else e.target.blur();
  };
  // 打到自動通路才出現的提醒。放在輸入格「下面」：放上面會把正在打的格子往下推
  const autoEditText =
    autoEditNotice === "old"
      ? `這個數字太早了，每天早上的自動更新不會改到它，會照你打的存下來。打錯的話按「復原」${isPhone ? "" : "或 Ctrl+Z"}。`
      : `${autoNames()}營收單數和 Google、Meta 每天早上 07:30 會用系統的數字蓋過，手動改的隔天會被換掉；其他以你打的為準。`;
  // 手機的提醒跟著打開的那一天走：之後又改了別格，就不再顯示「太早了」那則（退的會是別格）
  const noticeUndoable =
    canUndo &&
    undoStackRef.current[undoStackRef.current.length - 1] === autoEditUndoRef.current;
  const phoneAutoNotice = autoEditNotice && (autoEditNotice !== "old" || noticeUndoable) && (
    <div className="ph-warn" role="status">
      <p>{autoEditText}</p>
      {autoEditNotice === "old" && (
        <button
          type="button"
          className="ph-btn"
          onClick={() => {
            handleUndo();
            setAutoEditNoticeState(null);
          }}
        >
          復原
        </button>
      )}
      <button type="button" className="ph-btn" onClick={() => setAutoEditNotice(false)}>知道了</button>
    </div>
  );
  const phonePct = (v, digits = 1) => `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
  // 一格放不下 7 位數（320px 的手機一格只有 67px）：破百萬改用「萬」，點開那天看得到完整數字
  const phoneCell = (raw) => {
    if (String(raw ?? "").trim() === "") return "—";
    const v = n(raw);
    return v >= 1000000 ? `${(v / 10000).toFixed(1)}萬` : num(v);
  };

  // 打開某一天時，小通路旁邊寫這天之前最近一次有賣是哪天，分得出是沒賣還是忘了打；整個月都沒賣寫「本月沒有」（跟電腦版欄名下面同一個意思）
  const phoneLastSold = (k, day) => {
    const sold = monthData.rows.filter((r) => r.day <= daysInMonth && n(r[k]) !== 0).map((r) => r.day);
    if (!sold.length) return <small>本月沒有</small>;
    const last = Math.max(0, ...sold.filter((d) => d < day));
    return last ? <small>上次<i className="ph-m">賣</i> {last}日</small> : null;
  };

  const renderPhone = () => {
    const running = _isRunningMonth(activeMonth);
    const past = paceInfo.status === "past";
    const lastDay = running ? _today.getDate() : past ? daysInMonth : 0;
    // 最新的一天排最上面：打今天、看昨天都不用往下捲
    const days = monthData.rows
      .filter((r) => r.day <= (phoneAllDays ? daysInMonth : lastDay))
      .sort((a, b) => b.day - a.day);
    const shownDays = phoneAllDays ? days : days.slice(0, 7);
    const { calendarYear: calYear, calendarMonth: calMonth } = getCalendarYearMonth(activeYear, activeMonth);
    const shownCh = phoneAllCh ? donutData : donutData.slice(0, 3);
    // 雲端資料還沒到、這台手機也沒有上次的紀錄：先寫「讀取中」，不要拿 0 去算達標跟比較
    const waiting = !hydrated && ytd === 0 && currentRevenue === 0;
    const syncText = !hydrated ? (syncState === "error" ? "" : "讀取中…") : {
      syncing: "存檔中…",
      synced: "已存好 ✓",
    }[syncState];
    // 「全年走勢」收起來時先講結果：幾個月比去年差、哪幾個月比去年好（跟著圖上選的通路）。
    // 只寫好的那幾個月，會看不出其實多半比去年差（2026-12-25 老闆點頭改）。
    // 這個月滿 5 天就算進去，跟圖上一樣比「有數字的那幾天」
    const [winMonths, loseMonths] = [true, false].map((up) =>
      deferredTrendData
        .filter((e) => {
          const cmp = trendCompare[e.month];
          if (!(e.actual > 0 && e.lastYear > 0)) return false;
          if (e.month === runningMonthTab)
            return !!cmp && cmp.yoy !== null && cmp.days >= MONTH_PROJECTION_MIN_DAYS && (cmp.actual >= cmp.lastYear) === up;
          return !cmp && (e.actual >= e.lastYear) === up;
        })
        .map((e) => e.month)
    );
    const trendSides = [[loseMonths, "差"], [winMonths, "好"]].sort((x, y) => y[0].length - x[0].length);
    const [[more, moreWord], [few, fewWord]] = trendSides;
    const phoneTrendSub = !more.length
      ? "今年每個月，跟去年、目標比"
      : !few.length
      ? `${more.length === 1 ? more[0] : `${more.length} 個月都`}比去年${moreWord}`
      : <>{`${more.length} 個月比去年${moreWord}，${few.length <= 2 ? few.join("、") : `${few.length} 個月`}`}<i className="ph-w">比去年</i>{fewWord}</>;
    // 圖下面寫目前這個月的數字：點哪根長條就換哪個月
    const picked = deferredTrendData.find((e) => e.month === activeMonth);
    const pickedCmp = trendCompare[activeMonth];
    const pickedText = !picked || !(picked.actual > 0)
      ? `${activeMonth}還沒有數字。`
      : `${activeMonth} ${money(picked.actual)}${
          trendDelta[activeMonth] == null ? "" : `，比去年${pickedCmp ? "同期" : "同月"} ${phonePct(trendDelta[activeMonth], 0)}`
        }`;
    const lagText =
      !waiting && currentRevenue > 0 && monthYoyBase && ["bad", "warn"].includes(monthState?.tone)
        ? laggardText()
        : "";
    return (
      <main className="ph">
        <style>{PHONE_CSS}</style>
        <header className="ph-top" data-zone="最上面">
          <h1>總部營收戰情室</h1>
          <button type="button" className="ph-btn ph-fill" onClick={() => phoneGoDay(_today)}>填今天</button>
          <button
            type="button"
            className="ph-icon"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "切換淺色模式" : "切換深色模式"}
          >
            {theme === "dark" ? <Sun size={22} /> : <Moon size={22} />}
          </button>
        </header>
        <nav className="ph-month" data-zone="最上面" aria-label="選擇月份">
          <button type="button" className="ph-icon" onClick={() => phoneMonthStep(-1)} aria-label="上個月">
            <ChevronDown size={24} style={{ transform: "rotate(90deg)" }} />
          </button>
          <select value={activeYear} onChange={(e) => setActiveYear(e.target.value)} aria-label="選擇會計年度">
            {YEAR_OPTIONS.map((y) => (
              <option key={y} value={y}>{y}年度</option>
            ))}
          </select>
          <select value={activeMonth} onChange={(e) => loadMonth(e.target.value)} aria-label="選擇月份">
            {MONTH_TABS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <button type="button" className="ph-icon" onClick={() => phoneMonthStep(1)} aria-label="下個月">
            <ChevronDown size={24} style={{ transform: "rotate(-90deg)" }} />
          </button>
        </nav>
        {/* 綠燈不顯示（老闆 09-08）；餵數中斷、待補數、存檔失敗才冒出來 */}
        <div className="ph-alerts" data-zone="最上面">
          {hydrated && (
            <FeedBadge
              feedAt={feedAt}
              feedAtShopee={feedAtShopee}
              feedDataTo={feedDataTo}
              feedDataToShopee={feedDataToShopee}
              loading={false}
            />
          )}
        </div>
        {_today.getDate() <= 3 && running && (
          <section className="ph-card ph-hint" data-zone="最上面">
            <p>{activeMonth}剛開始，要看上個月的結果嗎？</p>
            <button type="button" className="ph-btn" onClick={jumpToPrevMonth}>看上個月</button>
          </section>
        )}

        {/* ① 本月：營收、跟去年同期比、達標進度 */}
        <section className="ph-card ph-hero" data-zone="本月">
          <div className="ph-head">
            <h2>
              {activeMonth}營收
              <small>
                {running
                  ? recentDaysText.startsWith("含今天") ? <>含今天<i className="ph-w">{recentDaysText.split(/[（，]/)[0].slice(3)}</i></> : runningUpTo
                  : past
                  ? pastUpTo
                  : "還沒開始"}
              </small>
            </h2>
            {monthState && <span className={`ph-pill ${monthState.tone}`}>{monthState.text}</span>}
          </div>
          <div className="ph-big">{waiting ? (syncState === "error" ? "—" : "讀取中…") : money(currentRevenue)}</div>
          <p className="ph-yoy">
            {waiting
              ? syncState === "error" ? "連不上雲端" : "正在抓雲端的數字"
              : currentRevenue === 0
              ? past
                ? "這個月沒有營收資料"
                : running
                ? "每天早上 07:30 自動寫入昨天的數字"
                : "這個月還沒開始"
              : monthYoyBase
              ? <>比去年{yoyWord} <b className={yoy >= 0 ? "up" : "down"}>{phonePct(yoy)}</b>{yoyAside && <small className="ph-yet ph-w">{yoyAside}</small>}</>
              : noCompareText(currentChart.lastYear, _isRunningMonth(activeMonth))}
          </p>
          {lagText && <p className="ph-lag">少在{lagText}</p>}
          {!waiting && currentTarget > 0 && (
            <>
              <div className="ph-goal">
                <b>達成 {achieveRate.toFixed(0)}%</b>
                {paceInfo.status === "current" && (
                  <span>
                    {monthDuePct === null ? `時間過了 ${paceInfo.timePct.toFixed(0)}%` : `照去年該到 ${monthDuePct.toFixed(0)}%`}
                  </span>
                )}
              </div>
              <div className="ph-bar">
                <i style={{ width: `${Math.min(achieveRate, 100)}%` }} />
                {paceInfo.status === "current" && (
                  <u style={{ left: `min(${monthDuePct ?? paceInfo.timePct}%, calc(100% - 2px))` }} />
                )}
              </div>
              <p className="ph-note">
                目標 {money(currentTarget)}，
                {gapToTarget >= 0 ? `超過 ${money(gapToTarget)}` : `還差 ${money(-gapToTarget)}`}
              </p>
            </>
          )}
          {!waiting && paceInfo.status === "current" && paceInfo.hasTarget && (
            <div className="ph-two">
              <div>
                <span>{paceInfo.needDaily > 0 ? `剩 ${paceInfo.remaining} 天，每天要` : `剩 ${paceInfo.remaining} 天`}</span>
                <b>{paceInfo.needDaily > 0 ? money(paceInfo.needDaily) : "已達標"}</b>
                {currentDailyAvg ? <small>{avgWord} {money(currentDailyAvg)}</small> : null}
              </div>
              {monthProjection ? (
                <div>
                  <span>月底預估</span>
                  <b className={monthProjection >= currentTarget ? "up" : "down"}>{money(monthProjection)}</b>
                  <small>目標的 {((monthProjection / currentTarget) * 100).toFixed(0)}%</small>
                </div>
              ) : null}
            </div>
          )}
        </section>

        {/* ② 年度一張小卡 */}
        <section className="ph-card" data-zone="年度">
          <div className="ph-head">
            <h2>年度累計<small>{activeYear} 年 4 月起</small></h2>
            {ytd > 0 && (
              <span className={`ph-pill ${paceState.ph}`}>{paceState.text}</span>
            )}
          </div>
          <div className="ph-mid">{waiting ? (syncState === "error" ? "—" : "讀取中…") : money(ytd)}</div>
          <p className="ph-yoy">
            {waiting ? (syncState === "error" ? "連不上雲端" : "正在抓雲端的數字") : ytd === 0 ? "還沒有數字" : ytdLastYear > 0 ? <>比去年同期 <b className={ytdYoY >= 0 ? "up" : "down"}>{phonePct(ytdYoY)}</b></> : noCompareText(fullLastYear, true)}
          </p>
          {!waiting && (
            <>
              <div className="ph-goal">
                <b>年度達成 {annualRate.toFixed(0)}%</b>
                {ytdTarget > 0 && annualTarget > 0 && !yearDone && (
                  <span>照去年該到 {((ytdTarget / annualTarget) * 100).toFixed(0)}%</span>
                )}
              </div>
              <div className="ph-bar">
                <i style={{ width: `${Math.min(annualRate, 100)}%` }} />
                {ytdTarget > 0 && annualTarget > 0 && !yearDone && (
                  <u style={{ left: `min(${(ytdTarget / annualTarget) * 100}%, calc(100% - 2px))` }} />
                )}
              </div>
              {ytd > 0 && annualTarget > 0 && projectionReady && (
                <p className="ph-note ph-w">
                  {yearDone ? "全年" : "預估全年"} {money(projectedAnnual)}，比目標
                  {projectedAnnual >= annualTarget ? "多" : "少"} {money(Math.abs(annualTarget - projectedAnnual))}
                </p>
              )}
            </>
          )}
        </section>

        {/* ③ 每日營收：一天一列，點開打數字 */}
        <section className="ph-card" data-zone="每日營收">
          <div className="ph-head">
            <h2>每日營收{lateKeys.length ? <small className="late">{lateNames} {lateText}</small> : <small>點一天可以改數字</small>}</h2>
            {syncText && !(lateKeys.length > 1 && hydrated && syncState === "synced") && <span className="ph-sync" role="status">{syncText}</span>}
          </div>
          {preHydrateBlocked && !hydrated && (
            <p className="ph-warn" role="status">還沒連上雲端，暫時不能改；連上會自動解鎖。</p>
          )}
          {shownDays.length > 0 && (
            <div className="ph-cols ph-cols-head">
              {FIXED_CHANNELS.map((c) => (
                <span key={c.key}>{c.label}</span>
              ))}
              <span>其他</span>
            </div>
          )}
          {shownDays.map((row) => {
            const total = rowTotal(row, currentChannels);
            const { wd, holiday, isOff } = dayInfo[row.day] || {};
            const isToday = row.day === todayDay;
            const flag = anomalyFlags[row.day];
            const lacks = lateKeys.filter((k) => isMissing(row, k));
            const open = phoneDay === row.day;
            const others = monthData.dynamicChannels.filter((k) => String(row[k] ?? "").trim() !== "");
            // 過去的日子：要手打的排前面，早上自動補的排後面；今天每格都要自己打，照原本的順序。
            // POS、網店、蝦皮排成一排三格，前提是前面的格子兩格一排剛好排滿；排不滿就全部兩格一排，不留空位、不多一行（後來接上平台以前的月份照舊）
            const isAuto = (k) => !isToday && autoKeys.includes(k);
            const isFixed = (k) => FIXED_CHANNELS.some((c) => c.key === k);
            const pairs = currentChannels.some((k) => isAuto(k) && !isFixed(k)) && currentChannels.filter((k) => !isAuto(k) || !isFixed(k)).length % 2 === 1;
            const isThird = (k) => isAuto(k) && isFixed(k) && !pairs;
            const order = (k) => (!isAuto(k) ? 0 : isFixed(k) !== pairs ? 2 : 1);
            const cells = [...currentChannels].sort((a, b) => order(a) - order(b));
            return (
              <div key={row.day} data-day={row.day} className={`ph-day${isToday ? " today" : ""}${open ? " open" : ""}`}>
                <button
                  type="button"
                  className="ph-day-btn"
                  aria-expanded={open}
                  aria-label={`${row.day} 日，合計 ${num(total)}，${open ? "收起" : "點開改數字"}`}
                  onClick={() => setPhoneDay(open ? null : row.day)}
                >
                  <span className="ph-day-top">
                    <b>{row.day}</b>
                    <em className={isOff ? "off" : ""}>{WEEKDAY_NAMES[wd]}{holiday ? "·假" : ""}</em>
                    {isToday && <i className="ph-tag">今天<i className="ph-w">自己打</i></i>}
                    {flag && (
                      <i className={`ph-tag ${flag}`}>
                        {flag === "spike" ? "▲ 異常高" : flag === "low" ? "▼ 異常低" : "○ 無營收"}
                      </i>
                    )}
                    {lacks.length > 0 && !flag && <i className="ph-tag late">缺 {lacks.length > 1 ? `${lacks.length} 個平台` : labelOf(lacks[0])}</i>}
                    <strong>{total > 0 ? <><small>合計</small>{num(total)}</> : isToday ? "點這裡打" : "—"}</strong>
                    <ChevronDown size={20} className="ph-chev" />
                  </span>
                  {!open && (
                    <span className="ph-cols">
                      {FIXED_CHANNELS.map((c) => (
                        <span key={c.key}>{phoneCell(row[c.key])}</span>
                      ))}
                      <span>{others.length ? phoneCell(others.reduce((s, k) => s + n(row[k]), 0)) : lacks.length ? <em className="late">沒抓到</em> : "—"}</span>
                    </span>
                  )}
                </button>
                {open && (
                  <div className="ph-form">
                    <p className="ph-blank">沒賣的空著就好，不用打 0</p>
                    {cells.map((k, i) => {
                      const cid = `c-${row.day}-${k}`;
                      const late = isAuto(k) && lacks.includes(k);
                      return (
                        <label key={k} className={isThird(k) ? `auto${isThird(cells[i - 1]) ? "" : " first"}` : undefined}>
                          <span>
                            {labelOf(k)}
                            {autoKeys.includes(k) ? (
                              <small style={late ? { color: "var(--warn)" } : undefined}>{isToday ? "先自己打" : late ? "還沒抓到" : "自動"}</small>
                            ) : (
                              phoneLastSold(k, row.day)
                            )}
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            enterKeyHint="next"
                            data-undo="1"
                            className={isAuto(k) ? "auto" : undefined}
                            placeholder={late ? "不用打" : undefined}
                            value={displayCell(row[k], cid)}
                            aria-label={`${row.day}日 ${labelOf(k)} 營收`}
                            onChange={typeCell(cid, (v) => setRowValue(row.day, k, v))}
                            onFocus={(e) => handleCellFocus(e, cid)}
                            onBlur={handleCellBlur}
                            onKeyDown={phoneNextInput}
                            onPaste={handleCellPaste(row.day, k)}
                          />
                        </label>
                      );
                    })}
                    {phoneAutoNotice}
                    <div className="ph-form-nav">
                      <span className="ph-sync">{syncText}</span>
                      {[-1, 1].map((d) => {
                        const to = new Date(calYear, calMonth - 1, row.day + d);
                        return (
                          <button
                            key={d}
                            type="button"
                            className="ph-btn"
                            data-go={d}
                            disabled={!YEAR_OPTIONS.includes(fiscalOf(to)) || (d > 0 && to > _today)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => phoneGoDay(to, e.currentTarget)}
                          >
                            {d < 0 ? "前一天" : "後一天"}
                          </button>
                        );
                      })}
                      <button type="button" className="ph-btn" onClick={() => setPhoneDay(null)}>收起</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          <button type="button" className="ph-btn wide" onClick={() => setPhoneAllDays((v) => !v)}>
            {phoneAllDays ? "只看最近 7 天" : `看整個月（${daysInMonth} 天）`}
          </button>
        </section>

        {/* ④ 各通路 */}
        <section className="ph-card" data-zone="各通路">
          <div className="ph-head"><h2>各通路<small>{activeMonth}</small></h2></div>
          {donutData.length === 0 && <p className="ph-note">{waiting ? (syncState === "error" ? "連不上雲端" : "讀取中…") : "這個月還沒有營收。"}</p>}
          {shownCh.map((c) => {
            const share = currentRevenue ? (c.value / currentRevenue) * 100 : 0;
            const chYoY = channelYoY(c.key, c.value);
            return (
              <div key={c.key} className="ph-ch">
                <span>
                  {c.name}
                  {chYoY !== undefined && (
                    <em>
                      {chYoY === null ? "去年沒有" : chYoY === "later" ? "去年這幾天沒有" : (
                        <><i className="ph-w">比去年 </i><i className={chYoY >= 0 ? "up" : "down"}>{chYoY > 0 ? "+" : ""}{chYoY}%</i></>
                      )}
                    </em>
                  )}
                </span>
                <b>{num(c.value)}</b>
                <small>{share.toFixed(1)}%</small>
                <div className="ph-bar thin"><i style={{ width: `${Math.max(share, 1)}%`, background: c.color }} /></div>
              </div>
            );
          })}
          {donutData.length > 3 && (
            <button type="button" className="ph-btn wide" onClick={() => setPhoneAllCh((v) => !v)}>
              {phoneAllCh ? "只看前 3 個" : `看全部 ${donutData.length} 個通路`}
            </button>
          )}
        </section>

        {/* ⑤ 細的收起來，標題列先講重點 */}
        {phoneFold("trend", "全年走勢", phoneTrendSub, () => (
          <>
            <select className="ph-select" value={trendChannel} onChange={(e) => setTrendChannel(e.target.value)} aria-label="選擇趨勢圖通路">
              <option value="all">全部通路</option>
              {yearChannels.map((k) => (
                <option key={k} value={k}>{labelOf(k)}</option>
              ))}
            </select>
            <div ref={trendBoxRef} className="trend-chart-box ph-chart">
              <ResponsiveContainer width="100%" height="100%">
                {trendChart(true)}
              </ResponsiveContainer>
            </div>
            <p className="ph-note"><b>{pickedText}</b></p>
            <p className="ph-note">
              {Number(targetGrowthRate) === 0
                ? "長條＝今年，線＝去年（也是目標）"
                : "長條＝今年，實線＝去年，虛線＝目標"}
              {trendRest > 0 ? "，虛線框＝月底預估" : ""}{Object.values(trendDelta).some((d) => d != null) ? "，數字＝比去年%" : ""}，點長條換月份
            </p>
          </>
        ))}
        {phoneFold(
          "compare",
          "跟去年、上月比",
          currentRevenue > 0 && monthYoyBase > 0 ? `比去年${yoyWord} ${phonePct(yoy)}，可以自己選日期` : "選幾號到幾號，看平日、假日平均",
          () => (
            <>
              <div className="ph-range">
                <button type="button" className={`ph-btn${isFullRange ? " on" : ""}`} onClick={() => { setRangeStart(1); setRangeEnd(31); }}>全月</button>
                {running && _today.getDate() < daysInMonth && (
                  <button
                    type="button"
                    className={`ph-btn${effRangeStart === 1 && effRangeEnd === _today.getDate() ? " on" : ""}`}
                    onClick={() => { setRangeStart(1); setRangeEnd(_today.getDate()); }}
                  >
                    1–{_today.getDate()} 日
                  </button>
                )}
              </div>
              <div className="ph-range">
                <select className="ph-select" value={effRangeStart} aria-label="區間起日" onChange={(e) => { const v = Number(e.target.value); setRangeStart(v); if (v > effRangeEnd) setRangeEnd(v); }}>
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d} 日</option>)}
                </select>
                <span>到</span>
                <select className="ph-select" value={effRangeEnd} aria-label="區間迄日" onChange={(e) => { const v = Number(e.target.value); setRangeEnd(v); if (v < effRangeStart) setRangeStart(v); }}>
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d} 日</option>)}
                </select>
              </div>
              {rangeIncomplete && (
                <p className="ph-note">
                  {`⚠ ${rangeNote}${rangeYoY === null && rangeMoM === null ? "" : "，下面的百分比會偏低"}。`}
                </p>
              )}
              {phoneLine(`${effRangeStart}–${effRangeEnd} 日合計`, money(rangeTotals.total))}
              {phoneLine(rangeStats.lastYearWhole ? `比去年${activeMonth}整月` : "比去年同期", rangeYoY === null ? "—" : phonePct(rangeYoY), rangeStats.lastYear === null ? "去年沒有每日資料" : `去年 ${money(rangeStats.lastYear)}${rangeSkipToday ? "，不含今天" : ""}`, rangeYoY === null ? "" : rangeYoY >= 0 ? "up" : "down")}
              {phoneLine(`比${rangeStats.prevMonthTab}${rangeStats.prevWhole ? "整月" : "同一段"}`, rangeMoM === null ? "—" : phonePct(rangeMoM), `${rangeStats.prevMonthTab} ${money(rangeStats.prevMonth)}${rangeSkipToday ? "，不含今天" : ""}`, rangeMoM === null ? "" : rangeMoM >= 0 ? "up" : "down")}
              {phoneLine("平日平均", dayTypeStats.wdDays ? money(dayTypeStats.avgWeekday) : "—", `${dayTypeStats.wdDays} 天${rangeHasToday ? "，不含今天" : ""}`)}
              {phoneLine(
                "假日平均",
                dayTypeStats.weDays ? money(dayTypeStats.avgWeekend) : "—",
                `${dayTypeStats.weDays} 天${rangeHasToday ? "，不含今天" : ""}${dayTypeStats.diffPct !== null ? `，比平日 ${phonePct(dayTypeStats.diffPct, 0)}` : ""}`
              )}
              {holidayTableIncomplete(getCalendarYearMonth(activeYear, activeMonth).calendarYear) && (
                <p className="ph-note">⚠ 這一年的假日表還沒補齊，平日／假日只供參考。</p>
              )}
            </>
          )
        )}
        {phoneFold(
          "ads",
          "行銷成本",
          `${money(roasStats.totalSpend)}${roasStats.adPct === null ? "" : `，佔營收 ${roasStats.adPct.toFixed(1)}%`}`,
          () => (
            <>
              {adStory && <p className="ph-story">{adStory.split("，")[0]}，<span>{adStory.split("，")[1]}</span></p>}
              {phoneLine("整體 ROAS", roasFmt(roasStats.mer), `總營收 ÷ 總廣告費${ratioUpTo ? `，下面都${ratioUpTo}` : ""}`)}
              {phoneLine("網店 ROAS", roasFmt(roasStats.web), `÷ Google＋Meta，平常 ${ROAS_BENCHMARKS.web}x`, roasStats.web === null ? "" : roasStats.web >= ROAS_BENCHMARKS.web ? "up" : "down")}
              {phoneLine("蝦皮 ROAS", roasFmt(roasStats.shopee), `÷ 蝦皮廣告費，平常 ${ROAS_BENCHMARKS.shopee}x`, roasStats.shopee === null ? "" : roasStats.shopee >= ROAS_BENCHMARKS.shopee ? "up" : "down")}
              {Object.entries(roasStats.channelRoas)
                .filter(([k]) => k !== "web" && k !== "shopee")
                .map(([k, v]) => phoneLine(`${labelOf(k)} ROAS`, v > 0 ? roasFmt(v) : "還沒賣出", v > 0 ? "廣告費手動填，沒更新會偏高" : null))}
              {roasStats.unattributed > 0 && phoneLine("還沒歸類的廣告費", money(roasStats.unattributed), "還沒算進任何通路", "down")}
              <h3>
                各平台花費
                {adSpendEntries.some(([key]) => !AUTO_AD_KEYS.includes(key)) && (
                  <small>{ratioUpTo ? "打 1 號到昨天的總額" : "打整個月的總額"}</small>
                )}
              </h3>
              <div className="ph-form">
                {adSpendEntries.map(([key, value]) => (
                  <label key={key}>
                    <span>{labelOf(key)}{AUTO_AD_KEYS.includes(key) && <small>自動</small>}</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      enterKeyHint="next"
                      data-undo="1"
                      className={AUTO_AD_KEYS.includes(key) ? "auto" : undefined}
                      value={displayCell(value, `adc-${key}`)}
                      aria-label={`${labelOf(key)} 廣告費用`}
                      onChange={typeCell(`adc-${key}`, (v) => setAdSpendValue(key, v))}
                      onPaste={pasteOne((v) => setAdSpendValue(key, v))}
                      onFocus={(e) => handleCellFocus(e, `adc-${key}`)}
                      onBlur={handleCellBlur}
                      onKeyDown={phoneNextInput}
                    />
                  </label>
                ))}
                {phoneAutoNotice}
              </div>
            </>
          )
        )}
        {phoneFold(
          "orders",
          "訂單與客單價",
          <>{ordersUnknown ? "還沒填單數" : `${num(totalOrdersAllChannels)} 單，${avgUnknown ? "還有通路沒填" : `平均 ${avgOrderValueAllChannels}`}`}{ratioUpTo && <i className="ph-w">，{ratioUpTo}</i>}</>,
          () => (
            <>
              <div className="ph-orders ph-form">
                <div className="ph-order head"><span>通路</span><span>單數</span><span>客單價</span></div>
                {orderInfos.map((o) => {
                  const aov = o.hasOverride && o.count > 0 ? Math.round(o.ratioAmount / o.count) : 0;
                  return (
                    <div key={o.key} className="ph-order">
                      <span>
                        {labelOf(o.key)}
                        {autoKeys.includes(o.key) && <small>自動</small>}
                      </span>
                      <input
                        type="text"
                        inputMode="numeric"
                        enterKeyHint="next"
                        data-undo="1"
                        className={autoKeys.includes(o.key) ? "auto" : undefined}
                        value={cellDraft?.id === `ord-${o.key}` ? cellDraft.text : o.inputValue}
                        placeholder={o.missing ? "未填" : "0"}
                        aria-label={`${labelOf(o.key)} 訂單數`}
                        onFocus={() => { editSessionRef.current += 1; }}
                        onBlur={handleCellBlur}
                        onChange={typeCell(`ord-${o.key}`, (v) => setOrderOverride(o.key, v))}
                        onPaste={pasteOne((v) => setOrderOverride(o.key, v))}
                        onKeyDown={phoneNextInput}
                      />
                      <b>{aov ? `$${num(aov)}` : "—"}</b>
                    </div>
                  );
                })}
              </div>
              {phoneAutoNotice}
              {phoneLine("平均一天", avgUnknown ? "—" : `${avgDailyOrdersAllChannels} 單`)}
              {missingOrdersText && <p className="ph-note">{missingOrdersText}。</p>}
            </>
          )
        )}
        {phoneFold(
          "goal",
          "年度目標與 LINE 摘要",
          annualTarget > 0 ? <>目標 {money(annualTarget)}{ytd > 0 && <i className="ph-w">{gapToAnnual > 0 ? `，還差 ${money(gapToAnnual)}` : "，已經超過"}</i>}</> : "還沒有營收資料",
          () => (
            <>
              {/* 還差多少標題下面就有；最窄的手機標題排不下，才在這裡寫 */}
              {annualTarget > 0 && (gapToAnnual <= 0 ? phoneLine("已超過年度目標", money(-gapToAnnual), null, "up") : <div className="ph-n">{phoneLine("離年度目標還差", money(gapToAnnual))}</div>)}
              {annualTarget > 0 && remainingCapacity > 0 &&
                phoneLine(
                  lastFiscalMonth ? "每天還要做" : monthNeeds ? needLabel : "每個月還要做",
                  monthNeeds ? needPctText : money(lastFiscalMonth ? needDailyAnnual : needMonthly),
                  monthNeeds
                    ? [
                        ...monthNeeds.slice(0, 3).map((m) => <i key={m.month} className="ph-need">{m.month} <b>{m.wan}萬</b></i>),
                        runningProjection && <i key="est" className="ph-need ph-w">（{runningMonthTab}照預估）</i>,
                      ]
                    : lastFiscalMonth
                    ? `剩 ${runningRemainDays} 天`
                    : `剩 ${remainLabel}，目前每月 ${money(avgMonthly)}`
                )}
              {annualTarget > 0 && ytd > 0 &&
                phoneLine(
                  yearDone ? "全年" : "預估全年",
                  projectionReady ? money(projectedAnnual) : "—",
                  !projectionReady
                    ? `滿 ${MONTH_PROJECTION_MIN_DAYS} 天後才會預估`
                    : projectedAnnual >= annualTarget
                    ? `比目標多 ${money(projectedAnnual - annualTarget)}`
                    : `比目標少 ${money(annualTarget - projectedAnnual)}`,
                  !projectionReady ? "" : projectedAnnual >= annualTarget ? "up" : "down"
                )}
              <label className="ph-line ph-rate">
                <span>目標成長率<small>去年全年 ×（1＋成長率）{prevYearOpen ? "；前一年度還沒過完，還會變" : ""}</small></span>
                <input type="text" inputMode="decimal" value={targetGrowthRate} onChange={(e) => changeGrowthRate(e.target.value)} aria-label="目標成長率（百分比）" />
                <b>%</b>
              </label>
              <h3>貼 LINE 用的摘要</h3>
              <p className="ph-brief">{briefBlocks}</p>
              <button type="button" className="ph-btn wide" onClick={copyBrief}>
                <Copy size={18} />
                {briefCopied ? "已複製 ✓" : "複製摘要"}
              </button>
            </>
          )
        )}
        <p className="ph-foot">新增通路、匯出、備份請用電腦打開。</p>
        {syncState === "error" && (
          <div className="ph-err" role="alert">
            {/* 紅條有兩種情況：打了沒存到、根本沒打但讀不到雲端。兩句話要分開，不然會以為自己打的不見了 */}
            <span>
              {dirtyRef.current || dirtyMonthsRef.current.size > 0
                ? "剛才打的還沒存到雲端"
                : "連不上雲端，數字可能不是最新的"}
            </span>
            <button type="button" className="ph-btn" onClick={retrySync}>重試</button>
          </div>
        )}
      </main>
    );
  };

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700;900&display=swap');

        /* 深色主題 2026-11-14 改版（老闆：「深色配色有點花，所以我都用淺色」）。
           原本是深藍底＋亮藍主色＋螢光綠／亮黃／桃紅等十來種高彩度顏色。改成跟淺色版同一套設計語言：
           暖灰黑底（接近 Claude 的深色介面）、主色＝米白（淺色版的主色是近黑，這裡反過來）、
           綠／紅／藍只留語意用途並降彩度。主色跟內文同色是刻意的（淺色版也是），層次靠字重與大小。
           每個顏色壓在實際底色上的對比都 ≥4.5:1（試算與實頁量測見交接檔 11-14 段） */
        :root, [data-theme="dark"] {
          --bg-deep: #1F1E1D;
          --bg-surface: #262624;
          --bg-elevated: #30302E;
          --bg-hover: #383733;
          --border: rgba(240,238,230,0.08);
          --border-bright: rgba(240,238,230,0.15);
          --field-line: rgba(240,238,230,0.22);
          --gold: #F0EEE6;
          --on-gold: #1F1E1D;
          --gold-dim: #C2C0B6;
          --gold-glow: rgba(240,238,230,0.07);
          --gold-bright: #F0EEE6;
          --text-primary: #F0EEE6;
          --text-secondary: #C2C0B6;
          --text-dim: #A6A49B;
          --green: #7DBD96;
          --green-dim: rgba(125,189,150,0.12);
          --red: #EA9485;
          --warn: #D9B36A;
          --warn-dim: rgba(217,179,106,0.12);
          --red-dim: rgba(234,148,133,0.11);
          --blue: #86B4D6;
          --blue-dim: rgba(134,180,214,0.12);
          --shadow-card: 0 1px 2px rgba(0,0,0,0.25);
          --table-border: rgba(240,238,230,0.06);
          --row-today-bg: #33322D;
          --focus-ring: rgba(240,238,230,0.45);
        }
        /* 告訴瀏覽器「這頁現在是深色」：不講的話，視窗右邊那條捲軸與下拉選單的彈出清單會照淺色畫，
           深色頁面旁邊就是一條白的。只在深色主題設，淺色版維持瀏覽器預設（不動）。
           不用 scrollbar-color——它會往下繼承，表格自己那條 6px 的細捲軸會被換成標準寬度 */
        html[data-theme="dark"] { color-scheme: dark; }

        [data-theme="light"] {
          --bg-deep: #F7F6F3;
          --bg-surface: #FFFFFF;
          --bg-elevated: #F2F1EE;
          --bg-hover: #F9F8F6;
          --border: rgba(28,28,30,0.08);
          --border-bright: rgba(28,28,30,0.14);
          --field-line: rgba(28,28,30,0.22);
          --gold: #1C1C1E;
          --on-gold: #FFFFFF;
          --gold-dim: #5C5C60;
          --gold-glow: rgba(28,28,30,0.05);
          --gold-bright: #1C1C1E;
          --text-primary: #1C1C1E;
          --text-secondary: #5C5C60;
          --text-dim: #56565C; /* 淺色輔助字：12-24 再加深一階（原 #64646B），說明小字看得清楚 */
          --green: #2D6A4F;
          --green-dim: rgba(45,106,79,0.07);
          --red: #A63228;
          --warn: #7A5C22;
          --warn-dim: rgba(138,106,46,0.12);
          --red-dim: rgba(166,50,40,0.07);
          --blue: #3A6B8F; /* 只當文字用（同步中／待今晨補數）；原 #4A7FA5 在淡藍底上 3.7:1，加深後 4.8 */
          --blue-dim: rgba(74,127,165,0.07);
          --shadow-card: 0 1px 0 rgba(28,28,30,0.06), 0 1px 3px rgba(28,28,30,0.03);
          --table-border: rgba(28,28,30,0.06);
          --row-today-bg: #F0EEE6;
          --focus-ring: rgba(28,28,30,0.3); /* 淺色聚焦框：原 5% 透明度肉眼不可見 */
        }

        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          background: var(--bg-deep);
          color: var(--text-primary);
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
        }
        button, input, select { font: inherit; }

        .mono { font-family: 'Noto Sans TC', sans-serif; }

        /* 電腦版的尺寸單位（2026-12-22 老闆：「喜歡這樣排版 但是要縮到67%」）：--u＝間距與高度、--t＝字。
           平常都是 1px；1100–1719px 的視窗（他的直立螢幕 1,200）在下面依寬度等比收小，排法才會跟主螢幕一樣 */
        .app {
          --u: 1px; --t: 1px; min-height: 100vh; background: var(--bg-deep); }
        .container { max-width: 1880px; margin: 0 auto; padding: calc(24 * var(--u)); }

        /* ── Topbar ── */
        .topbar {
          display: grid;
          grid-template-columns: minmax(0,1fr) auto;
          gap: calc(20 * var(--u));
          align-items: center;
          margin-bottom: calc(22 * var(--u));
          padding-bottom: calc(20 * var(--u));
          border-bottom: 1px solid var(--border);
        }
        .page-title {
          margin: 0;
          font-size: max(12px, calc(38 * var(--t)));
          font-weight: 900;
          letter-spacing: -0.04em;
          color: var(--text-primary);
          line-height: 1.05;
        }
        .topbar-right {
          display: flex;
          align-items: center;
          gap: calc(12 * var(--u));
          flex-wrap: wrap;
          justify-content: flex-end;
        }
        /* 年度＋月份的外包：預設不產生盒子，兩顆照舊直接排在 topbar-right 裡 */
        .selector-group { display: contents; }

        .selector-box {
          background: var(--bg-surface);
          border: 1px solid var(--border);
          border-radius: calc(12 * var(--u));
          padding: 0 calc(14 * var(--u));
          min-width: 0; display: flex; align-items: center; gap: calc(10 * var(--u)); }
        .selector-label {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t)));
          font-weight: 700;
          text-transform: none;
          letter-spacing: 0;
          color: var(--text-dim);
          margin-bottom: 0;
        }
        .selector-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: calc(10 * var(--u));
        }
        .selector-row select {
          border: none;
          outline: none;
          background: transparent;
          font-weight: 700;
          color: var(--gold);
          font-family: 'Noto Sans TC', sans-serif;
          cursor: pointer; height: max(32px, calc(48 * var(--u))); font-size: max(12px, calc(19 * var(--t))); }
        .selector-row select option {
          background: var(--bg-surface);
          color: var(--text-primary);
        }

        /* ── Sync Badge ── */
        .sync-badge {
          display: inline-flex;
          align-items: center;
          gap: calc(7 * var(--u));
          border-radius: calc(8 * var(--u));
          border: 1px solid var(--border);
          padding: calc(8 * var(--u)) calc(14 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(15 * var(--t)));
          font-weight: 600;
          background: var(--bg-surface);
          min-height: max(32px, calc(50 * var(--u)));
        }
        /* 原本 opacity:.5 → 淺色 2.1:1、深色 2.6:1，時間幾乎讀不到。
           改用字重區分主次（狀態 600、時間 400），顏色不再打折 */
        .sync-time { font-weight: 400; }
        .sync-idle { color: var(--text-dim); }
        .sync-syncing { color: var(--blue); border-color: rgba(134,180,214,0.3); background: var(--blue-dim); }
        .sync-synced { color: var(--green); border-color: rgba(125,189,150,0.3); background: var(--green-dim); }
        .sync-error { color: var(--red); border-color: rgba(239,68,68,0.3); background: var(--red-dim); }
        [data-theme="dark"] .sync-error { border-color: rgba(234,148,133,0.32); }
        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }

        /* ── Grid layouts ── */
        .grid-3 { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: calc(16 * var(--u)); margin-bottom: calc(20 * var(--u)); }
        .grid-main { display: grid; grid-template-columns: minmax(0,1fr) minmax(calc(520 * var(--u)),calc(600 * var(--u))); gap: calc(20 * var(--u)); margin-bottom: calc(20 * var(--u)); align-items: stretch; }
        .grid-2 { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: calc(20 * var(--u)); margin-bottom: calc(20 * var(--u)); }

        /* ── Card ── */
        .card {
          background: var(--bg-surface);
          border: 1px solid var(--border);
          border-radius: calc(16 * var(--u));
          box-shadow: var(--shadow-card);
        }

        /* ── KPI Card ── */
        .kpi-card {
          padding: calc(22 * var(--u)) calc(24 * var(--u));
          min-height: 0;
          position: relative;
          overflow: hidden;
        }
        .kpi-card::before {
          content: "";
          position: absolute;
          left: 0; top: 0;
          width: 100%; height: 3px;
          background: linear-gradient(90deg, var(--gold) 0%, var(--gold-dim) 50%, transparent 100%);
        }
        .kpi-card.primary::before { background: var(--gold); }
        .kpi-card.soft::before { background: var(--gold); }
        .kpi-card.neutral::before { background: var(--gold); }
        .kpi-head { display: flex; align-items: center; gap: calc(12 * var(--u)); margin-bottom: calc(10 * var(--u)); }
        .icon-box {
          width: max(32px, calc(42 * var(--u))); height: max(32px, calc(42 * var(--u)));
          display: flex; align-items: center; justify-content: center;
          background: var(--bg-elevated);
          color: var(--gold);
          border-radius: calc(10 * var(--u));
          border: 1px solid var(--border);
        }
        .kpi-title { font-size: max(12px, calc(18 * var(--t))); font-weight: 700; color: var(--text-secondary); }
        .kpi-helper { font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); margin-top: 2px; font-family: 'Noto Sans TC', -apple-system, sans-serif; }
        .kpi-value {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(50 * var(--t))); line-height: .95;
          font-weight: 700;
          letter-spacing: 0;
          color: var(--text-primary);
        }
        .kpi-card.neutral .kpi-value { color: var(--gold); }
        .kpi-main { display: flex; align-items: center; gap: calc(16 * var(--u)); }
        .kpi-main .exec-pill { flex: 0 0 auto; white-space: nowrap; }
        .kpi-delta {
          margin-top: calc(11 * var(--u));
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(18 * var(--t))); font-weight: 700;
          display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px calc(14 * var(--u));
        }
        .kpi-why, .kpi-delta small { font-size: max(15px, calc(18 * var(--t))); font-weight: 400; color: var(--text-secondary); }
        .kpi-delta small { margin-left: calc(12 * var(--u)); white-space: nowrap; }
        /* 視窗窄一點就排不下，會把卡片撐高：旁邊「去年今天」已經看得出今天差多少 */
        @media (max-width: 1899px) { .kpi-delta small { display: none; } }
        .kpi-helper b { font-weight: 700; font-size: 1.07em; line-height: 1; color: var(--text-primary); }
        .kpi-bar {
          display: flex; align-items: center; gap: calc(12 * var(--u));
          margin-top: calc(10 * var(--u)); min-height: max(20px, calc(24 * var(--u)));
          font-size: max(14px, calc(16 * var(--t))); color: var(--text-secondary); white-space: nowrap;
        }
        .kpi-bar em { font-style: normal; }
        .kpi-bar b { color: var(--text-primary); font-weight: 700; }
        .kpi-bar span::before { content: ""; display: inline-block; width: 3px; height: .85em; margin-right: 6px; border-radius: 2px; background: var(--red); vertical-align: -1px; }
        .kpi-track { position: relative; flex: 1 1 auto; min-width: 40px; height: max(8px, calc(10 * var(--u))); border-radius: 99px; background: var(--border); }
        .kpi-track i { display: block; height: 100%; border-radius: 99px; background: var(--gold); }
        .kpi-track u { position: absolute; top: -4px; bottom: -4px; width: 3px; margin-left: -1px; border-radius: 2px; background: var(--red); }
        /* 窄視窗「少在…」會排到第二行：每個月都留兩行，換月份下面才不會跳；標籤放不下就換行，不可切掉 */
        @media (min-width: 601px) and (max-width: 1099px) {
          .kpi-card.soft .kpi-delta { min-height: 3.2em; align-content: flex-start; }
          .kpi-main { flex-wrap: wrap; row-gap: 8px; }
          .kpi-bar { flex-wrap: wrap; justify-content: space-between; row-gap: 6px; }
          .kpi-track { order: 1; flex: 1 0 100%; }
        }
        .kpi-delta.green { color: var(--green); }
        .kpi-delta.red { color: var(--red); }
        .kpi-delta.gray { color: var(--text-dim); }
        .kpi-delta.muted { color: var(--text-dim); }

        /* ── Section Card ── */
        .section-card { padding: calc(24 * var(--u)); min-width: 0; }
        .section-header { display: flex; justify-content: space-between; gap: calc(16 * var(--u)); align-items: flex-start; margin-bottom: calc(16 * var(--u)); }
        .section-title-row { display: flex; align-items: center; gap: calc(8 * var(--u)); color: var(--gold); }
        .section-title-row h2 { margin: 0; font-size: max(12px, calc(20 * var(--t))); font-weight: 800; color: var(--text-primary); }
        .section-header p { margin: calc(5 * var(--u)) 0 0; font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); font-family: 'Noto Sans TC', -apple-system, sans-serif; }

        /* 自動/手動欄位標示與提醒 */
        .auto-chip {
          display: inline-block;
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(14 * var(--t))); font-weight: 700;
          letter-spacing: 0;
          color: var(--text-dim);
          border: 1px solid var(--border-bright);
          border-radius: calc(5 * var(--u));
          padding: 0 calc(6 * var(--u));
          margin-left: calc(6 * var(--u));
          vertical-align: 2px;
        }
        .auto-chip.manual { color: var(--gold); border-color: var(--gold-dim); }
        .auto-warn {
          display: flex; align-items: center; gap: calc(10 * var(--u));
          border: 1px solid rgba(251,191,36,0.35);
          background: rgba(251,191,36,0.08);
          border-radius: calc(10 * var(--u));
          padding: calc(10 * var(--u)) calc(14 * var(--u));
          margin-bottom: calc(10 * var(--u));
          font-size: max(12px, calc(16 * var(--t))); color: var(--text-secondary);
          line-height: 1.6;
        }
        .auto-warn button {
          margin-left: auto; border: 1px solid var(--border);
          background: var(--bg-surface); border-radius: calc(6 * var(--u));
          padding: calc(9 * var(--u)) calc(14 * var(--u)); cursor: pointer; color: var(--text-primary);
          font-size: max(12px, calc(15 * var(--t))); flex: 0 0 auto; white-space: nowrap;
        }
        .sync-retry {
          border: none; background: none; cursor: pointer;
          color: inherit; font: inherit; font-size: max(12px, calc(16 * var(--t)));
          text-decoration: underline; padding: 0 calc(6 * var(--u)); min-height: calc(40 * var(--u)); margin: calc(-8 * var(--u)) 0; }

        .chip {
          display: inline-flex; align-items: center; gap: calc(7 * var(--u));
          border-radius: calc(8 * var(--u)); border: 1px solid var(--border);
          background: var(--bg-elevated);
          padding: calc(8 * var(--u)) calc(12 * var(--u)); font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(16 * var(--t))); font-weight: 700; color: var(--gold);
          /* 不折行（原本只有手機層有）：旁邊的通路下拉寬度跟著最長的通路名稱走，
             名稱一長，601px 上下這顆就被擠成一個字一行的直書 */
          white-space: nowrap;
        }

        /* 說明小字深一階（手機版不套這個容器裡的規則） */
        .container { --text-dim: #45454B; --text-secondary: #4A4A50; }
        [data-theme="dark"] .container { --text-dim: #BAB8AE; --text-secondary: #CDCBC1; }
        /* ── Trend Layout ── */
        /* 左卡與右卡底部切齊：圖表固定 380 不長高，
           右側統計卡欄以 space-between 分散、最後一張貼齊卡底 */
        .trend-card { display: flex; flex-direction: column; }
        .trend-card .trend-layout { flex: 1 1 auto; }
        .trend-layout { display: grid; grid-template-columns: minmax(0,1fr) calc(290 * var(--u)); gap: calc(20 * var(--u)); min-width: 0; }
        .trend-chart-col { display: flex; flex-direction: column; min-width: 0; }
        .tab-btn {
          border: 1px solid var(--border); border-radius: calc(8 * var(--u));
          padding: 0 calc(14 * var(--u)); font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(16 * var(--t))); font-weight: 700; cursor: pointer;
          background: var(--bg-elevated); color: var(--text-dim);
          transition: .16s ease; white-space: nowrap; flex: 0 0 auto; min-height: max(32px, calc(44 * var(--u))); }
        .tab-btn:hover { background: var(--bg-hover); color: var(--text-secondary); border-color: var(--border-bright); }
        .tab-btn.active {
          background: var(--gold);
          color: var(--on-gold);
          border-color: var(--gold);
        }
        .tab-year { align-self: center; padding: 0 calc(2 * var(--u)) 0 calc(6 * var(--u)); font-size: max(12px, calc(15 * var(--t))); font-weight: 700; color: var(--text-dim); white-space: nowrap; }
        .lg { display: inline-block; width: 14px; height: 14px; margin: 0 6px 0 0; border-radius: 3px; vertical-align: -2px; }
        .lg.line { height: 3px; vertical-align: 4px; background: var(--text-primary); }
        .lg.next { border: 1.5px dashed var(--text-dim); }
        .lg.goal { height: 0; border-top: 2px dashed var(--text-dim); border-radius: 0; vertical-align: 4px; }
        .lg-item { margin-right: 16px; white-space: nowrap; }
        /* 高度跟著左邊圖表的上限走（圖表 520＋上緣 4），三張卡的底跟圖表切齊；圖表上限改了這裡要一起改 */
        .right-stack { display: flex; flex-direction: column; gap: calc(12 * var(--u)); justify-content: space-between; min-width: 0; min-height: min-content; max-height: calc(524 * var(--u)); }
        .stat-soft {
          border-radius: calc(14 * var(--u)); padding: calc(16 * var(--u)) calc(16 * var(--u)) calc(16 * var(--u)) calc(20 * var(--u));
          border: 1px solid var(--border);
          background: var(--bg-elevated);
          min-width: 0;
          position: relative;
          overflow: hidden;
        }
        .stat-soft::before {
          content: "";
          position: absolute;
          left: 0; top: 0;
          width: 3px; height: 100%;
          border-radius: calc(14 * var(--u)) 0 0 calc(14 * var(--u));
          background: var(--border);
        }
        .stat-label { display: flex; align-items: center; gap: calc(7 * var(--u)); font-size: max(12px, calc(16 * var(--t))); font-weight: 700; color: var(--text-secondary); }
        .stat-value {
          margin-top: calc(6 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(28 * var(--t))); font-weight: 700; color: var(--text-primary);
          letter-spacing: 0; overflow-wrap: anywhere;
        }
        .stat-note { margin-top: calc(5 * var(--u)); font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); font-family: 'Noto Sans TC', -apple-system, sans-serif; line-height: 1.5; }

        /* ── Executive Summary ── */
        /* 右卡底部對齊：摘要卡彈性吸收多餘高度，讓目標成長/年度配速
           貼齊卡片底部（與左欄最後一張統計卡切齊） */
        .exec-card { display: flex; flex-direction: column; }
        .exec-card .exec-summary { flex: 1 1 auto; }
        .exec-summary { display: flex; flex-direction: column; gap: calc(10 * var(--u)); min-width: 0; }
        .exec-summary .exec-brief.open { flex: 1 1 auto; }
        /* 摘要收著時，多出來的高度分給上面那一大格和最下面兩格，底部照樣跟左邊切齊 */
        .exec-summary:has(.exec-brief:not(.open)) .exec-hero { flex: 1 1 auto; display: flex; flex-direction: column; justify-content: space-between; }
        .exec-summary:has(.exec-brief:not(.open)) .exec-side { flex: 1 1 auto; }
        .exec-brief:not(.open) .exec-brief-head { margin-bottom: 0; }
        .exec-hero {
          border: 1px solid var(--border); border-radius: calc(16 * var(--u));
          padding: calc(16 * var(--u)); background: var(--bg-elevated);
          min-width: 0;
        }
        .exec-hero-top { display: flex; justify-content: space-between; align-items: flex-start; gap: calc(12 * var(--u)); }
        .exec-hero-value {
          margin-top: calc(6 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(38 * var(--t))); line-height: .95; font-weight: 700;
          color: var(--gold-bright); letter-spacing: 0; overflow-wrap: anywhere;
        }
        .exec-pill {
          border-radius: calc(8 * var(--u)); padding: calc(6 * var(--u)) calc(12 * var(--u));
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(16 * var(--t))); font-weight: 700;
          border: 1px solid var(--border);
          background: var(--bg-surface); color: var(--text-dim);
        }
        .exec-pill.good { background: var(--green-dim); border-color: rgba(125,189,150,0.3); color: var(--green); }
        .exec-pill.warn { background: rgba(217,179,106,0.12); border-color: rgba(217,179,106,0.3); color: #D9B36A; }
        .exec-pill.bad { background: var(--red-dim); border-color: var(--red-dim); color: var(--red); }
        .exec-pill.neutral { background: var(--bg-surface); border-color: var(--border); color: var(--text-dim); }
        .exec-hero-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: calc(8 * var(--u)); margin-top: calc(10 * var(--u)); }
        .exec-mini-stat {
          border: 1px solid var(--border); background: var(--bg-surface);
          border-radius: calc(12 * var(--u)); padding: calc(10 * var(--u)) calc(14 * var(--u)); min-width: 0;
        }
        /* 只剩一格（年度目標上面大卡已經有）：名稱在左、金額在右，一行就好 */
        .exec-mini-stat:only-child { grid-column: 1 / -1; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 8px; }
        .exec-mini-label {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); font-weight: 700; color: var(--text-dim);
          letter-spacing: 0; text-transform: none;
        }
        .exec-mini-value {
          margin-top: 2px;
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(20 * var(--t))); font-weight: 700; color: var(--text-primary);
          letter-spacing: 0; overflow-wrap: anywhere;
        }
        .exec-side { display: grid; grid-template-columns: 1fr 1fr; gap: calc(10 * var(--u)); min-width: 0; }
        .exec-brief {
          border: 1px solid var(--border);
          background: var(--bg-surface);
          border-radius: calc(16 * var(--u));
          padding: calc(14 * var(--u)) calc(16 * var(--u));
          min-width: 0;
        }
        .exec-brief-head {
          display: flex; justify-content: space-between;
          align-items: center; gap: calc(10 * var(--u)); margin-bottom: calc(6 * var(--u));
        }
        .exec-brief-head .summary-label { margin-right: auto; }
        .exec-brief-head .btn-add { padding: 0 calc(14 * var(--u)); }
        .exec-brief-text {
          font-size: max(12px, calc(16 * var(--t)));
          line-height: 1.5;
          color: var(--text-secondary);
          white-space: pre-line;
          overflow-wrap: anywhere;
          display: flex; flex-wrap: wrap; gap: calc(8 * var(--u)) calc(28 * var(--u));
        }
        .summary-box {
          background: var(--bg-elevated);
          border: 1px solid var(--border);
          border-radius: calc(16 * var(--u)); padding: calc(14 * var(--u)) calc(16 * var(--u)); min-width: 0;
        }
        .summary-box.light { background: var(--bg-surface); }
        .summary-label {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); font-weight: 700; color: var(--text-dim);
          letter-spacing: 0; text-transform: none;
        }
        .summary-inline { display: flex; align-items: end; gap: calc(8 * var(--u)); margin-top: calc(8 * var(--u)); }
        .summary-value {
          margin-top: calc(8 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(32 * var(--t))); line-height: .98; font-weight: 700;
          color: var(--text-primary); letter-spacing: 0;
          overflow-wrap: anywhere;
        }
        .summary-value.soft { color: var(--text-secondary); font-size: max(12px, calc(25 * var(--t))); font-weight: 700; line-height: 1.02; word-break: break-word; }
        .need-row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: calc(4 * var(--u)) calc(8 * var(--u)); max-width: calc(250 * var(--u)); }
        .need-row span { white-space: nowrap; }
        .need-row small { display: block; margin-bottom: calc(2 * var(--u)); font-size: max(13px, calc(15 * var(--t))); font-weight: 500; line-height: 1.2; color: var(--text-dim); }
        .need-row i { font-style: normal; font-size: .7em; margin-left: 1px; }
        .summary-note { margin-top: calc(6 * var(--u)); font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); line-height: 1.5; }

        /* ── Input ── */
        .input {
          height: max(32px, calc(44 * var(--u))); border-radius: calc(10 * var(--u));
          border: 1px solid var(--border);
          background: var(--bg-deep);
          padding: 0 calc(12 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(17 * var(--t))); font-weight: 600;
          color: var(--text-primary);
          outline: none; width: 100%;
          transition: .16s ease; min-width: 0;
        }
        .input:focus {
          border-color: var(--gold-dim);
          box-shadow: 0 0 0 2px var(--focus-ring);
        }
        .input::placeholder { color: var(--text-dim); }

        /* ── Pie Layout ── */
        .pie-layout { display: grid; grid-template-columns: calc(290 * var(--u)) minmax(0,1fr); align-items: center; gap: calc(24 * var(--u)); }
        .pie-wrap { position: relative; width: calc(280 * var(--u)); height: calc(280 * var(--u)); margin: 0 auto; }
        .pie-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none; }
        .pie-center .big {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(22 * var(--t))); font-weight: 700; color: var(--gold); /* 17px×最長金額 ≈110px，不會溢出 124px 圓心 */
          letter-spacing: 0;
        }
        .pie-small { font-size: 13px; font-weight: 700; fill: var(--text-dim); }
        .has-data .pie-small { font-size: max(13px, calc(15 * var(--t))); }
        .pie-center .small { margin-top: calc(4 * var(--u)); font-size: max(12px, calc(15 * var(--t))); color: var(--text-dim); font-weight: 700; letter-spacing: 0; text-transform: none; }
        /* 2026-11-13：圖表裡的 SVG 元素可以被聚焦（滑鼠點一下、或按 Tab），瀏覽器會沿著它的外框畫一個
           黑色（深色主題是白色）方框。線上跑的是 recharts 3.8：它把每一層都做成可聚焦的，所以點一下長條，
           黑框會框住「整排長條」；點圓餅則框住整個圓餅。兩張圖都沒有要用鍵盤操作的東西，焦點框一律關掉。
           JSX 那邊兩張圖另外關 accessibilityLayer（見趨勢圖的註解），圓餅再加 rootTabIndex={-1}
           （recharts 2 的 Tab 停點在這裡），讓 Tab 不停在圖上 */
        .recharts-wrapper :focus { outline: none; }
        /* 趨勢圖提示框的保險：游標離開圖表、或在圖表外面按下（含觸控）時，JS 會在外框加上 tip-off
           （原因見 trendBoxRef 那段 useEffect 的註解）。提示框、那條直線、線上的圓點一起藏 */
        .trend-chart-box.tip-off .recharts-tooltip-wrapper,
        .trend-chart-box.tip-off .recharts-tooltip-cursor,
        .trend-chart-box.tip-off .recharts-active-dot { visibility: hidden !important; }
        .pie-empty {
          position: absolute; inset: 0;
          display: flex; flex-direction: column;
          align-items: center; justify-content: center; gap: calc(6 * var(--u));
          border: 2px dashed var(--border-bright);
          border-radius: 999px;
          color: var(--text-secondary);
          font-size: max(12px, calc(17 * var(--t))); font-weight: 700;
          text-align: center; padding: calc(30 * var(--u));
        }
        .pie-empty span {
          font-size: max(12px, calc(15 * var(--t))); font-weight: 600;
          color: var(--text-dim);
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
        }
        .rank-empty {
          /* 手機與平板的排名清單是兩欄格線，不橫跨的話這段說明只佔半邊、擠成七行 */
          grid-column: 1 / -1;
          border: 1px dashed var(--border-bright);
          border-radius: calc(12 * var(--u));
          padding: calc(18 * var(--u)) calc(16 * var(--u));
          color: var(--text-dim);
          font-size: max(12px, calc(16 * var(--t))); line-height: 1.7;
        }

        .rank-list { display: flex; flex-direction: column; gap: calc(8 * var(--u)); }
        .rank-item {
          display: flex; justify-content: space-between; align-items: center; gap: calc(12 * var(--u));
          padding: calc(12 * var(--u)) calc(16 * var(--u)); border-radius: calc(12 * var(--u));
          background: var(--bg-elevated); border: 1px solid var(--border);
        }
        /* 右邊四張卡、通路排行把高度填滿，不留大空隙 */
        .right-stack .stat-soft { flex: 1 1 auto; display: flex; flex-direction: column; justify-content: center; }
        .section-card:has(> .pie-layout) { display: flex; flex-direction: column; }
        .section-card > .pie-layout { flex: 1 1 auto; align-items: stretch; }
        /* 行銷成本比隔壁矮的時候，各平台那幾格一起長高，不在底下留一截空白 */
        .section-card:has(> .cost-list) { display: flex; flex-direction: column; }
        .section-card > .cost-list { flex: 1 1 auto; grid-auto-rows: 1fr; }
        .section-card > .cost-list > .cost-item { display: flex; flex-direction: column; justify-content: center; }
        .pie-layout > .pie-wrap { align-self: center; }
        .rank-item { flex: 1 1 auto; max-height: calc(120 * var(--u)); }
        .rank-left { display: flex; align-items: center; gap: calc(10 * var(--u)); min-width: 0; }
        .dot { width: calc(12 * var(--u)); height: calc(12 * var(--u)); border-radius: calc(4 * var(--u)); display: inline-block; flex: 0 0 auto; }
        .rank-name { font-weight: 700; font-size: max(12px, calc(18 * var(--t))); }
        .rank-right { text-align: right; }
        .rank-right .v1 { font-family: 'Noto Sans TC', sans-serif; font-weight: 700; color: var(--text-primary); font-size: max(12px, calc(20 * var(--t))); }
        .rank-right .v2 { font-family: 'Noto Sans TC', sans-serif; font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); white-space: nowrap; }
        .rank-yoy { margin-left: calc(10 * var(--u)); }
        .rank-yoy b { font-weight: 700; }
        .rank-yoy .up { color: var(--green); }
        .rank-yoy .down { color: var(--red); }
        /* 電腦版（1100px 以上，程式判斷 isDesk 才加 desk／has-data）。最矮高度＝換月份時下面的表格不要上下跑 */
        .section-card > .pie-layout.desk { min-height: max(401px, calc(502 * var(--u))); }
        /* 圓環圖放大放左上，前幾名在右邊、剩下的兩個一排接在下面（2026-12-24 老闆點頭，直立螢幕先做、主螢幕接著照做；
           原本圓環小小一顆，上下各空一大塊，通路多的月份這一排還會變高） */
        .pie-layout.has-data { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: minmax(0, 1fr); gap: calc(8 * var(--u)); }
        .has-data > .rank-list { display: contents; }
        .has-data > .pie-wrap { grid-column: 1; grid-row: 1 / span var(--donut-rows); width: 100%; height: 100%; align-self: stretch; contain: size; }
        .has-data .pie-center .big { font-size: max(16px, calc(26 * var(--u))); }
        .has-data .rank-item { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: center; gap: calc(4 * var(--u)) calc(8 * var(--u)); height: 100%; min-height: 0; align-self: center; padding: 3px calc(14 * var(--u)); }
        .has-data .rank-right { display: contents; }
        .has-data .rank-right .v2 { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 6px; }
        .has-data .rank-yoy { margin-left: 0; }
        /* 小通路排成同一排，放在圓環跟前幾名下面（2026-12-24 老闆點頭；原本第 5 名在左下、第 6 名又跳回右邊） */
        .pie-layout.has-small { grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); grid-template-rows: repeat(var(--donut-rows), minmax(0, 1fr)); grid-auto-rows: auto; }
        .has-small > .pie-wrap { grid-column: 1 / span var(--half); }
        .has-small .rank-item { grid-column: span var(--half); max-height: calc(160 * var(--u)); }
        .has-small .rank-item.is-small { grid-column: span 2; max-height: none; min-height: calc(94 * var(--u)); }
        .stack .rank-item.is-small { padding: calc(8 * var(--u)) calc(9 * var(--u)); }
        .stack .is-small .rank-left { grid-column: 1 / -1; gap: calc(6 * var(--u)); }
        .stack .is-small .rank-label { min-width: 0; }
        .stack .is-small .rank-name { overflow-wrap: anywhere; }
        .stack .is-small .v1 { text-align: left; }
        .stack .is-small .rank-right .v2 { display: contents; }
        .stack .is-small .rank-pct, .stack .is-small .rank-yoy { font-size: max(13px, calc(16 * var(--t))); color: var(--text-dim); white-space: nowrap; }
        .stack .is-small .rank-pct { align-self: center; }
        .stack .is-small .rank-yoy { grid-column: 1 / -1; }

        /* ── ROAS Strip ── */
        .roas-strip {
          display: grid;
          grid-template-columns: repeat(auto-fit,minmax(calc(170 * var(--u)),1fr));
          gap: calc(10 * var(--u));
          margin-bottom: calc(12 * var(--u));
        }
        .roas-box {
          border: 1px solid var(--border);
          background: var(--bg-elevated);
          border-radius: calc(12 * var(--u));
          padding: calc(12 * var(--u)) calc(14 * var(--u));
          min-width: 0;
        }
        .roas-label {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); font-weight: 700;
          color: var(--text-dim);
          text-transform: none; letter-spacing: 0;
        }
        .roas-value {
          margin-top: calc(4 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(26 * var(--t))); font-weight: 700;
          color: var(--gold);
          letter-spacing: 0;
          overflow-wrap: anywhere;
        }
        .stat-note, .summary-note, .roas-note { white-space: pre-line; }
        .roas-note {
          margin-top: 3px;
          font-size: max(12px, calc(16 * var(--t)));
          color: var(--text-dim);
          font-family: 'Noto Sans TC', -apple-system, sans-serif; line-height: 1.5; }
        .roas-vs { margin-top: 2px; font-size: max(12px, calc(16 * var(--t))); line-height: 1.5; font-weight: 600; color: var(--text-primary); }
        .roas-vs .up { color: var(--green); }
        .roas-vs .down { color: var(--red); }
        /* 中間那張有的月份兩行、有的一行：一律留兩行，換月份時下面才不會跳 */
        .right-stack > :nth-child(2) .stat-note { min-height: 3em; }
        .roas-value.soft { color: var(--text-dim); }
        .roas-value.text { font-family: 'Noto Sans TC', -apple-system, sans-serif; font-size: max(14px, calc(20 * var(--t))); line-height: calc(37 * var(--t)); color: var(--text-secondary); }
        /* 最後一排缺一格時，第一格（整體）佔兩格，不留洞 */
        .roas-strip > :first-child:nth-last-child(4n + 3) { grid-column: span 2; }
        .roas-value.good { color: var(--green); }
        .roas-value.bad { color: var(--red); }

        /* ── Cost List ── */
        .cost-total { text-align: right; }
        .cost-total strong { display: block; font-size: max(12px, calc(28 * var(--t))); font-weight: 700; line-height: 1.15; color: var(--gold); }
        .cost-total span { font-size: max(14px, calc(16 * var(--t))); color: var(--text-secondary); white-space: nowrap; }
        .cost-list { display: grid; gap: calc(10 * var(--u)); grid-template-columns: repeat(auto-fit,minmax(calc(380 * var(--u)),1fr)); }
        .cost-item { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: calc(14 * var(--u)); padding: calc(14 * var(--u)); }
        .cost-head { display: flex; justify-content: space-between; gap: calc(12 * var(--u)); align-items: center; margin-bottom: calc(10 * var(--u)); }
        .cost-title { font-weight: 800; color: var(--text-primary); font-size: max(12px, calc(17 * var(--t))); }
        .cost-sub { font-family: 'Noto Sans TC', -apple-system, sans-serif; font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); margin-top: 3px; }
        .inline-actions { display: flex; align-items: center; gap: calc(6 * var(--u)); flex: 0 0 auto; }
        .icon-btn {
          border: 1px solid var(--border);
          background: var(--bg-surface);
          color: var(--text-dim);
          border-radius: calc(8 * var(--u)); padding: calc(12 * var(--u)); cursor: pointer;
          transition: .16s ease; flex: 0 0 auto;
        }
        /* 垃圾桶放在名稱那一行、平常淡淡的，不要緊貼著要打字的格子 */
        .icon-btn.ghost { padding: calc(7 * var(--u)); margin: calc(-6 * var(--u)) 0 calc(-6 * var(--u)) auto; border-color: transparent; background: none; line-height: 0; opacity: .5; }
        .icon-btn.ghost:hover, .icon-btn.ghost:focus-visible { opacity: 1; background: var(--red-dim); color: var(--red); }
        .order-row .icon-btn.ghost { margin: 0; }
        .icon-btn:hover { background: var(--red-dim); color: var(--red); border-color: rgba(239,68,68,0.3); }
        .progress { height: calc(8 * var(--u)); background: var(--bg-deep); border-radius: 3px; overflow: hidden; }
        .progress > div { height: 100%; background: var(--gold-dim); border-radius: 3px; transition: width .3s ease; }

        /* ── Big Table Section ── */
        .big-table-card { overflow: hidden; }
        .big-header {
          display: grid; grid-template-columns: minmax(0,1fr) auto;
          gap: calc(20 * var(--u)); align-items: start;
          padding: calc(24 * var(--u)); border-bottom: 1px solid var(--border);
        }
        .big-header-title { display: flex; align-items: center; gap: calc(10 * var(--u)); }
        .big-header-title h2 {
          margin: 0;
          font-size: max(12px, calc(28 * var(--t))); font-weight: 900; letter-spacing: -0.03em;
        }
        .big-header-note { margin-top: calc(5 * var(--u)); font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); font-family: 'Noto Sans TC', -apple-system, sans-serif; }
        .big-header-right { text-align: right; min-width: calc(300 * var(--u)); }
        .header-actions {
          display: flex;
          gap: calc(6 * var(--u));
          justify-content: flex-end;
          flex-wrap: wrap;
          margin-bottom: calc(8 * var(--u));
        }

        .work-grid { display: grid; grid-template-columns: calc(390 * var(--u)) minmax(0,1fr); gap: calc(24 * var(--u)); padding: calc(24 * var(--u)); }
        /* 左欄（廣告投放＋訂單管理）。原本寫在 inline style，平板層要改排法才搬進來 */
        .work-side { display: flex; flex-direction: column; gap: calc(14 * var(--u)); min-width: 0; }

        /* ── Sidebar ── */
        .sidebar-box {
          border: 1px solid var(--border);
          border-radius: calc(16 * var(--u)); background: var(--bg-elevated);
          padding: calc(16 * var(--u));
        }
        .sidebar-box.white { background: var(--bg-surface); }
        .sidebar-head { display: flex; justify-content: space-between; align-items: center; gap: calc(10 * var(--u)); margin-bottom: calc(12 * var(--u)); }
        .sidebar-title { display: flex; align-items: center; gap: calc(7 * var(--u)); font-size: max(12px, calc(18 * var(--t))); font-weight: 800; color: var(--text-secondary); }
        .spend-auto { margin: calc(-4 * var(--u)) 0 calc(12 * var(--u)); font-size: max(14px, calc(16 * var(--t))); line-height: 1.5; color: var(--text-dim); }
        .spend-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(calc(160 * var(--u)),1fr)); gap: calc(10 * var(--u)); }
        .mini-card {
          background: var(--bg-surface);
          border: 1px solid var(--border);
          border-radius: calc(12 * var(--u)); padding: calc(10 * var(--u)); min-width: 0;
        }
        .mini-label { font-size: max(12px, calc(16 * var(--t))); font-weight: 700; color: var(--text-dim); margin-bottom: calc(5 * var(--u)); text-transform: none; letter-spacing: 0; display: flex; align-items: center; min-height: calc(28 * var(--u)); }
        .mini-row { display: flex; align-items: center; gap: calc(5 * var(--u)); }
        /* 側欄廣告費那格只有 80px 寬，左右內距各 12px 時只放得下 6 個字元；
           月廣告費破十萬（103,422＝7 個字元）尾數就被切掉一點。內距收成 8px，放得下 7 個字元 */
        .mini-row .input { padding: 0 calc(8 * var(--u)); }

        .btn-add {
          border: 1px solid var(--border);
          background: var(--bg-surface);
          color: var(--gold);
          border-radius: calc(8 * var(--u)); padding: 0 calc(14 * var(--u));
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(16 * var(--t))); font-weight: 700;
          display: inline-flex; align-items: center; gap: calc(5 * var(--u));
          cursor: pointer; transition: .16s ease; flex: 0 0 auto; min-height: max(32px, calc(44 * var(--u))); }
        .btn-add:hover { background: var(--gold-glow); border-color: var(--gold-dim); }
        .btn-add.solid { background: var(--gold); border-color: var(--gold); color: var(--on-gold); }
        .btn-add.solid:hover { opacity: .88; background: var(--gold); border-color: var(--gold); }
        .btn-add:disabled { opacity: .35; cursor: not-allowed; }
        .btn-add:disabled:hover { background: var(--bg-surface); border-color: var(--border); }

        .orders-head { display: flex; justify-content: space-between; align-items: center; gap: calc(10 * var(--u)); margin-bottom: calc(14 * var(--u)); }
        /* 每一列都是獨立的 grid：欄寬若讓內容決定（fr 的下限是內容寬、最後一欄 auto），
           各列會各算各的——表頭最後一欄是空的（0px）、資料列是 28px，「ORDERS／AOV」
           兩個欄名就比底下的格子偏右 10–20px；客單價位數多的那列又比別列寬 3px。
           改成固定比例＋最後一欄定寬，表頭與每一列才會對在同一條線上（2026-11-13） */
        .orders-table-head, .order-row {
          display: grid;
          grid-template-columns: minmax(0,1.15fr) minmax(0,1fr) minmax(0,1fr);
          gap: calc(8 * var(--u)); align-items: center;
        }
        /* 按了「管理」才多出垃圾桶那一欄 */
        .managing .orders-table-head, .managing .order-row { grid-template-columns: minmax(0,1.15fr) minmax(0,1fr) minmax(0,1fr) calc(44 * var(--u)); }
        .orders-table-head {
          border-top: 1px solid var(--border); padding-top: calc(14 * var(--u));
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); text-transform: none;
          letter-spacing: 0; color: var(--text-dim); font-weight: 700;
        }
        .order-list { display: flex; flex-direction: column; gap: calc(8 * var(--u)); margin-top: calc(8 * var(--u)); }
        .order-row .channel-name { font-size: max(12px, calc(16 * var(--t))); font-weight: 800; color: var(--text-secondary); min-width: 0; }
        .fixed-badge { width: calc(44 * var(--u)); height: 1px; }

        .sidebar-title small { font-size: max(12px, calc(16 * var(--t))); font-weight: 600; color: var(--text-dim); }
        .orders-stats {
          display: grid; grid-template-columns: repeat(2,minmax(0,1fr));
          gap: calc(10 * var(--u)); border-top: 1px solid var(--border);
          padding-top: calc(14 * var(--u)); margin-top: calc(14 * var(--u));
        }
        .stat-box {
          border: 1px solid var(--border);
          background: var(--bg-deep);
          border-radius: calc(14 * var(--u)); padding: calc(12 * var(--u)) calc(14 * var(--u)); min-width: 0;
        }
        .stat-box .s1 {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); font-weight: 700; color: var(--text-dim);
          text-transform: none; letter-spacing: 0;
        }
        .stat-box .s2 {
          margin-top: calc(5 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(27 * var(--t))); font-weight: 700; color: var(--gold);
          letter-spacing: 0; overflow-wrap: anywhere;
        }

        /* ── Toolbar ── */
        .toolbar { display: flex; justify-content: space-between; gap: calc(12 * var(--u)); align-items: center; margin-bottom: calc(14 * var(--u)); flex-wrap: wrap; }
        .toolbar-left {
          display: flex; flex-wrap: wrap; align-items: center; gap: calc(6 * var(--u));
          overflow-x: visible; overflow-y: visible;
          scrollbar-width: none; min-width: 0;
        }
        .toolbar-left::-webkit-scrollbar { display: none; }
        .field-box {
          display: flex; align-items: center; gap: calc(6 * var(--u));
          border: 1px solid var(--border);
          background: var(--bg-elevated);
          border-radius: calc(10 * var(--u)); padding: 0 calc(12 * var(--u)); flex: 0 0 auto; min-height: max(32px, calc(44 * var(--u))); }
        .field-box span {
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(15 * var(--t))); font-weight: 700; color: var(--text-dim);
        }
        .field-box select, .field-box input { border: none; outline: none; background: transparent; color: var(--text-primary); }
        /* 2026-11-13：裡面的下拉／輸入框自己的 outline 被拿掉了，原本聚焦完全沒有提示——
           按 Tab 不知道停在哪一顆、點「搜尋日期」也看不出已經可以打字。聚焦時整個框亮起，
           樣式跟表格輸入格（.cell-input:focus）一致 */
        .field-box:focus-within,
        .selector-box:focus-within {
          border-color: var(--gold-dim);
          box-shadow: 0 0 0 2px var(--focus-ring);
        }
        .field-box select {
          font-family: 'Noto Sans TC', sans-serif;
          font-weight: 700; color: var(--gold); cursor: pointer; font-size: max(12px, calc(17 * var(--t))); height: max(32px, calc(42 * var(--u))); }
        .field-box select option { background: var(--bg-surface); color: var(--text-primary); }
        /* 旁邊已經有自繪箭頭（ChevronDown）的下拉：拿掉瀏覽器原生的那顆，否則一個選單兩個箭頭
           （原本只在手機層處理，桌機一直是雙箭頭，2026-11-13 改成全寬度一致）。
           自繪箭頭是獨立的 svg，點它本來不會開選單——把下拉的可點範圍用 padding 往右延伸、
           再用負 margin 收回版位，蓋住箭頭；箭頭本身設成不吃點擊。
           :has() 不支援的舊瀏覽器整組略過，退回原生雙箭頭，功能不受影響 */
        .field-box select:has(+ svg),
        .selector-row select:has(+ svg) {
          appearance: none; -webkit-appearance: none;
          flex: 1 1 auto;
          padding-right: 24px; margin-right: -24px;
          position: relative; z-index: 1;
        }
        .field-box select:has(+ svg) + svg,
        .selector-row select:has(+ svg) + svg { pointer-events: none; flex: 0 0 auto; }
        /* 去掉原生箭頭後，下拉的字寬＝最長選項的字寬、一點餘裕都沒有（年份 4 碼 38.4px）。
           字型晚一步載入或瀏覽器進位不同就會切掉尾巴（手機上看過顯示成「20」）。
           下限＝4 碼＋6px 餘裕＋上面那 24px 右內距 */
        .field-box select:has(+ svg) { min-width: calc(4ch + 30px); }
        .field-box input { min-width: calc(110 * var(--u)); font-family: 'Noto Sans TC', sans-serif; font-size: max(12px, calc(16 * var(--t))); height: max(32px, calc(42 * var(--u))); }
        .field-box input::placeholder { color: var(--text-dim); }

        /* ── Day-range bar ── */
        .range-bar {
          display: flex; flex-wrap: wrap; gap: calc(8 * var(--u));
          align-items: center; margin-bottom: calc(12 * var(--u));
        }
        .range-bar .tab-btn { padding: 0 calc(16 * var(--u)); }
        .range-compare {
          margin-left: auto;
          display: flex; flex-wrap: wrap; gap: calc(4 * var(--u)) calc(26 * var(--u)); align-items: center;
        }
        .range-chip {
          display: inline-flex; align-items: center; gap: calc(6 * var(--u));
          padding: calc(3 * var(--u)) 0;
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(17 * var(--t))); font-weight: 600; color: var(--text-secondary);
        }
        .range-group { flex: 0 0 100%; display: flex; flex-wrap: wrap; gap: inherit; min-width: 0; }
        .range-tail { align-self: center; font-size: max(12px, calc(16 * var(--t))); color: var(--text-dim); white-space: nowrap; }
        .range-chip strong { color: var(--text-primary); font-weight: 800; }
        .range-chip .up { color: var(--green); }
        .range-chip .down { color: var(--red); }
        /* ── Weekday badge ── */
        .weekday-badge {
          display: inline-block;
          margin-left: calc(6 * var(--u));
          font-size: max(12px, calc(15 * var(--t)));
          font-weight: 700;
          color: var(--text-dim);
        }
        .weekday-badge.weekend { color: #D9B36A; }
        [data-theme="light"] .weekday-badge.weekend { color: #8A6A2E; }
        /* 今天剛好是假日時，「六／日」落在今天列的米色底上只有 4.32:1（2026-11-14 週六才量到）；只加深這一格 */
        [data-theme="light"] tbody tr.row-today .weekday-badge.weekend { color: #7A5C22; }

        /* ── Table ── */
        .table-wrap {
          overflow: hidden; border-radius: calc(14 * var(--u));
          border: 1px solid var(--border);
          background: var(--bg-deep);
        }
        /* Enter／Tab 移到的格子要整格看得到：上面留表頭、下面留總計列、左邊留日期欄 */
        .table-scroll { max-height: clamp(calc(820 * var(--u)), calc(100vh - 80px), calc(960 * var(--u))); overflow: auto; scroll-padding: calc(60 * var(--u)) calc(150 * var(--u)) calc(96 * var(--u)) calc(150 * var(--u)); }
        .table-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
        .table-scroll::-webkit-scrollbar-track { background: var(--bg-deep); }
        .table-scroll::-webkit-scrollbar-thumb { background: var(--border-bright); border-radius: 999px; }

        table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: max(12px, calc(18 * var(--t))); }
        thead th {
          position: sticky; top: 0; z-index: 2;
          background: var(--bg-elevated);
          border-bottom: 1px solid var(--border);
          padding: calc(13 * var(--u)) calc(15 * var(--u)) calc(13 * var(--u)) calc(6 * var(--u)); text-align: right;
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-weight: 700; font-size: max(12px, calc(16 * var(--t)));
          color: var(--text-dim);
          text-transform: none;
          letter-spacing: 0;
          white-space: nowrap;
        }
        tbody td {
          border-bottom: 1px solid var(--table-border);
          padding: calc(5 * var(--u)) calc(6 * var(--u));
        }
        tbody tr:hover { background: var(--bg-hover); }
        /* 搜尋無結果的說明列：靠左（表格在窄螢幕會橫向捲，置中會跑到畫面外） */
        tbody td.table-empty {
          padding: calc(26 * var(--u)) calc(14 * var(--u)); text-align: left;
          color: var(--text-dim); font-size: max(12px, calc(16 * var(--t)));
        }
        .sticky-left {
          position: sticky; left: 0; z-index: 1;
          background: var(--bg-deep);
          text-align: left;
          padding-left: calc(14 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-weight: 700; color: var(--text-dim);
          white-space: nowrap;
        }
        /* 左上角「日期」表頭要壓過所有 sticky 元素（class 選擇器會蓋掉 thead th 的 z-index） */
        thead th.sticky-left {
          z-index: 3;
          background: var(--bg-elevated);
        }
        tbody tr:hover .sticky-left { background: var(--bg-hover); }
        /* 2026-11-13：日期格是黏住的（sticky），表格橫向捲動時其他欄會從它底下捲過去。
           原本異常列的日期格只鋪半透明色，手機橫捲時後面的數字會透出來疊在日期上。
           黏住的格子底色一律要不透明：先鋪實色、再疊同一層淡色（疊出來跟整列的顏色一樣） */
        tbody tr.row-spike .sticky-left { background: linear-gradient(rgba(217,179,106,0.06), rgba(217,179,106,0.06)), var(--bg-deep); }
        tbody tr.row-low .sticky-left { background: linear-gradient(rgba(234,148,133,0.05), rgba(234,148,133,0.05)), var(--bg-deep); }
        tbody tr.row-spike:hover .sticky-left { background: linear-gradient(rgba(217,179,106,0.12), rgba(217,179,106,0.12)), var(--bg-hover); }
        tbody tr.row-low:hover .sticky-left { background: linear-gradient(rgba(234,148,133,0.1), rgba(234,148,133,0.1)), var(--bg-hover); }
        /* 淺色主題的表格底色是 --bg-surface（見下方 [data-theme="light"] .table-wrap），不是 --bg-deep */
        [data-theme="light"] tbody tr.row-spike .sticky-left { background: linear-gradient(rgba(251,191,36,0.05), rgba(251,191,36,0.05)), var(--bg-surface); }
        [data-theme="light"] tbody tr.row-low .sticky-left { background: linear-gradient(rgba(239,68,68,0.04), rgba(239,68,68,0.04)), var(--bg-surface); }
        /* 淺色主題滑鼠移上去時，異常列整列不變色（上面 [data-theme="light"] tr.row-spike 的優先序比 tr:hover 高），
           所以日期格是「加深的淡色」疊在「整列的淡色＋表格底色」上——三層照原本的疊法寫，顏色才跟改成不透明之前一樣 */
        [data-theme="light"] tbody tr.row-spike:hover .sticky-left { background: linear-gradient(rgba(251,191,36,0.1), rgba(251,191,36,0.1)), linear-gradient(rgba(251,191,36,0.05), rgba(251,191,36,0.05)), var(--bg-surface); }
        [data-theme="light"] tbody tr.row-low:hover .sticky-left { background: linear-gradient(rgba(239,68,68,0.08), rgba(239,68,68,0.08)), linear-gradient(rgba(239,68,68,0.04), rgba(239,68,68,0.04)), var(--bg-surface); }
        /* min-width：輸入框寬度是 100%，表格擠的時候會被壓到比數字還窄、尾數被切掉。
           --min-ch＝該欄最長數字的字數（JSX 逐欄算好帶進來），1ch＝等寬字一個字的寬度，
           18px＝左右內距 16＋邊框 2。表格真的放不下就在自己的捲動區橫向捲，不切數字。
           手機層有自己的固定寬度（min-width:0 會蓋掉這條） */
        .cell-input {
          min-width: calc(var(--min-ch, 0) * 1ch + 2px + 16 * var(--u));
          width: 100%; height: max(32px, calc(44 * var(--u))); border-radius: calc(8 * var(--u));
          border: 1px solid var(--field-line);
          background: var(--bg-surface);
          padding: 0 calc(8 * var(--u)); text-align: right;
          font-family: 'Noto Sans TC', sans-serif;
          font-weight: 700; font-size: max(12px, calc(18 * var(--t)));
          color: var(--text-primary);
          outline: none; transition: .16s ease;
        }
        /* 系統每天會填的格子（POS、網店、蝦皮、momo）淡底，要自己打的白底；今天那列這幾個通路白天會先手打，所以也是白底 */
        .cell-input::placeholder { color: var(--warn); opacity: 1; font-size: 0.86em; font-weight: 600; }
        table .cell-input.auto:not(:hover):not(:focus) { background: var(--bg-elevated); border-color: transparent; }
        /* 上面「行銷成本」的金額平常看起來就是數字，點下去照樣能改；要整排打字在下面「廣告投放」 */
        .cost-list .input.flat { font-size: max(14px, calc(21 * var(--t))); }
        .cost-list .input.flat:not(:hover):not(:focus) { background: none; border-color: transparent; }
        .input.auto:not(:hover):not(:focus) { background: var(--bg-elevated); border-color: transparent; }
        .cell-input:focus {
          border-color: var(--gold-dim);
          box-shadow: 0 0 0 2px var(--focus-ring);
        }
        /* 小計欄三層的右緣對齊同一條線：表頭「小計」、每列數字、頁尾總額。
           原本表頭置中、數字靠右，「小計」兩個字飄在數字左邊 60px；數字又比總額多出 4px。
           右內距跟著頁尾走（桌機 14／窄桌機 8／手機 4，後兩個在各自的 media 區塊裡） */
        thead th.th-subtotal { text-align: right; padding-right: calc(16 * var(--u)); }
        .subtotal {
          text-align: right;
          padding-right: calc(16 * var(--u));
          font-family: 'Noto Sans TC', sans-serif;
          font-weight: 700; color: var(--text-primary);
        }
        /* 小計黏在右邊：通路再多、視窗再窄，要左右捲的是中間的通路，小計一直看得到（2026-12-25 老闆點頭）。
           跟日期格一樣，底色一律不透明，疊出來跟整列同一個顏色 */
        thead th.th-subtotal { right: 0; z-index: 3; }
        .subtotal { position: sticky; right: 0; z-index: 1; background: var(--bg-deep); }
        tbody tr.row-spike .subtotal { background: linear-gradient(rgba(217,179,106,0.06), rgba(217,179,106,0.06)), var(--bg-deep); }
        tbody tr.row-low .subtotal { background: linear-gradient(rgba(234,148,133,0.05), rgba(234,148,133,0.05)), var(--bg-deep); }
        tbody tr.row-zero .subtotal { background: linear-gradient(rgba(240,238,230,0.03), rgba(240,238,230,0.03)), var(--bg-deep); }
        tbody tr:hover .subtotal { background: var(--bg-hover); }
        [data-theme="light"] .subtotal { background: var(--bg-surface); }
        [data-theme="light"] tbody tr.row-spike .subtotal { background: linear-gradient(rgba(251,191,36,0.05), rgba(251,191,36,0.05)), var(--bg-surface); }
        [data-theme="light"] tbody tr.row-low .subtotal { background: linear-gradient(rgba(239,68,68,0.04), rgba(239,68,68,0.04)), var(--bg-surface); }
        [data-theme="light"] tbody tr.row-zero .subtotal { background: linear-gradient(rgba(28,28,30,0.03), rgba(28,28,30,0.03)), var(--bg-surface); }
        tbody tr.row-today td.subtotal { background: linear-gradient(var(--gold-glow), var(--gold-glow)), var(--bg-deep); }
        [data-theme="light"] tbody tr.row-today td.subtotal { background: linear-gradient(var(--gold-glow), var(--gold-glow)), var(--bg-surface); }
        [data-theme] tbody tr.row-today:hover td.subtotal { background: linear-gradient(var(--gold-glow), var(--gold-glow)), var(--bg-hover); }
        .subtotal.low { color: var(--text-dim); }
        .subtotal.mid { color: var(--gold); }
        .subtotal.high { color: var(--gold); }

        tfoot td {
          position: sticky; bottom: 0; z-index: 2;
          background: var(--bg-elevated);
          border-top: 2px solid var(--gold-dim);
          padding: calc(14 * var(--u)) calc(15 * var(--u));
          font-weight: 800;
        }
        .tfoot-row-upgraded td { background: var(--bg-elevated); }
        .tfoot-left {
          position: sticky; left: 0; z-index: 3;
          color: var(--text-secondary); white-space: nowrap;
        }
        .tfoot-left.upgraded { padding-top: calc(12 * var(--u)); padding-bottom: calc(12 * var(--u)); }
        .tfoot-left-wrap { display: flex; flex-direction: column; gap: 2px; }
        .tfoot-title { font-size: max(12px, calc(18 * var(--t))); font-weight: 900; color: var(--gold); }
        .tfoot-right { text-align: right; }
        .tfoot-right.upgraded { vertical-align: middle; }
        .tfoot-number {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(18 * var(--t))); font-weight: 700;
          letter-spacing: 0;
          color: var(--text-primary);
        }
        .tfoot-number.muted { color: var(--text-secondary); }
        /* 2026-11-13：總額格黏在表格底部，後面會有列捲過去。原本整格是半透明底＋圓角，
           後面那幾列的小計（或「—」）會透出來疊在總額數字上。格子本身維持不透明的頁尾底色，
           淡色圓角塊改畫在 ::before（z-index:-1＝在格子底色之上、文字之下） */
        .tfoot-right.upgraded.grand-total { right: 0; z-index: 3; min-width: calc(150 * var(--u)); padding-right: calc(16 * var(--u)); }
        .tfoot-right.upgraded.grand-total::before {
          content: ""; position: absolute;
          top: 0; right: 0; bottom: 0; left: 0; z-index: -1;
          background: var(--gold-glow);
          border-radius: calc(10 * var(--u));
          pointer-events: none;
        }
        .tfoot-total-value {
          padding: calc((max(12px, calc(15 * var(--t))) * 1.4 + 3px) / 2) 0;
          font-family: 'Noto Sans TC', sans-serif;
          font-size: max(12px, calc(23 * var(--t))); font-weight: 700;
          color: var(--gold); letter-spacing: 0;
        }

        .footer-note {
          margin-top: calc(12 * var(--u));
          display: flex; flex-wrap: wrap; align-items: center; gap: calc(6 * var(--u)) calc(22 * var(--u));
          color: var(--text-secondary);
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(14px, calc(16 * var(--t)));
        }

        /* ── Tooltip (always dark, both themes) ── */
        .tooltip-card {
          min-width: 260px;
          border-radius: 16px;
          border: 1px solid rgba(255,255,255,0.08);
          background: #2B2B29;
          padding: 18px 20px;
          box-shadow: 0 20px 50px rgba(0,0,0,.45), 0 0 0 1px rgba(0,0,0,.1);
          color: #E5E7EB;
          font-size: 14px;
        }
        .tooltip-running {
          display: inline-block;
          margin-left: 8px;
          font-size: 10px;
          font-weight: 700;
          letter-spacing: .05em;
          /* tooltip 容器兩主題固定深底：不能用會隨主題翻黑的 --gold token，
             寫死淺藍（#60A5FA 在 #1A2840 上 5.7:1） */
          color: #60A5FA;
          border: 1px dashed rgba(96,165,250,.55);
          border-radius: 5px;
          padding: 1px 6px;
          vertical-align: 3px;
        }
        .month-start-hint {
          display: flex; align-items: center; gap: calc(12 * var(--u));
          border: 1px solid var(--border-bright);
          background: var(--bg-surface);
          border-radius: calc(12 * var(--u));
          padding: calc(10 * var(--u)) calc(14 * var(--u));
          margin-bottom: calc(14 * var(--u));
          font-size: max(12px, calc(16 * var(--t))); color: var(--text-secondary);
        }
        .month-start-hint .btn-add { margin-left: auto; flex: 0 0 auto; }

        .th-sub { display: block; min-height: 1.4em; font-size: max(12px, calc(14 * var(--t))); font-weight: 600; line-height: 1.4; color: var(--text-dim); white-space: nowrap; }
        /* 點的範圍是整個格子；下面那行不佔高度，總計兩個字才不會跳 */
        .more-days { padding: 0; border: 0; background: none; font-family: inherit; text-align: left; color: var(--text-primary); cursor: pointer; }
        .more-days::after { content: ""; position: absolute; inset: 0; }
        .more-days.below { margin: -4px 0 calc(-1.4em + 2px); }
        .tooltip-month {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: 20px;
          font-weight: 700;
          color: #FFFFFF;
          letter-spacing: 0;
          margin-bottom: 16px;
          padding-bottom: 12px;
          border-bottom: 1px solid rgba(255,255,255,0.08);
        }
        .tooltip-list {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .tooltip-row {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        /* 圖例的形狀跟圖上一樣：長條＝今年、橫線＝去年 */
        .tooltip-label-dot { width: 14px; height: 14px; border-radius: 3px; flex: 0 0 auto; }
        /* 兩顆圓點的顏色原本寫在 JSX 的 style 裡，主題蓋不到；搬到這裡，深色版在下面另外給 */
        .tooltip-label-dot.actual { background: #E6E3DA; }
        .tooltip-label-dot.last { height: 3px; background: #C2C0B6; }
        .tooltip-label-dot.next { background: none; border: 1.5px dashed #C2C0B6; }
        .tooltip-label {
          flex: 1;
          font-size: 13px;
          font-weight: 600;
          color: #9CA3AF;
        }
        .tooltip-label.sec { color: #C2C0B6; }
        .tooltip-val {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: 14px;
          font-weight: 700;
          color: #FFFFFF;
          letter-spacing: 0;
        }
        .tooltip-val.sec { color: #DAD8CE; font-weight: 600; }
        .tooltip-yoy-box {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin: 4px 0;
          padding: 10px 14px;
          border-radius: 10px;
          background: rgba(255,255,255,0.04);
          border: 1px solid rgba(255,255,255,0.06);
          font-size: 13px;
          font-weight: 600;
          color: #9CA3AF;
        }
        .yoy-pos {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: 15px;
          font-weight: 700;
          color: #34D399;
          background: rgba(52,211,153,0.12);
          padding: 3px 10px;
          border-radius: 8px;
        }
        .yoy-neg {
          font-family: 'Noto Sans TC', sans-serif;
          font-size: 15px;
          font-weight: 700;
          color: #FCA5A5; /* 原 #F87171 疊在自己的淡紅底上只有 4.05:1 */
          background: rgba(248,113,113,0.12);
          padding: 3px 10px;
          border-radius: 8px;
        }
        /* ── Anomaly flags ── */
        .anomaly-badge {
          display: inline-flex;
          align-items: center;
          gap: calc(4 * var(--u));
          font-family: 'Noto Sans TC', -apple-system, sans-serif;
          font-size: max(12px, calc(14 * var(--t)));
          font-weight: 800;
          letter-spacing: 0;
          padding: 2px calc(7 * var(--u));
          border-radius: calc(6 * var(--u));
          margin-left: calc(6 * var(--u));
          vertical-align: middle;
        }
        .anomaly-badge.spike {
          background: rgba(217,179,106,0.13);
          color: #D9B36A;
          border: 1px solid rgba(217,179,106,0.26);
        }
        .anomaly-badge.low {
          background: rgba(234,148,133,0.11);
          color: #EA9485;
          border: 1px solid rgba(234,148,133,0.24);
        }
        .anomaly-badge.zero {
          background: rgba(240,238,230,0.07);
          color: #B4B2A9;
          border: 1px solid rgba(240,238,230,0.14);
        }
        .anomaly-badge.today {
          background: var(--gold-glow);
          color: var(--gold);
          border: 1px solid var(--border-bright);
        }
        [data-theme="light"] .anomaly-badge.spike { background: rgba(138,106,46,0.08); color: #7A5C22; border-color: rgba(138,106,46,0.2); }
        [data-theme="light"] .anomaly-badge.low { background: rgba(166,50,40,0.07); color: #A63228; border-color: rgba(166,50,40,0.18); }
        [data-theme="light"] .anomaly-badge.zero { background: rgba(28,28,30,0.05); color: #5C5C60; border-color: rgba(28,28,30,0.1); }

        tr.row-spike { background: rgba(217,179,106,0.06); }
        tr.row-low { background: rgba(234,148,133,0.05); }
        tr.row-zero { background: rgba(240,238,230,0.03); }
        [data-theme="light"] tr.row-spike { background: rgba(251,191,36,0.05); }
        [data-theme="light"] tr.row-low { background: rgba(239,68,68,0.04); }
        [data-theme="light"] tr.row-zero { background: rgba(28,28,30,0.03); }

        /* ── Today row ── */
        tbody tr.row-today td { background: var(--gold-glow); }
        tbody tr.row-today .sticky-left {
          background: var(--row-today-bg);
          color: var(--gold);
        }
        tbody tr.row-today:hover .sticky-left { background: var(--row-today-bg); }

        /* ── 電腦版字放大（2026-12-22 老闆：「出貨KPI 新樣式不錯，字又大」「全系統幾乎都是用電腦，依照電腦為主」）──
           原本九成的字不到 14px。標準跟出貨KPI 一樣：內文 16px 起、小字最少 14px、按鈕與輸入格 44px。
           提示框手機版也在用，放大只寫在 .container（電腦版外框）底下 */
        .icon-btn svg { display: block; width: calc(18 * var(--u)); height: calc(18 * var(--u)); }
        .btn-add svg { width: calc(17 * var(--u)); height: calc(17 * var(--u)); }
        .section-title-row svg, .icon-box svg { width: calc(20 * var(--u)); height: calc(20 * var(--u)); }
        .stat-label svg, .sidebar-title svg, .container .sync-badge svg, .theme-toggle svg { width: calc(17 * var(--u)); height: calc(17 * var(--u)); }
        .container .tooltip-card { min-width: 0; padding: 14px 16px; font-size: 16px; }
        .container .tooltip-list { gap: 6px; }
        .container .tooltip-yoy-box { margin: 0; padding: 0; border: 0; background: none; gap: 16px; }
        .container .tooltip-yoy-box .yoy-pos, .container .tooltip-yoy-box .yoy-neg { padding: 0 8px; }
        .container .tooltip-label-dot.actual { background: #A3A3A0; }
        .container .tooltip-running { font-size: 14px; }
        .container .sync-badge { font-family: 'Noto Sans TC', -apple-system, sans-serif; }
        .container .tooltip-month { font-family: 'Noto Sans TC', sans-serif; font-size: 18px; margin-bottom: 8px; padding-bottom: 8px; }
        .container .tooltip-label, .container .tooltip-yoy-box { font-size: 16px; }
        .container .tooltip-val { font-size: 18px; }
        .container .yoy-pos, .container .yoy-neg { font-size: 18px; }

        /* ── Responsive ── */
        @media (max-width: 1099px) {
          .grid-3, .grid-main, .grid-2, .work-grid, .trend-layout, .pie-layout, .exec-summary, .topbar, .big-header { grid-template-columns: 1fr; }
          .exec-side { grid-template-columns: 1fr 1fr; }
          .topbar-right { justify-content: flex-start; }
          .big-header-right { text-align: left; min-width: 0; }
          .header-actions { justify-content: flex-start; }
        }
        @media (max-width: 980px) { .exec-side { grid-template-columns: 1fr; } }
        @media (max-width: 900px) {
          .container { padding: 14px; }
          .page-title { font-size: 32px; }
          .kpi-value { font-size: 32px; }
          .summary-value { font-size: 24px; }
          .big-header-title h2 { font-size: 22px; }
          .grid-3 { grid-template-columns: 1fr; }
          .roas-strip { grid-template-columns: repeat(2,minmax(0,1fr)); }
        }


        /* ── Theme Toggle ── */
        .theme-toggle {
          display: flex;
          align-items: center;
          gap: calc(8 * var(--u));
          border: 1px solid var(--border);
          background: var(--bg-surface);
          border-radius: 12px;
          padding: calc(6 * var(--u)) calc(12 * var(--u));
          cursor: pointer;
          transition: .2s ease;
          min-height: max(32px, calc(50 * var(--u)));
          color: var(--gold);
        }
        .theme-toggle:hover {
          border-color: var(--gold-dim);
          background: var(--bg-hover);
        }

        /* ── Light mode overrides ──
           大部分顏色由 CSS 變數自動切換，這裡只留變數蓋不到的例外 */
        [data-theme="light"] .exec-pill.warn { background: rgba(138,106,46,0.1); border-color: rgba(138,106,46,0.25); color: #7A5C22; }
        [data-theme="light"] .exec-pill.good { border-color: rgba(45,106,79,0.25); }
        [data-theme="light"] .sync-synced { border-color: rgba(45,106,79,0.25); }
        [data-theme="light"] .sync-syncing { border-color: rgba(74,127,165,0.25); }
        [data-theme="light"] .sidebar-box { background: var(--bg-surface); }
        [data-theme="light"] .sticky-left { background: var(--bg-surface); }
        [data-theme="light"] .cell-input { background: var(--bg-surface); }
        [data-theme="light"] .input { background: var(--bg-surface); }
        [data-theme="light"] .table-wrap { background: var(--bg-surface); }
        [data-theme="light"] .stat-box { background: var(--bg-elevated); }
        [data-theme="light"] .progress { background: var(--bg-elevated); }
        [data-theme="light"] tbody tr.row-today .sticky-left { background: var(--row-today-bg); }
        /* 角落表頭底色需與表頭列一致（淺色 .sticky-left 覆寫會造成白色接縫） */
        [data-theme="light"] thead th.sticky-left { background: var(--bg-elevated); }

        /* ── Dark mode overrides ──（2026-11-14 深色改版）
           上面有些規則是深淺兩個主題共用、顏色寫死的（原本配的是深藍那一版）。
           淺色版一個像素都不動，所以不改原規則，只在這裡替深色版另外蓋 */
        [data-theme="dark"] .icon-btn:hover { border-color: rgba(234,148,133,0.32); }
        [data-theme="dark"] .auto-warn { border-color: rgba(217,179,106,0.32); background: rgba(217,179,106,0.08); }
        /* 圖表提示框：共用規則是深藍底（淺色版照舊）。深色版改成比卡片亮一階的暖灰，靠邊框與陰影浮起來 */
        [data-theme="dark"] .tooltip-card {
          background: #30302E;
          border-color: rgba(240,238,230,0.14);
          box-shadow: 0 16px 40px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.2);
          color: #F0EEE6;
        }
        [data-theme="dark"] .tooltip-month { color: #F0EEE6; border-bottom-color: rgba(240,238,230,0.1); }
        [data-theme="dark"] .tooltip-running { color: #F0EEE6; border-color: rgba(240,238,230,.45); }
        [data-theme="dark"] .tooltip-label { color: #C2C0B6; }
        [data-theme="dark"] .tooltip-label.sec { color: #A6A49B; }
        [data-theme="dark"] .tooltip-val { color: #F0EEE6; }
        [data-theme="dark"] .tooltip-val.sec { color: #C2C0B6; }
        [data-theme="dark"] .tooltip-yoy-box { background: rgba(240,238,230,0.05); border-color: rgba(240,238,230,0.08); color: #C2C0B6; }
        [data-theme="dark"] .yoy-pos { color: #8CC7A3; background: rgba(125,189,150,0.14); }
        [data-theme="dark"] .yoy-neg { color: #F5AFA2; background: rgba(234,148,133,0.13); }

        /* ── Recharts text ── */
        [data-theme="dark"] .recharts-text { fill: #A6A49B !important; font-family: 'Noto Sans TC', sans-serif !important; }
        [data-theme="light"] .recharts-text { fill: #64646B !important; font-family: 'Noto Sans TC', sans-serif !important; }

        .container .recharts-text { font-family: 'Noto Sans TC', sans-serif !important; font-size: max(12px, calc(16 * var(--t))) !important; }

        /* ── 平板／半寬視窗（601–1099px）── 2026-11-13
           上面 ≤1099 的規則把每個區塊都壓成單欄，但 600px 以上其實放得下多欄：
           1024px 時整頁 6,108px 高（1440px 只有 2,910px），三張 KPI、四張統計卡、
           七列通路排名全部一張佔一整行，要捲兩倍的距離才看得到每日表格。
           這一層只把「量過放得下」的區塊排回多欄。每一段都同時有下限（≥601）與上限（≤1099）
           ——手機（≤600）與桌機（≥1100）一條規則都不受影響（wr_app_css_check.mjs 會擋）。 */
        @media (min-width: 601px) and (max-width: 1099px) {
          .right-stack .stat-soft { justify-content: flex-start; }
          .right-stack { max-height: none; }
          /* 趨勢圖下方三張統計卡排成一列（≤700 放不下：第一張獨佔一行） */
          .right-stack {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 12px;
          }
          /* 營收結構：甜甜圈在左、通路排名在右（原本上下疊，光這塊就 689px） */
          .pie-layout { grid-template-columns: 290px minmax(0, 1fr); }
          /* 每日表格先，廣告投放與訂單管理排在表格下面（2026-12-22） */
          .work-side { order: 2; }
          .work-grid { reading-flow: grid-order; }
          /* 九欄表格在 1,000px 以上要整張放得下：字 16px、內距收一點，數字才不會被切掉 */
          table { font-size: 16px; }
          thead th { font-size: 15px; padding: 13px 5px; }
          tbody td { padding: 5px 3px; }
          .cell-input { font-size: 16px; padding-left: 6px; padding-right: 8px; }
          tfoot td { padding: 14px 9px; }
          .tfoot-title, .tfoot-number { font-size: 16px; }
          .tfoot-total-value { font-size: 20px; }
          .tfoot-right.upgraded.grand-total { min-width: 118px; }
        }
        @media (min-width: 601px) and (max-width: 700px) {
          /* 右邊只剩兩百多 px，通路名稱會跟金額疊在一起：改成甜甜圈在上、排名在下 */
          .pie-layout { grid-template-columns: minmax(0, 1fr); }
          .right-stack { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .right-stack > :first-child { grid-column: 1 / -1; }
        }
        @media (min-width: 601px) and (max-width: 900px) {
          /* KPI 跟手機同一套階層：年度累計獨佔一行，當月營收與年度目標並排 */
          .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .grid-3 > :first-child { grid-column: 1 / -1; }
          /* 頂部五顆一排要 795px，這段寬度放不下：原本只有「月份」落單掉到第二行。
             年度＋月份綁成一組，要換行就兩顆一起換 */
          .selector-group { display: flex; gap: 12px; flex: 0 0 auto; }
        }
        @media (min-width: 761px) and (max-width: 1099px) {
          /* 廣告投放與訂單管理並排（原本上下疊 916px）。761px 起每欄 ≥325px，
             比桌機的側欄（310px）還寬，內容照桌機的排法放得下 */
          .work-side {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            align-items: start;
          }
        }
        @media (min-width: 901px) and (max-width: 1099px) {
          /* KPI 三張一排。卡寬 269–395px、內寬 225–351px；
             最長的「$25,069,309」11 碼在 42px 要 277px，所以字級跟著視窗寬縮
             （901 → 30.6px、1099 → 37.4px） */
          .grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
          .kpi-value { font-size: clamp(28px, 3.4vw, 44px); }
          /* 通路排名兩欄（右側寬度 ≥546px） */
          .rank-list {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
            gap: 8px; align-content: start;
          }
        }

        /* ── 較窄的電腦視窗（1100–1719px）── 2026-12-22 老闆看直立螢幕（寬 1,200）：
           「喜歡這樣排版 但是要縮到67% 因為字變大了」。原本這段寬度會把每一區疊成一欄、廣告與訂單掉到表格下面，
           要縮到 67% 才會變回左右並排。改成排法跟主螢幕完全一樣，只把間距（--u）和字（--t）依寬度收小；
           字收得比間距少，1,200 寬時表格數字 14px（縮到 67% 看是 12px），最小 12px。
           1720px 以上兩個都是 1px＝主螢幕畫面不變 */
        @media (min-width: 1100px) and (max-width: 1719px) {
          .app { --u: calc(0.0613vw - 0.054px); --t: calc(0.0383vw + 0.341px); }
          /* ── 每日表格：九欄加日期、小計要整張放得下（數字最多的是 5 月）──
             省的是格子之間的空隙，數字維持 14px；要量就用「有捲軸」的瀏覽器量，整頁捲軸會吃掉 15px */
          .table-scroll { max-height: calc(980 * var(--u)); }
          table, .cell-input, .tfoot-number { font-size: max(12px, calc(17.5 * var(--t))); }
          .cell-input { padding: 0 calc(7 * var(--u)) 0 2px; min-width: calc(var(--min-ch, 0) * 1ch + 4px + 7 * var(--u)); }
          thead th { padding-left: 2px; padding-right: calc(7 * var(--u) + 3px); }
          tbody td { padding-left: 2px; padding-right: 2px; }
          tfoot td { padding-left: 2px; padding-right: calc(10 * var(--u)); }
          .sticky-left, thead th.sticky-left, .tfoot-left { padding-left: calc(12 * var(--u)); }
          thead th.th-subtotal, .subtotal, .tfoot-right.upgraded.grand-total { padding-right: calc(12 * var(--u)); }
          /* 還沒有數字的月份這格只剩「0」，沒有下限的話「合計」兩個字會被擠成直的 */
          .tfoot-right.upgraded.grand-total { min-width: calc(120 * var(--u)); padding-left: 5px; }
          /* 九個通路以上（2026 年 5 月）：每欄左右各再收一點，小計才放得下 */
          .kpi-yet { font-feature-settings: "halt" 1; margin-left: 2px; }
          /* 按 Tab 換格時，要讓開左邊的日期格（約 135px）與右邊的小計格（約 101px） */
          .table-scroll { scroll-padding-left: 142px; scroll-padding-right: 108px; }
          .many thead th:not(.sticky-left):not(.th-subtotal) { padding-left: 1px; padding-right: calc(4 * var(--u) + 3px); }
          .many .cell-input { padding-right: calc(4 * var(--u)); min-width: calc(var(--min-ch, 0) * 1ch + 4px + 4 * var(--u)); }
          .many tfoot td { padding-right: calc(7 * var(--u)); }
          .weekday-badge { margin-left: 4px; }
          .anomaly-badge { margin-left: 4px; padding: 1px 4px; gap: 2px; }
          /* 十二個月份鈕＋搜尋日期要同一行 */
          .toolbar { gap: 6px; }
          .toolbar-left { gap: 4px; }
          .toolbar .tab-btn { padding: 0 calc(11 * var(--u)); }
          .toolbar .field-box { padding: 0 calc(10 * var(--u)); }
          .field-box input { min-width: 84px; width: 84px; }
          /* ── 廣告費輸入格：月廣告費破十萬（103,422）也要看得到最後一位 ── */
          .grid-2 { grid-template-columns: minmax(0, 0.93fr) minmax(0, 1.07fr); }
          .cost-list { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .cost-list .input { width: calc(120 * var(--u)) !important; padding: 0 4px; }
          .mini-card { padding-left: calc(7 * var(--u)); padding-right: calc(7 * var(--u)); }
          .mini-row { gap: 3px; }
          .mini-row .input { padding: 0 4px; }
          /* 「固定」兩個字要放得下，也跟下面的刪除鈕一樣寬 */
          .managing .orders-table-head, .managing .order-row { grid-template-columns: minmax(0,1.15fr) minmax(0,1fr) minmax(0,1fr) max(34px, calc(44 * var(--u))); }
          .fixed-badge { width: max(34px, calc(44 * var(--u))); }
          /* ── 圖表 ── 右邊「目標與摘要」比較高，圖跟著長一點；再高第一屏就看不到月份字 */
          .trend-chart-box { max-height: calc(600 * var(--u)) !important; }
          .right-stack { max-height: calc(604 * var(--u)); }
          .pie-center .big { font-size: max(12px, calc(22 * var(--u))); }
          /* 提示框要跟著縮：圖變窄後，照原本 300px 寬會蓋住正在指的那根長條 */
          .container .tooltip-card { padding: calc(14 * var(--u)) calc(16 * var(--u)); font-size: max(12px, calc(16 * var(--t))); }
          .container .tooltip-month { font-size: calc(18 * var(--t)); margin-bottom: 6px; padding-bottom: 6px; }
          .container .tooltip-label, .container .tooltip-yoy-box { font-size: max(12px, calc(16 * var(--t))); }
          .container .tooltip-val, .container .yoy-pos, .container .yoy-neg { font-size: calc(18 * var(--t)); }
          .container .tooltip-running { font-size: 12px; }
          /* ── 放得下的地方字不要縮那麼多 ── */
          .kpi-helper, .container .sync-badge, .section-header p, .big-header-note { font-size: max(14.5px, calc(16 * var(--t))); }
          .kpi-delta { font-size: max(16px, calc(18 * var(--t))); }
          .stat-note, .roas-note, .roas-label, .cost-sub, .rank-right .v2, .range-tail, .summary-note, .summary-label, .exec-mini-label, .stat-label, .range-chip, .exec-brief-text, .mini-label, .tab-year, .stat-box .s1, .sidebar-title small, .roas-vs { font-size: max(14.5px, calc(16 * var(--t))); }
          .stat-label { font-size: max(14px, calc(16 * var(--t))); }
          .cost-sub { font-size: max(13.5px, calc(16 * var(--t))); }
          .btn-add, .toolbar .tab-btn, .range-bar .tab-btn, .field-box, .field-box select { font-size: max(14px, calc(16 * var(--t))); }
          .th-sub, .auto-chip, .anomaly-badge { font-size: max(13px, calc(14 * var(--t))); }
          /* 說明小字：不要只剩一兩個字掉到下一行 */
          .stat-note, .roas-note, .summary-note { text-wrap: balance; }
          .summary-value.need-row { font-size: min(calc(25 * var(--t)), 1.6vw); column-gap: 4px; }
          .roas-box { padding-left: calc(8 * var(--u)); padding-right: calc(8 * var(--u)); }
          /* 換月份時下面的表格不要上下跑：六個通路以下補到同高，七個以上列距收緊 */
          .summary-box { padding-left: calc(12 * var(--u)); padding-right: calc(12 * var(--u)); }
          /* 存不進雲端時的「重試」要好按 */
          .container .sync-badge .sync-retry { min-height: 30px; padding-left: 10px; padding-right: 10px; }
        }
        /* 直立螢幕很高，不必怕第一眼看不到月份字：圖補滿整格，左下角不留一塊空白。
           contain＝圖的高度跟著格子走，不會反過來把格子撐高（換到內容比較少的月份才縮得回來） */
        @media (min-width: 1100px) and (max-width: 1719px) and (min-height: 1300px) {
          .table-scroll { max-height: calc(1045 * var(--u)); }
          .trend-chart-box { max-height: none !important; contain: size; }
          .right-stack { max-height: none; }
        }

        /* ── 手機（≤600px）── 老闆 2026-09-04 指定：「手機不需要的可以省略、
           電腦版不動、只是要更方便觀看」。手機是「看」的場景（輸入都在桌機做，
           而且營收欄位早已全自動餵數），所以這段只做兩件事：
             ① 省略純裝飾字與桌機專用工具 → 同一個螢幕能塞進更多真數字
             ② 收緊間距與圖表高度 → 從頭捲到表格的距離砍掉約一半
           整段包在 media 內，桌機一條規則都沒動。 */
        @media (max-width: 600px) {
          /* ① 省略：英文裝飾標、鍵盤操作說明、桌機專用按鈕（功能沒移除，只是手機不顯示） */
          .section-header p,
          .big-header-note,
          .selector-label,
          /* desk-only＝桌機才需要的操作（復原/重做/匯出/備份/還原、新增渠道、新增通路、
             搜尋日期）。!important 是必要的：其中兩排的 display:flex 寫在 inline style，
             不加就蓋不掉、規則會靜默失效 */
          .desk-only { display: none !important; }
          /* 每一欄的寬度其實是被頁尾那排大字撐開的（tfoot td 內距 14px＋大字級），
             不是內文——縮頁尾就等於縮整張表 */
          tfoot td { padding: 8px 4px; }
          .tfoot-title { font-size: 12px; }
          .tfoot-number { font-size: 12px; }
          .tfoot-total-value { font-size: 14px; }
          /* 小計欄被頁尾總計格的 min-width:160px 釘住（量出來的）——手機放寬 */
          .tfoot-right.upgraded.grand-total { min-width: 86px; }
          /* 刪除通路/渠道的垃圾桶：手機是看的場景，藏起來同時避免滑動時誤刪；
             FX 標記（代表該通路不可刪）在刪除鍵藏起來後就沒有意義了 */
          .icon-btn,
          .fixed-badge { display: none; }
          /* 訂單面板第四欄（刪除鍵／固定標記）在手機整欄是空的，連欄位一起收掉，
             寬度還給單數與客單價（第四格的 display:flex 寫在 inline，要 !important） */
          .orders-table-head, .order-row {
            grid-template-columns: minmax(0,1.15fr) minmax(0,1fr) minmax(0,1fr);
          }
          .orders-table-head > :nth-child(4),
          .order-row > :nth-child(4) { display: none !important; }
          /* 雙箭頭（原生箭頭＋自繪 ChevronDown）與寬度下限已在上面的全域規則處理（:has(+ svg)）。
             手機的月份列是橫向捲動的，這裡再禁止年份下拉被同排擠壓 */
          .field-box select:has(+ svg) { flex: 0 0 auto; }
          /* KPI 小字只砍純裝飾的兩張（FISCAL YEAR TOTAL／ANNUAL TARGET）；
             中間那張是「含今日進度／至昨日」＝資料到哪天的口徑，手機更要留著 */
          .kpi-card.primary .kpi-helper,
          .kpi-card.neutral .kpi-helper { display: none; }

          /* ② 版面收緊 */
          .container { padding: 10px; }
          .topbar { gap: 10px; margin-bottom: 14px; padding-bottom: 12px; }
          .page-title { font-size: 26px; margin-top: 0; }
          .topbar-right { gap: 8px; }
          /* 年度／月份兩顆並排（原本各佔一整行）。
             selector-row 沒有 min-width:0，裡面的 select 撐著不縮 → 月份那顆整個超出畫面
             右緣 4px、箭頭甚至到 407px（量出來的）；補上讓它能縮。
             ⚠ 但不能只給 min-width:0——那會讓兩顆被同列的徽章擠成 53px，
             年份顯示成「20」、月份被箭頭壓住。所以給下限寬度，擠不下就整組換行
             （topbar-right 本來就 flex-wrap）。下限抓 108px：
             深淺鈕 80＋間距 16＋兩顆各 129.5 ＝ 355，剛好一排。 */
          .selector-box { flex: 1 1 108px; min-width: 108px; padding: 8px 10px; }
          /* 老闆 09-08：頂部只留「深淺＋年份月份」一排。
             ①「已同步」是純瀏覽器端狀態，手機整顆不顯示。
             ②「數據至 M/D」只在**綠燈（一切正常）**時隱藏——餵數中斷（紅）或待今晨補數（藍）
                照樣冒出來。隱藏的是雜訊，不是警報。 */
          .cloud-badge { display: none; }
          .feed-badge.sync-synced { display: none; }
          .selector-row { min-width: 0; gap: 6px; }
          .selector-row select { min-width: 0; flex: 1 1 auto; }
          .theme-toggle { padding: 6px; }
          .month-start-hint { flex-wrap: wrap; gap: 8px; padding: 10px 12px; }
          .month-start-hint .btn-add { margin-left: 0; }

          .section-card { padding: 14px; }
          /* 區塊標題改上下排：原本標題與右側控制項擠同一行，
             「營收趨勢總覽」被折成兩行、「全通路」chip 還被壓成直書 */
          .section-header { flex-direction: column; align-items: stretch; margin-bottom: 10px; gap: 8px; }
          .chip { white-space: nowrap; }
          .kpi-card { min-height: 0; padding: 16px; }
          .kpi-head { margin-bottom: 10px; }
          .kpi-value { font-size: 28px; }
          .kpi-delta { margin-top: 10px; }
          /* 老闆 09-07：當月營收與年度目標達成率並排。
             YTD 不併——$17,206,143 在 28px 要 185px，半欄只有 141px，併了必換行；
             它是頭條數字，獨佔一行反而是對的階層。 */
          .grid-3 {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
          }
          .grid-3 > :first-child { grid-column: 1 / -1; }
          /* 並排那兩張的欄寬只有 141px：月營收旺季會到 $4,500,000（28px 需 168px），
             所以字級收到 22px（需 132px）＋圖示縮小讓標題留得住一行 */
          /* 320px 的手機欄寬再少 28px，22px 的「$3,003,755」會被切掉 7px → 跟著螢幕寬縮
             （320 → 18.9px、373 以上 → 22px） */
          .grid-3 > :not(:first-child) .kpi-value { font-size: clamp(18px, 5.9vw, 22px); }
          /* 同一張卡的標題：320px 時「年度目標達成率」七個字要 84px、只有 82px，最後一個字獨自掉到第二行 */
          .grid-3 > :not(:first-child) .kpi-title { font-size: clamp(10.5px, 3.4vw, 12px); }
          .grid-3 > :not(:first-child) .kpi-card,
          .grid-3 > :not(:first-child) { padding: 14px; }
          .grid-3 > :not(:first-child) .icon-box { width: 28px; height: 28px; }
          .grid-3 > :not(:first-child) .kpi-head { gap: 8px; margin-bottom: 8px; }
          .summary-value { font-size: 22px; }
          .summary-value.soft { font-size: 17px; }
          /* 趨勢圖右側那四張統計卡（達標配速／本月風險／預估落點／與目標差額）：
             桌機是 230px 窄欄，≤1099 變全寬直排 → 手機上四張全寬卡疊起來近 600px 高。
             改成兩欄格狀，字級縮到仍放得下最長金額（-$2,320,806 在 18px 約 119px＜欄寬 137px） */
          .right-stack {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 8px;
          }
          .stat-soft { padding: 10px 10px 10px 12px; }
          .stat-label { font-size: 11px; gap: 5px; }
          /* 18px 在 375 以上剛好；320px 的手機欄寬只剩 110px，「-$1,949,427」會折成兩行，
             所以跟著螢幕寬度縮（320 → 15.4px、375 以上 → 18px） */
          .stat-value { margin-top: 6px; font-size: clamp(15px, 4.8vw, 18px); }
          .stat-note { margin-top: 4px; font-size: 10px; line-height: 1.45; }

          /* 同一類型（全寬直排、內容其實塞得下兩欄）另外兩處，09-07 一起收：
             ① 目標成長＋年度配速（.exec-side，≤980 被改成單欄）
             ② 營收結構的通路排名（.rank-list，五列各 58px） */
          .exec-side { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
          .rank-list {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 6px;
          }
          /* 2026-11-13：兩欄後每格內寬只剩 ~140px，「#1 ● POS」跟「1,807,730」排同一行
             要 142px → 名稱和金額黏在一起（畫面出現「POS1,807,730」「PChome30,897」）。
             改成上下兩行：上＝名次＋通路，下＝金額靠左、占比靠右。
             下行最寬（8 位數金額＋占比）約 105px，320px 手機的 113px 也放得下 */
          .rank-item {
            flex-direction: column; align-items: stretch;
            padding: 9px 10px; gap: 5px;
          }
          .rank-left { gap: 6px; }
          .rank-label { min-width: 0; }
          .rank-name {
            font-size: 12px; min-width: 0;
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
          }
          .rank-right {
            display: flex; align-items: baseline; justify-content: space-between;
            gap: 6px; text-align: left;
          }
          .rank-right .v1 { font-size: 13px; }

          /* 圖表：手機不需要 480px 高的柱狀圖，看得出高低就夠
             （高度是 inline style，必須 !important 才蓋得掉） */
          .trend-chart-box { min-height: 230px !important; max-height: 250px !important; }
          /* ⚠ 甜甜圈的 innerRadius/outerRadius 是固定 px（62/88），把 .pie-wrap 縮到
             176px 會讓圓被切掉一半——手機寬度放得下 230px，這裡刻意不縮 */

          .big-header { padding: 14px; gap: 6px; }
          .big-header-title h2 { font-size: 19px; }
          /* 「看昨日／2026／9月／金額」原本各佔一行（近 190px），排成一列省一半 */
          .big-header-right {
            display: flex; align-items: baseline;
            flex-wrap: wrap; gap: 4px 10px;
          }
          .header-actions { margin-bottom: 0; }
          .work-grid { padding: 12px; gap: 12px; }
          /* 廣告投放改兩欄（垃圾桶已藏起來，寬度夠）：整塊高度砍半 */
          .spend-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
          /* 對照 chip 原本一片佔一行（六行）：縮字級與內距讓它們並排 */
          .range-compare { margin-left: 0; gap: 5px; }
          .range-chip { font-size: 10px; padding: 4px 7px; gap: 4px; }

          /* 表格：內部捲動＋表頭釘住，捲到 20 號還看得出哪欄是哪個通路；
             輸入框在手機去掉外框當純數字讀（點下去仍可編輯，聚焦時框線回來），
             一欄省下約 16px，同一個螢幕多看得到一個通路 */
          /* 70vh 在 iOS Safari 是以「網址列收起來」的高度算的，捲動區會有一截藏在網址列下；
             dvh 才是當下真正看得到的高度。舊瀏覽器不認 dvh 會略過該行、退回上面的 vh */
          .table-scroll {
            max-height: 70vh;
            max-height: 70dvh;
            -webkit-overflow-scrolling: touch;
          }
          table { font-size: 12px; }
          thead th { padding: 8px 4px; font-size: 10px; letter-spacing: .02em; }
          tbody td { padding: 4px 4px; }
          tbody td.subtotal { padding-right: 4px; }
          .sticky-left { padding-left: 8px; font-size: 11px; }
          /* 只要有一列出現「今天」「▼ 異常低」等標記，nowrap 就會把日期欄整欄撐到 143px
             （表格欄寬取最寬的那格）。手機允許換行：標記掉到日期下面一行，欄寬回到 ~70px，
             整張表少 70px。標記本身不刪——那是老闆要看的訊號 */
          tbody .sticky-left { white-space: normal; }
          .anomaly-badge { white-space: nowrap; }
          /* ⚠ 欄寬的真正元凶是 <input> 的預設固有寬度（約 170px），不是 padding——
             桌機 1580px 看不出來，手機一欄就吃掉半個螢幕。給定寬度後
             一個畫面看得到「日期＋3~4 個通路」而不是 2 個 */
          /* min-width（2026-11-13）：原本寫死 0，單日破百萬（1,234,567＝9 個字元）在 64px 裡放不下，
             尾數被切掉——被切的數字看起來像另一個比較小的數字。跟桌機一樣用該欄最長數字的字數當下限；
             7 個字元以內算出來不到 64px，現在的資料欄寬完全不變（10px＝左右內距 8＋邊框 2） */
          .cell-input,
          [data-theme="light"] .cell-input {
            width: 64px; min-width: calc(var(--min-ch, 0) * 1ch + 10px);
            height: 38px; font-size: 12px; padding: 0 4px;
            border-color: transparent; background: transparent;
          }
          .cell-input:focus,
          [data-theme="light"] .cell-input:focus {
            border-color: var(--gold-dim);
            background: var(--bg-surface);
          }
        }
      `}</style>

      <div className="app" data-theme={theme}>
        {isPhone ? renderPhone() : (
        <main className="container">
          {/* ── TOPBAR ── */}
          <div className="topbar">
            <div>
              <h1 className="page-title">總部營收戰情室</h1>
            </div>
            <div className="topbar-right">
              <button
                type="button"
                className="btn-add desk-only solid"
                onClick={() => jumpToDay(0)}
                title="跳到下面表格今天那一列，游標停在第一格"
              >
                <CalendarDays size={15} />
                填今天的數字
              </button>
              <button
                type="button"
                className="theme-toggle"
                onClick={toggleTheme}
                title={theme === "dark" ? "切換淺色模式" : "切換深色模式"}
                aria-label={theme === "dark" ? "切換淺色模式" : "切換深色模式"}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {theme !== "dark" ? (
                    <>
                      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                    </>
                  ) : (
                    <>
                      <circle cx="12" cy="12" r="5" />
                      <line x1="12" y1="1" x2="12" y2="3" />
                      <line x1="12" y1="21" x2="12" y2="23" />
                      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                      <line x1="1" y1="12" x2="3" y2="12" />
                      <line x1="21" y1="12" x2="23" y2="12" />
                      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                    </>
                  )}
                </svg>
              </button>
              <FeedBadge
                feedAt={feedAt}
                feedAtShopee={feedAtShopee}
                feedDataTo={feedDataTo}
                feedDataToShopee={feedDataToShopee}
                loading={!hydrated}
              />
              <SyncBadge
                syncState={syncState}
                lastSyncedAt={lastSyncedAt}
                onRetry={retrySync}
              />
              {/* 年度＋月份包成一組：平常 display:contents（等於沒包，桌機／手機排版不變）；
                  601–900px 一排放不下時兩顆一起換行，不會只有月份落單掉到下一行 */}
              <div className="selector-group">
              <div className="selector-box">
                <div className="selector-label">年度</div>
                <div className="selector-row">
                  <select
                    value={activeYear}
                    onChange={(e) => setActiveYear(e.target.value)}
                    aria-label="選擇會計年度"
                  >
                    {YEAR_OPTIONS.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} color="var(--text-dim)" />
                </div>
              </div>
              <div className="selector-box">
                <div className="selector-label">月份</div>
                <div className="selector-row">
                  <select
                    value={activeMonth}
                    onChange={(e) => loadMonth(e.target.value)}
                    aria-label="選擇月份"
                  >
                    {MONTH_TABS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} color="var(--text-dim)" />
                </div>
              </div>
              </div>
            </div>
          </div>

          {/* 月初捷徑（1-3 日一律顯示）：直接切到上一會計月看收官；文案依日期與餵數狀態分流 */}
          {_today.getDate() <= 3 && _isRunningMonth(activeMonth) && (
            <div className="month-start-hint">
              <span>
                {_today.getDate() === 1
                  ? `${activeMonth}剛開始，第一天的數字明天早上 07:30 會進來。要先看上個月的結果嗎？`
                  : currentRevenue === 0
                  ? `${activeMonth}第一天的數字早上 07:30 會進來；過了 07:30 還是空的，看右上角寫數字到哪一天。`
                  : `${activeMonth}才開始幾天，要看上個月整個月的結果按這裡。`}
              </span>
              <button type="button" className="btn-add" onClick={jumpToPrevMonth}>
                看上個月
              </button>
            </div>
          )}

          {/* ── KPI CARDS ── */}
          <section className="grid-3">
            <KPICard
              title="年度累計營收"
              helper={`${activeYear} 年 4 月起`}
              value={money(ytd)}
              delta={
                ytd > 0
                  ? ytdLastYear > 0
                    ? `比去年同期 ${ytdYoY >= 0 ? "+" : ""}${ytdYoY.toFixed(1)}%`
                    : noCompareText(fullLastYear, true)
                  : "還沒有資料"
              }
              tone={ytdYoY > 0 ? "green" : ytdYoY < 0 ? "red" : "gray"}
              icon={DollarSign}
              muted={ytd === 0}
              variant="primary"
              foot={
                ytdLastYear > 0
                  ? `${ytdCmp < ytdLastYear ? "少" : "多"} ${money(Math.abs(ytdCmp - ytdLastYear))}，去年同期 ${money(ytdLastYear)}`
                  : ""
              }
            />
            <KPICard
              title={`${activeMonth}營收`}
              helper={
                _isRunningMonth(activeMonth)
                  ? (isDense ? recentDaysText.replace(/^(含今天 [^，]*）)，.*$/, "$1") : recentDaysText) || runningUpTo
                  : paceInfo.status === "past"
                  ? pastUpTo
                  : "還沒開始"
              }
              value={money(currentRevenue)}
              delta={
                currentRevenue > 0
                  ? monthYoyBase > 0
                    ? `比去年${yoyWord} ${
                        yoy >= 0 ? "+" : ""
                      }${yoy.toFixed(1)}%`
                    : noCompareText(currentChart.lastYear, _isRunningMonth(activeMonth))
                  : noRevenueText
              }
              tone={yoy > 0 ? "green" : yoy < 0 ? "red" : "gray"}
              icon={TrendingUp}
              muted={yoyMuted}
              variant="soft"
              pill={monthState}
              aside={yoyAside}
              why={monthWhy}
              bar={
                currentTarget > 0
                  ? {
                      pct: achieveRate,
                      label: `達成 ${achieveRate.toFixed(0)}%`,
                      ...(paceInfo.status === "current" && {
                        due: monthDuePct ?? paceInfo.timePct,
                        note:
                          monthDuePct === null
                            ? `時間過了 ${paceInfo.timePct.toFixed(0)}%`
                            : `去年這時候 ${monthDuePct.toFixed(0)}%`,
                      }),
                    }
                  : null
              }
            />
            <KPICard
              title="年度目標達成率"
              helper={`目標 ${money(annualTarget)}${monthNeeds && annualPair ? `，還差 ${money(gapToAnnual)}` : ""}${prevYearOpen ? "（還會變）" : ""}`}
              value={`${annualRate.toFixed(1)}%`}
              delta={
                annualDuePct !== null && !yearDone
                  ? `去年這時候做到 ${annualDuePct.toFixed(1)}%`
                  : currentRevenue > 0
                  ? `本月達成 ${achieveRate.toFixed(1)}%`
                  : noRevenueText
              }
              tone="gray"
              icon={Target}
              muted={targetMuted}
              variant="neutral"
              pill={ytdTarget > 0 ? { text: paceState.text, tone: paceState.pill } : null}
              bar={annualTarget > 0 ? { pct: annualRate, due: yearDone ? null : annualDuePct } : null}
            />
          </section>

          {/* ── TREND + SUMMARY ── */}
          <section className="grid-main">
            <div className="card section-card trend-card">
              <SectionHeader
                icon={TrendingUp}
                title="營收趨勢總覽"
                desc={
                  <>
                    <span className="lg-item">
                      <i className="lg" style={{ background: trendChannel === "all" ? tc.gold : colorOf(trendChannel, 0, theme), opacity: 0.5 }} />
                      {activeYear} 年度
                    </span>
                    <span className="lg-item">
                      <i className="lg line" />
                      前一年{Number(targetGrowthRate) === 0 ? "（也是目標）" : ""}
                    </span>
                    {Number(targetGrowthRate) !== 0 && <span className="lg-item"><i className="lg goal" />目標</span>}
                    {trendRest > 0 && <span className="lg-item"><i className="lg next" />月底預估</span>}
                    <span className="lg-item">月份下面＝比去年{isDense ? "多少 %" : ""}</span>
                    {!isDense && <span className="lg-item">點長條切到那個月</span>}
                  </>
                }
                right={
                  <div
                    style={{ display: "flex", alignItems: "center", gap: "calc(8 * var(--u))" }}
                  >
                    <div className="field-box">
                      <span>通路</span>
                      <select
                        value={trendChannel}
                        onChange={(e) => setTrendChannel(e.target.value)}
                        aria-label="選擇趨勢圖通路"
                      >
                        <option value="all">全部</option>
                        {yearChannels.map((k) => (
                          <option key={k} value={k}>
                            {labelOf(k)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} color="var(--text-dim)" />
                    </div>
                  </div>
                }
              />
              <div className="trend-layout">
                <div className="trend-chart-col">
                  {/* 圖表吃可用高度但封頂 520：柱差更好讀、又不會稀疏；
                      殘餘差額由右側統計卡 space-between 吸收，底部依然切齊 */}
                  <div
                    ref={trendBoxRef}
                    className="trend-chart-box"
                    style={{
                      flex: 1,
                      minHeight: "calc(380 * var(--u))",
                      maxHeight: "calc(520 * var(--u))",
                      marginTop: "calc(4 * var(--u))",
                    }}
                  >
                    <ResponsiveContainer width="100%" height="100%">
                      {/* accessibilityLayer={false}：recharts 3 預設會讓整張圖能被聚焦、用方向鍵逐月看提示框。
                          副作用是滑鼠點一下長條（跳月份）圖就拿到焦點，提示框從此卡在圖上，滑鼠移開也不消失，
                          要點別的地方才會收掉。這張圖每個月的數字在月份頁籤、右邊的統計卡與下方表格都有，
                          所以關掉，回到「滑鼠移上去才出現、移開就消失」。recharts 2 沒有這個預設，加了也無害 */}
                      {trendChart(false)}
                    </ResponsiveContainer>
                  </div>
                </div>
                <div className="right-stack">
                  <div className="stat-soft">
                    <div className="stat-label">
                      <Zap size={14} />
                      {paceInfo.status === "past" ? "有沒有達標" : `${daysInTitle ? `剩 ${paceInfo.remaining} 天，` : `${activeMonth} `}每天還要做`}
                    </div>
                    <div className="stat-value">
                      {!paceInfo.hasTarget
                        ? "沒有目標"
                        : paceInfo.status === "current"
                        ? paceInfo.needDaily <= 0
                          ? "✓ 已達標"
                          : money(paceInfo.needDaily)
                        : paceInfo.status === "past"
                        ? achieveRate >= 100
                          ? "✓ 已達標"
                          : pastGapText
                          ? "還沒齊"
                          : "未達標"
                        : "還沒開始"}
                    </div>
                    <div className="stat-note">
                      {!paceInfo.hasTarget
                        ? noTargetText
                        : paceInfo.status === "current"
                        ? paceInfo.needDaily <= 0
                          ? `已經超過月目標，還剩 ${paceInfo.remaining} 天`
                          : daysInTitle
                          ? `${avgWord} ${money(currentDailyAvg)}`
                          : `剩 ${paceInfo.remaining} 天${
                              currentDailyAvg ? `，${avgWord} ${money(currentDailyAvg)}` : ""
                            }`
                        : paceInfo.status === "past"
                        ? `當月達成 ${achieveRate.toFixed(1)}%`
                        : `月目標 ${money(currentTarget)}`}
                    </div>
                  </div>
                  {monthProjection && currentTarget > 0 ? (
                    // 進行中月份（滿 5 天樣本）：這格改成老闆月底最想看的「預估落點」，
                    // 達成率 KPI 卡已經有、不重複
                    <div className="stat-soft">
                      <div className="stat-label">
                        <Target size={14} />
                        月底預估
                      </div>
                      <div
                        className="stat-value"
                        style={
                          monthProjection >= currentTarget
                            ? { color: "var(--green)" }
                            : { color: "var(--red)" }
                        }
                      >
                        {money(monthProjection)}
                      </div>
                      <div className="stat-note">
                        {`${
                          monthProjection >= currentTarget
                            ? `比目標多 ${money(monthProjection - currentTarget)}`
                            : `比目標少 ${money(currentTarget - monthProjection)}`
                        }\n目標的 ${((monthProjection / currentTarget) * 100).toFixed(0)}%，照去年走勢`}
                      </div>
                    </div>
                  ) : (
                    <div className="stat-soft">
                      <div className="stat-label">
                        <Target size={14} />
                        目標進度
                      </div>
                      <div className="stat-value">{achieveRate.toFixed(1)}%</div>
                      <div className="stat-note">
                        {_isRunningMonth(activeMonth) && currentRevenue > 0 && runningCoreDays < MONTH_PROJECTION_MIN_DAYS
                          ? `本月達成率；滿 ${MONTH_PROJECTION_MIN_DAYS} 天後這格改顯示月底預估`
                          : "本月達成率"}
                      </div>
                    </div>
                  )}
                  <div className="stat-soft">
                    <div className="stat-label">
                      <Target size={14} />
                      {paceInfo.hasTarget && gapToTarget >= 0 ? `${activeMonth} 超過目標` : `${activeMonth} 還差`}
                    </div>
                    <div
                      className="stat-value"
                      style={paceInfo.hasTarget && gapToTarget >= 0 ? { color: "var(--green)" } : {}}
                    >
                      {paceInfo.hasTarget ? money(Math.abs(gapToTarget)) : "—"}
                    </div>
                    <div className="stat-note">
                      {!paceInfo.hasTarget
                        ? noTargetText
                        : `目標 ${money(currentTarget)}`}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="card section-card exec-card">
              <SectionHeader
                icon={Target}
                title="年度目標與摘要"
                desc={
                  annualGap === null
                    ? yearDone
                      ? "整年的結果"
                      : "今年做得到目標嗎"
                    : annualGap < 0
                    ? `照目前走勢做不到，大約做到 ${Math.min(99, Math.round((projectedAnnual / annualTarget) * 100))}%`
                    : `照目前走勢做得到，大約做到 ${Math.round((projectedAnnual / annualTarget) * 100)}%`
                }
              />
              <div className="exec-summary">
                <div className="exec-hero">
                  <div className="exec-hero-top">
                    <div>
                      <div className="summary-label">
                        {ytdTarget <= 0
                          ? "目前達成"
                          : yearDone
                          ? `比${paceBase}`
                          : annualGap !== null
                          ? `全年會比目標${annualGap < 0 ? "少" : "多"}`
                          : paceDiff === 0
                          ? "年度進度"
                          : paceDiff < 0
                          ? "年度進度落後"
                          : "年度進度超前"}
                      </div>
                      <div
                        className="exec-hero-value"
                        style={annualGap === null ? undefined : { color: annualGap < 0 ? "var(--red)" : "var(--green)" }}
                      >
                        {ytdTarget <= 0
                          ? `${annualRate.toFixed(1)}%`
                          : annualGap !== null
                          ? money(Math.abs(annualGap))
                          : yearDone || paceDiff === 0
                          ? paceGapText
                          : money(Math.abs(paceDiff))}
                      </div>
                    </div>
                  </div>
                  <div className="exec-hero-grid">
                    {!yearDone && !annualPair && (
                      <div className="exec-mini-stat">
                        <div className="exec-mini-label">{gapToAnnual <= 0 && annualTarget > 0 ? "超過年度目標" : "離年度目標還差"}</div>
                        <div className="exec-mini-value" style={gapToAnnual <= 0 ? { color: "var(--green)" } : {}}>
                          {money(Math.abs(gapToAnnual))}
                        </div>
                      </div>
                    )}
                    <div className="exec-mini-stat">
                      <div className="exec-mini-label">{yearDone ? "全年" : "預估全年"}</div>
                      <div
                        className="exec-mini-value"
                        style={{
                          color: !projectionReady || annualPair
                            ? undefined
                            : projectedAnnual >= annualTarget && ytd > 0
                              ? "var(--green)"
                              : ytd > 0
                              ? "var(--red)"
                              : undefined,
                        }}
                      >
                        {projectedAnnual > 0 ? money(projectedAnnual) : "—"}
                      </div>
                    </div>
                  </div>
                </div>
                <div className={`exec-brief${briefOpen ? " open" : ""}`}>
                  <div className="exec-brief-head">
                    <span className="summary-label">
                      戰情摘要 · 貼 LINE 直接用
                    </span>
                    <button
                      type="button"
                      className="btn-add"
                      onClick={() => setBriefOpen((v) => !v)}
                      aria-expanded={briefOpen}
                    >
                      {briefOpen ? "收起" : "看內容"}
                    </button>
                    <button
                      type="button"
                      className="btn-add"
                      onClick={copyBrief}
                      title="複製摘要文字"
                    >
                      <Copy size={12} />
                      {briefCopied ? "已複製 ✓" : "複製"}
                    </button>
                  </div>
                  {briefOpen && <div className="exec-brief-text">{briefBlocks}</div>}
                </div>
                <div className="exec-side">
                  <div className="summary-box">
                    <div className="summary-label">目標成長</div>
                    <div className="summary-inline">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={targetGrowthRate}
                        onChange={(e) => changeGrowthRate(e.target.value)}
                        className="input"
                        aria-label="目標成長率（百分比）"
                        style={{
                          width: "calc(110 * var(--u))",
                          textAlign: "right",
                          fontSize: "max(12px, calc(26 * var(--t)))",
                          fontWeight: 800,
                        }}
                      />
                      <span
                        style={{
                          paddingBottom: "calc(4 * var(--u))",
                          color: "var(--gold-dim)",
                          fontWeight: 700,
                          fontFamily: "'Noto Sans TC', sans-serif",
                        }}
                      >
                        %
                      </span>
                    </div>
                    <div className="summary-note">
                      目標＝去年全年 ×（1＋成長率）{prevYearOpen ? "。前一年度還沒過完，目標還會變" : ""}
                    </div>
                  </div>
                  <div className="summary-box light">
                    <div
                      className="summary-label"
                      style={{ display: "flex", alignItems: "center", gap: "calc(5 * var(--u))" }}
                    >
                      <Zap size={12} />
                      {remainingCapacity > 0 ? (lastFiscalMonth ? "每天還要做" : monthNeeds ? needLabel : "每個月還要做") : "年度進度"}
                    </div>
                    <div className={`summary-value soft${monthNeeds ? " need-row" : ""}`}>
                      {monthNeeds
                        ? monthNeeds.slice(0, 3).map((m) => (
                            <span key={m.month}>
                              <small>{m.month}</small>
                              {m.wan}<i>萬</i>
                            </span>
                          ))
                        : remainingCapacity > 0
                        ? money(lastFiscalMonth ? needDailyAnnual : needMonthly)
                        : runningMonthTab
                        ? "最後一天"
                        : yearDone
                        ? "全年結束"
                        : "還沒齊"}
                    </div>
                    <div className="summary-note">
                      {remainingCapacity > 0
                        ? lastFiscalMonth
                          ? `${annualPair ? `還差 ${money(gapToAnnual)}\n` : ""}剩 ${runningRemainDays} 天`
                          : monthNeeds
                          ? needNote
                          : `${annualPair ? `還差 ${money(gapToAnnual)}\n` : ""}剩 ${remainShort}${
                              restNeedPct !== null
                                ? `\n要比去年同一段${restNeedPct >= 0 ? "多" : "少"}做 ${Math.abs(restNeedPct).toFixed(0)}%`
                                : avgMonthly > 0
                                ? `\n目前每月 ${money(avgMonthly)}`
                                : ""
                            }`
                        : runningMonthTab
                        ? "年度最後一天，看左邊的「每天還要做」"
                        : yearDone
                        ? "12 個月都有數字了"
                        : "最後幾天的數字還沒進來"}
                    </div>
                    {annualTarget > 0 && ytd > 0 && annualGap === null && (
                      <div className="summary-note" style={{ marginTop: 2 }}>
                        {!projectionReady
                          ? `滿 ${MONTH_PROJECTION_MIN_DAYS} 天後才會預估全年`
                          : projectedAnnual >= annualTarget
                          ? `✓ ${yearDone ? "全年比目標多" : "預估全年多"} ${money(
                              projectedAnnual - annualTarget
                            )}`
                          : `⚠ ${yearDone ? "全年比目標少" : "預估全年少"} ${money(
                              annualTarget - projectedAnnual
                            )}`}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ── PIE + COST ── */}
          <section className="grid-2">
            <div className="card section-card">
              <SectionHeader
                icon={PieIcon}
                title="營收結構"
                desc={
                  donutData.some((d) => channelYoY(d.key, d.value) !== undefined)
                    ? `${activeMonth}，比去年${viewPeriod.whole ? "同月" : "同一段日子"}`
                    : `${activeMonth}${
                        viewPeriod.running && currentRevenue > 0
                          ? `，滿 ${MONTH_PROJECTION_MIN_DAYS} 天後會多一欄跟去年比`
                          : ""
                      }`
                }
              />
              <div className={`pie-layout${isDesk ? " desk" : ""}${isDesk && donutData.length ? " has-data" : ""}${smallCount ? " has-small" : ""}${smallCount && smallStack ? " stack" : ""}`} style={{ "--donut-rows": smallCount ? donutData.length - smallCount : donutRows, "--half": half, "--cols": half * 2 }}>
                <div className="pie-wrap">
                  {deferredRing.slices.length === 0 ? (
                    <div className="pie-empty">
                      這個月還沒有營收
                      {/* 圓圈裡放不下一整句（原本「每天早／上」從中間斷行），完整說明在右邊那格 */}
                      {paceInfo.status === "current" && <span>每天早上 07:30<br />寫入昨天的數字</span>}
                    </div>
                  ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart accessibilityLayer={false}>
                      <Pie
                        data={deferredRing.slices}
                        dataKey="draw"
                        nameKey="name"
                        startAngle={90}
                        endAngle={-270}
                        innerRadius={isDesk ? `${ringInner}%` : ringInner}
                        outerRadius={isDense ? "95%" : isDesk ? "90%" : 110}
                        paddingAngle={1}
                        stroke={tc.bgDeep}
                        strokeWidth={isDense ? 1.5 : 3}
                        rootTabIndex={-1}
                      >
                        {deferredRing.slices.map((entry) => (
                          <Cell key={entry.key} fill={entry.color} />
                        ))}
                        {deferredRing.smallText && (
                          <Label
                            content={({ viewBox }) => (
                              <text
                                className="pie-small"
                                x={viewBox.cx}
                                y={viewBox.cy - (isDense ? 0.7 : 0.76) * (isDesk ? ((Math.min(viewBox.cx, viewBox.cy) - 5) * ringInner) / 100 : ringInner)}
                                textAnchor="middle"
                                dominantBaseline="central"
                              >
                                {deferredRing.smallText}
                              </text>
                            )}
                          />
                        )}
                      </Pie>
                    </PieChart>
                  </ResponsiveContainer>
                  )}
                  {deferredRing.slices.length > 0 && (
                    <div className="pie-center">
                      <div className="big">{money(currentRevenue)}</div>
                      <div className="small">合計</div>
                    </div>
                  )}
                </div>
                <div className="rank-list">
                  {donutData.length === 0 && (
                    <div className="rank-empty">
                      {/* 整句寫成一個字串：JSX 換行會變成一個空白，原本畫面上是「自動餵數 每天早上」 */}
                      {paceInfo.status === "past"
                        ? "這個月沒有營收資料。"
                        : paceInfo.status === "future"
                        ? "這個月還沒開始。"
                        : `${autoNames()}和廣告費每天早上 07:30 會自動寫入昨天的數字，進來後這裡會排出各通路做多少、佔幾成。`}
                    </div>
                  )}
                  {donutData.map((item) => (
                    <div key={item.key} className={`rank-item${ring.smallKeys.includes(item.key) ? " is-small" : ""}`}>
                      <div className="rank-left">
                        <div
                          className="rank-label"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "calc(7 * var(--u))",
                          }}
                        >
                          <span
                            className="dot"
                            style={{ backgroundColor: ring.smallKeys.includes(item.key) ? SMALL_COLOR[theme] || SMALL_COLOR.dark : item.color }}
                          />
                          <span className="rank-name">{item.name}</span>
                        </div>
                      </div>
                      <div className="rank-right">
                        <div className="v1">{num(item.value)}</div>
                        <div className="v2">
                          <span className="rank-pct">
                            {currentRevenue
                              ? ((item.value / currentRevenue) * 100).toFixed(1)
                              : "0.0"}
                            %
                          </span>
                          {(() => {
                            const y = channelYoY(item.key, item.value);
                            if (y === undefined) return null;
                            return (
                              <span className="rank-yoy">
                                {y === null ? (
                                  "去年沒有"
                                ) : y === "later" ? (
                                  "去年這幾天沒有"
                                ) : (
                                  <>
                                    比去年{" "}
                                    <b className={y >= 0 ? "up" : "down"}>
                                      {y > 0 ? "+" : ""}
                                      {y}%
                                    </b>
                                  </>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="card section-card">
              <SectionHeader
                icon={Megaphone}
                title="行銷成本"
                desc={
                  adStory || `ROAS＝花 1 元廣告做到幾元營收${ratioUpTo ? `，都${ratioUpTo}` : ""}`
                }
                right={
                  <div className="cost-total">
                    <strong>{money(roasStats.totalSpend)}</strong>
                    {adYoy.total !== null && (
                      <span title="跟去年比，用平均一天花多少廣告費來比">
                        {adStory ? monthUpTo : `每天平均比去年${activeMonth} ${adYoyText(adYoy.total)}`}
                      </span>
                    )}
                  </div>
                }
              />
              <div className="roas-strip">
                <div className="roas-box">
                  <div className="roas-label">整體 ROAS</div>
                  <div className="roas-value">{roasFmt(roasStats.mer)}</div>
                  <div className="roas-note">
                    {adStory ? "花 1 元廣告做到\n幾元營收（含 POS）" : "總營收（含 POS）\n÷ 總廣告費"}
                  </div>
                </div>
                <div className="roas-box">
                  <div className="roas-label">網店 ROAS</div>
                  <div
                    className={`roas-value ${
                      roasStats.web === null
                        ? ""
                        : roasStats.web >= ROAS_BENCHMARKS.web
                        ? "good"
                        : "bad"
                    }`}
                  >
                    {roasFmt(roasStats.web)}
                  </div>
                  <div
                    className="roas-note"
                    title={`網店營收 ÷（Google＋Meta 廣告費）；平常 ${ROAS_BENCHMARKS.web}x＝Google 廣告帳戶過去的平均水準`}
                    aria-label={`網店 ROAS 基準 ${ROAS_BENCHMARKS.web} 倍，Google 廣告帳戶過去的平均水準`}
                  >
                    平常 {ROAS_BENCHMARKS.web}x
                  </div>
                  {roasVsLastYear("web")}
                </div>
                <div className="roas-box">
                  <div className="roas-label">蝦皮 ROAS</div>
                  <div
                    className={`roas-value ${
                      roasStats.shopee === null
                        ? ""
                        : roasStats.shopee >= ROAS_BENCHMARKS.shopee
                        ? "good"
                        : "bad"
                    }`}
                  >
                    {roasFmt(roasStats.shopee)}
                  </div>
                  <div
                    className="roas-note"
                    title={`蝦皮營收 ÷ 蝦皮廣告費；平常 ${ROAS_BENCHMARKS.shopee}x＝我們自己 2026 年 4–8 月的平常水準（各月 4.0／11.1／13.2／11.1／17.5，取中間值）；綠色＝比平常好`}
                    aria-label={`蝦皮 ROAS 基準 ${ROAS_BENCHMARKS.shopee} 倍，我們自己 2026 年 4 到 8 月的中間值`}
                  >
                    平常 {ROAS_BENCHMARKS.shopee}x
                  </div>
                  {roasVsLastYear("shopee")}
                </div>
                <div className="roas-box">
                  <div className="roas-label">廣告佔營收</div>
                  <div
                    className={`roas-value ${
                      roasStats.adPct !== null && roasStats.adPct > AD_PCT_NORM
                        ? "bad"
                        : ""
                    }`}
                  >
                    {roasStats.adPct === null
                      ? "—"
                      : roasStats.adPct.toFixed(1) + "%"}
                  </div>
                  <div className="roas-note">
                    {`平常 ${AD_PCT_NORM}% 以內${adYoy.share === null ? "" : `\n去年${activeMonth} ${adYoy.share.toFixed(1)}%`}`}
                  </div>
                </div>
                {roasStats.unattributed > 0 && (
                  <div className="roas-box">
                    <div className="roas-label">還沒歸類的廣告費</div>
                    <div className="roas-value bad">
                      {money(roasStats.unattributed)}
                    </div>
                    {/* 原文「新渠道請補進檔頭 AD_ATTRIBUTION 歸因表」是寫給改程式的人看的，
                        老闆新增渠道後看到的是這句——改成他看得懂、知道下一步的說法
                        （要補的地方＝檔頭的 AD_ATTRIBUTION） */}
                    <div className="roas-note">
                      還沒算進任何通路的 ROAS，要歸給哪個通路請跟 Claude 說
                    </div>
                  </div>
                )}
              </div>
              <div className="cost-list">
                {adSpendEntries.map(([key, value]) => {
                  const numeric = n(value);
                  return (
                      <div key={key} className="cost-item">
                        <div className="cost-head">
                          <div>
                            <div className="cost-title" title={AUTO_AD_KEYS.includes(key) ? "每天早上 07:30 自動更新，從 1 號累計到昨天" : undefined}>
                              {labelOf(key)}
                              {!AUTO_AD_KEYS.includes(key) && (
                                <span className="auto-chip" title="自己打的，在下面「填廣告費」改">手填</span>
                              )}
                            </div>
                            <div className="cost-sub">
                              {(() => {
                                const pct = ratioTotals.total ? (numeric / ratioTotals.total) * 100 : 0;
                                const share = numeric > 0 && pct < 0.05 ? "" : `佔營收 ${pct.toFixed(1)}%`;
                                const target =
                                  AD_ATTRIBUTION[key] ||
                                  (currentChannels.includes(key) ? key : null);
                                const v = roasStats.channelRoas[key];
                                const tail = !target
                                  ? "還沒歸類"
                                  : target !== key
                                  ? `算在${labelOf(target)}`
                                  : key === "shopee" || v == null
                                  ? "" // 蝦皮上面已經有一格
                                  : v > 0
                                  ? `ROAS ${v.toFixed(1)}x${share ? "" : "，沒更新會偏高"}`
                                  : "還沒賣出";
                                return [share, tail].filter(Boolean).join(" · ");
                              })()}
                            </div>
                          </div>
                          <div className="inline-actions">
                            <input
                              type="text"
                              inputMode="numeric"
                              className="input flat"
                              data-undo="1"
                              style={{ width: "calc(124 * var(--u))", textAlign: "right" }}
                              value={displayCell(value, `adc-${key}`)}
                              aria-label={`${labelOf(key)} 廣告費用`}
                              title="點一下可以改"
                              onChange={typeCell(`adc-${key}`, (v) => setAdSpendValue(key, v))}
                              onPaste={pasteOne((v) => setAdSpendValue(key, v))}
                              onFocus={(e) => handleCellFocus(e, `adc-${key}`)}
                              onBlur={handleCellBlur}
                            />
                          </div>
                        </div>
                        <div className="progress">
                          <div
                            style={{
                              // 照實際比例畫，只留看得到的最小寬度；全部同一色，紅綠只留給好壞
                              width: `${(numeric / maxAdSpend) * 100}%`,
                              minWidth: numeric > 0 ? 3 : 0,
                            }}
                          />
                        </div>
                      </div>
                    );
                })}
              </div>
            </div>
          </section>

          {/* ── BIG TABLE ── */}
          <section className="card big-table-card">
            <div className="big-header">
              <div>
                <div className="big-header-title">
                  <CalendarDays size={18} color="var(--gold-dim)" />
                  <h2>每日營收與支出管理</h2>
                </div>
                <div className="big-header-note">
                  {theme === "dark" ? "沒框線的自動抓、有框線的自己打" : "米色自動抓、白色自己打"}；空白＝那天沒賣，不用打 0
                </div>
              </div>
              <div className="big-header-right">
                {/* desk-only：復原/重做/匯出/備份/還原都是桌機作業，手機只留「看昨日」
                    （手機版把它們收起來是為了讓標題列不佔掉半個螢幕，功能未移除） */}
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn-add desk-only"
                    onClick={handleUndo}
                    disabled={!canUndo}
                    title="復原 (Ctrl+Z)"
                  >
                    <Undo2 size={13} />
                    復原
                  </button>
                  <button
                    type="button"
                    className="btn-add desk-only"
                    onClick={handleRedo}
                    disabled={!canRedo}
                    title="重做 (Ctrl+Shift+Z / Ctrl+Y)"
                  >
                    <Redo2 size={13} />
                    重做
                  </button>
                  <button
                    type="button"
                    className="btn-add desk-only"
                    onClick={exportCsv}
                    title="匯出當月每日表格（Excel 可直接開啟）"
                  >
                    <Download size={13} />
                    匯出表格
                  </button>
                  <button
                    type="button"
                    className="btn-add desk-only"
                    onClick={exportJson}
                    title="下載完整 JSON 備份（所有年度）"
                  >
                    <Download size={13} />
                    備份
                  </button>
                  <button
                    type="button"
                    className="btn-add desk-only"
                    onClick={() => fileInputRef.current?.click()}
                    title="從 JSON 備份還原（將覆蓋現有資料）"
                  >
                    <Upload size={13} />
                    匯入備份
                  </button>
                  <button
                    type="button"
                    className="btn-add"
                    onClick={() => jumpToDay(-1)}
                    title="跳到昨日那一列，查看最新一天的各通路數字"
                  >
                    <Zap size={13} />
                    看昨日
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    style={{ display: "none" }}
                    onChange={handleImportFile}
                  />
                </div>
              </div>
            </div>

            <div className="work-grid">
              <aside className="work-side">
                {/* Ad Spend Sidebar */}
                <div className="sidebar-box">
                  <div className="sidebar-head">
                    <div className="sidebar-title">
                      <Megaphone size={14} color="var(--gold-dim)" />
                      填廣告費
                      {!adSpendEntries.some(([key]) => AUTO_AD_KEYS.includes(key)) && <small>{monthUpTo}</small>}
                    </div>
                  </div>
                  {adSpendEntries.some(([key]) => AUTO_AD_KEYS.includes(key)) && (
                    <div className="spend-auto">
                      {ratioUpTo ? "打 1 號到昨天的總額" : "打整個月的總額"}；自動抓：{adSpendEntries.filter(([key]) => AUTO_AD_KEYS.includes(key)).map(([key]) => labelOf(key)).join("、")}
                    </div>
                  )}
                  <div className="spend-grid">
                    {adSpendEntries.filter(([key]) => !AUTO_AD_KEYS.includes(key)).map(([key, value]) => (
                      <div key={key} className="mini-card">
                        <div className="mini-label">
                          {labelOf(key)}
                          {manage === "ads" && (
                            <button
                              type="button"
                              className="icon-btn ghost"
                              title={`刪除 ${labelOf(key)}`}
                              aria-label={`刪除廣告渠道 ${labelOf(key)}`}
                              onClick={() => removeAdChannel(key)}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                        <div className="mini-row">
                          <input
                            type="text"
                            inputMode="numeric"
                            className="input"
                            data-undo="1"
                            style={{ flex: 1, textAlign: "right" }}
                            value={displayCell(value, `ads-${key}`)}
                            aria-label={`${labelOf(key)} 廣告費用`}
                            onChange={typeCell(`ads-${key}`, (v) => setAdSpendValue(key, v))}
                            onPaste={pasteOne((v) => setAdSpendValue(key, v))}
                            onFocus={(e) => handleCellFocus(e, `ads-${key}`)}
                            onBlur={handleCellBlur}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                  <div
                    className="desk-only"
                    style={{ marginTop: "calc(10 * var(--u))", display: "flex", gap: "calc(6 * var(--u))" }}
                  >
                    <input
                      value={newAdChannel}
                      onChange={(e) => setNewAdChannel(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && addAdChannel()}
                      placeholder="新增廣告平台"
                      aria-label="新增廣告渠道名稱"
                      className="input"
                    />
                    <button
                      type="button"
                      className="btn-add"
                      onClick={addAdChannel}
                    >
                      <Plus size={13} />
                      新增
                    </button>
                    {adSpendEntries.some(([key]) => !AUTO_AD_KEYS.includes(key)) && manageButton("ads", "廣告平台")}
                  </div>
                </div>

                {/* Orders Sidebar */}
                <div className={`sidebar-box white${manage === "orders" ? " managing" : ""}`}>
                  <div className="orders-head">
                    <div className="sidebar-title">
                      <Wallet size={14} color="var(--gold-dim)" />
                      訂單管理
                      <small>{monthUpTo}</small>
                    </div>
                    <span className="chip">
                      {ordersUnknown ? "未填" : `${totalOrdersAllChannels} 單`}
                    </span>
                  </div>
                  <div className="orders-table-head">
                    <div>通路</div>
                    <div style={{ textAlign: "center" }}>單數</div>
                    <div style={{ textAlign: "center" }}>客單價</div>
                    {manage === "orders" && <div />}
                  </div>
                  <div className="order-list">
                    {orderInfos.map((o) => {
                      // 沒填單數就算不出客單價，寫「—」（2026-11-13）
                      const aov =
                        o.hasOverride && o.count > 0
                          ? Math.round(o.ratioAmount / o.count)
                          : 0;
                      const isFixed = FIXED_CHANNELS.some(
                        (c) => c.key === o.key
                      );
                      return (
                        <div key={o.key} className="order-row">
                          <div
                            className="channel-name"
                            title={autoKeys.includes(o.key) ? "單數每天早上 07:30 自動更新，從 1 號累計到昨天" : undefined}
                          >
                            {labelOf(o.key)}
                          </div>
                          <div>
                            <input
                              type="text"
                              inputMode="numeric"
                              data-undo="1"
                              value={cellDraft?.id === `ord-${o.key}` ? cellDraft.text : o.inputValue}
                              placeholder={o.missing ? "未填" : "0"}
                              aria-label={`${labelOf(o.key)} 訂單數`}
                              onFocus={() => {
                                editSessionRef.current += 1;
                              }}
                              onBlur={handleCellBlur}
                              onChange={typeCell(`ord-${o.key}`, (v) => setOrderOverride(o.key, v))}
                              onPaste={pasteOne((v) => setOrderOverride(o.key, v))}
                              className={`input${autoKeys.includes(o.key) ? " auto" : ""}`}
                              style={{ textAlign: "center" }}
                            />
                          </div>
                          <div>
                            <div
                              title={
                                aov
                                  ? undefined
                                  : !o.hasOverride
                                  ? "還沒填單數，算不出客單價"
                                  : o.count > 0
                                  ? "到昨天還沒有營收，算不出客單價"
                                  : "單數是 0，算不出客單價"
                              }
                              style={{
                                border: "1px solid var(--border)",
                                background: "var(--bg-deep)",
                                borderRadius: 8,
                                padding: "calc(9 * var(--u)) calc(4 * var(--u))",
                                textAlign: "center",
                                fontFamily: "'Noto Sans TC', sans-serif",
                                fontWeight: 700,
                                color: aov
                                  ? "var(--text-secondary)"
                                  : "var(--text-dim)",
                                fontSize: "max(12px, calc(16 * var(--t)))",
                              }}
                            >
                              {aov ? `$${num(aov)}` : "—"}
                            </div>
                          </div>
                          {manage === "orders" && (
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "center",
                            }}
                          >
                            {!isFixed ? (
                              <button
                                type="button"
                                className="icon-btn ghost"
                                title={`刪除 ${labelOf(o.key)}`}
                                aria-label={`刪除通路 ${labelOf(o.key)}`}
                                onClick={() => removeRevenueChannel(o.key)}
                              >
                                <Trash2 size={13} />
                              </button>
                            ) : (
                              <div className="fixed-badge" aria-hidden="true" />
                            )}
                          </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="orders-stats">
                    <div className="stat-box">
                      <div className="s1">日均單量</div>
                      <div className="s2">{avgDailyOrdersAllChannels}</div>
                    </div>
                    <div className="stat-box">
                      <div className="s1">平均客單價</div>
                      <div className="s2">{avgOrderValueAllChannels}</div>
                    </div>
                  </div>
                  {missingOrdersText && (
                    <div
                      style={{
                        marginTop: "calc(10 * var(--u))",
                        fontSize: "max(12px, calc(14 * var(--t)))",
                        lineHeight: 1.5,
                        textWrap: "balance",
                        color: "var(--text-dim)",
                      }}
                    >
                      ※ {missingOrdersText}
                    </div>
                  )}
                  <div
                    className="desk-only"
                    style={{
                      marginTop: "calc(14 * var(--u))",
                      paddingTop: "calc(14 * var(--u))",
                      borderTop: "1px solid var(--border)",
                      display: "flex",
                      gap: "calc(6 * var(--u))",
                    }}
                  >
                    <input
                      value={newRevenueChannel}
                      onChange={(e) => setNewRevenueChannel(e.target.value)}
                      onKeyDown={(e) =>
                        e.key === "Enter" && addRevenueChannel()
                      }
                      placeholder="新增通路"
                      aria-label="新增營收通路名稱"
                      className="input"
                    />
                    <button
                      type="button"
                      className="btn-add"
                      onClick={addRevenueChannel}
                    >
                      <Plus size={13} />
                      新增
                    </button>
                    {monthData.dynamicChannels.length > 0 && manageButton("orders", "通路")}
                  </div>
                </div>
              </aside>

              {/* Table Area */}
              <div style={{ minWidth: 0 }}>
                {preHydrateBlocked && !hydrated && (
                  <div className="auto-warn" role="status">
                    <AlertTriangle size={14} />
                    <span>
                      還沒連上雲端，暫時不能改；連上會自動解鎖。
                    </span>
                  </div>
                )}
                {autoEditNotice && (
                  <div className="auto-warn" role="status">
                    <AlertTriangle size={14} />
                    <span>
                      {autoEditText}
                    </span>
                    <button type="button" onClick={() => setAutoEditNotice(false)}>
                      知道了
                    </button>
                  </div>
                )}
                <div className="toolbar">
                  <div className="toolbar-left">
                    <div className="field-box">
                      <span>年度</span>
                      <select
                        value={activeYear}
                        onChange={(e) => setActiveYear(e.target.value)}
                        aria-label="選擇年度"
                      >
                        {YEAR_OPTIONS.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} color="var(--text-dim)" />
                    </div>
                    {MONTH_TABS.map((m) => (
                      <React.Fragment key={m}>
                      {/* 年度從 4 月起，1–3 月其實是隔年 */}
                      {m === "1月" && <span className="tab-year">{Number(activeYear) + 1}</span>}
                      <button
                        type="button"
                        className={`tab-btn ${
                          activeMonth === m ? "active" : ""
                        }`}
                        onClick={() => loadMonth(m)}
                      >
                        {m}
                      </button>
                      </React.Fragment>
                    ))}
                  </div>
                  {/* 2026-11-13：外框改成 label——原本只有中間那行字（145×16px）點了才有反應，
                      點框的上下留白或放大鏡都沒用。label 包住輸入框，點框內任何地方都會聚焦。
                      「×」原本只有 16×18px，還會讓整排在開始打字時長高 2px：
                      內距加大到約 40px 見方，框高不變 */}
                  <label
                    className="field-box desk-only"
                    style={{ position: "relative", cursor: "text" }}
                  >
                    <Search size={14} color="var(--text-dim)" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      onKeyDown={(e) => e.key === "Escape" && setSearch("")}
                      placeholder="搜尋日期"
                      aria-label="搜尋日期（輸入日數）"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        aria-label="清除搜尋"
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--text-dim)",
                          cursor: "pointer",
                          padding: "calc(11 * var(--u)) calc(12 * var(--u))",
                          margin: "0 calc(-12 * var(--u)) 0 0",
                          fontSize: "max(12px, calc(18 * var(--t)))",
                          fontWeight: 800,
                          lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </label>
                </div>

                {/* 日期區間：快選（全月＋進行中月份的「1-本日」）＋自訂起迄，
                    右側即時比對去年同期與上月同區間（旬快選 2026-08-27 老闆拍板移除） */}
                <div className="range-bar">
                  {[
                    { label: "全月", s: 1, e: 31 },
                    // 「1-本日」＝日曆上的今天（老闆 2026-08-27／09-04 兩次指定：
                    // 「1 號到本日」）。今天尚無資料時金額與 1-昨日相同，但按鈕字面
                    // 必須跟日曆一致——綁「有資料的最後一天」會在 9/4 顯示 1-3 讓人以為壞了。
                    // 右側對照一律照選取區間硬比，不自動砍窗口（砍了會像卡住）。
                    // 月底最後一天與「全月」同範圍，不重複出一顆（避免兩顆同時亮）
                    ...(_isRunningMonth(activeMonth) &&
                    _today.getDate() < daysInMonth
                      ? [
                          {
                            label: `1-${_today.getDate()}`,
                            s: 1,
                            e: _today.getDate(),
                          },
                        ]
                      : []),
                  ].map((p) => {
                    const pEnd = Math.min(p.e, daysInMonth);
                    const isActive =
                      effRangeStart === p.s && effRangeEnd === pEnd;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        className={`tab-btn ${isActive ? "active" : ""}`}
                        onClick={() => {
                          // 選「1-今天」＝跟著日期走，明天自動變成 1-25
                          setRangePicked(p.s !== 1 || p.e !== _today.getDate() || !_isRunningMonth(activeMonth));
                          setRangeStart(1);
                          setRangeEnd(p.e === _today.getDate() && _isRunningMonth(activeMonth) ? 31 : p.e);
                        }}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  <div className="field-box">
                    <span>自訂</span>
                    <select
                      value={effRangeStart}
                      aria-label="區間起日"
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setRangePicked(true);
                        setRangeStart(v);
                        if (v > effRangeEnd) setRangeEnd(v);
                        else if (autoRange) setRangeEnd(effRangeEnd);
                      }}
                    >
                      {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(
                        (d) => (
                          <option key={d} value={d}>
                            {d}日
                          </option>
                        )
                      )}
                    </select>
                    <span>–</span>
                    <select
                      value={effRangeEnd}
                      aria-label="區間迄日"
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setRangePicked(true);
                        setRangeEnd(v);
                        if (v < effRangeStart) setRangeStart(v);
                      }}
                    >
                      {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(
                        (d) => (
                          <option key={d} value={d}>
                            {d}日
                          </option>
                        )
                      )}
                    </select>
                  </div>
                  <div className="range-compare">
                    <div className="range-chip">
                      {effRangeStart}–{effRangeEnd}日 合計{" "}
                      <strong>{money(rangeTotals.total)}</strong>
                    </div>
                    {/* 選到還沒有資料的天數時說清楚，右邊的 YoY／MoM 照選取區間硬比、
                        不動手腳，但要讓偏低的百分比有解釋（不是資料出錯） */}
                    {rangeIncomplete && (
                      <div
                        className="range-chip"
                        title={
                          lastDataDay > 0
                            ? `${rangeNote}；右邊是拿去年、上個月的 ${effRangeStart}–${effRangeEnd} 日整段來比，所以百分比會偏低`
                            : "這個月第一筆數字還沒進來（每天早上 07:30 寫入昨天的數字），進來後右邊才會算百分比"
                        }
                      >
                        {/* 每月 1 號早上資料還沒進來時 lastDataDay＝0，「資料至 0 日」讀不通 */}
                        {`⚠ ${rangeNote}${rangeYoY === null && rangeMoM === null ? "" : "，百分比會偏低"}`}
                      </div>
                    )}
                    <div className="range-chip">
                      {rangeStats.lastYearWhole ? `去年${activeMonth}整月` : "去年同期"}{" "}
                      <strong>
                        {rangeStats.lastYear === null ? "沒有每日資料" : money(rangeStats.lastYear)}
                      </strong>
                      {rangeYoY !== null ? (
                        <span className={rangeIncomplete ? "" : rangeYoY >= 0 ? "up" : "down"}>
                          {rangeYoY >= 0 ? "+" : ""}
                          {rangeYoY.toFixed(1)}%
                        </span>
                      ) : rangeStats.lastYear === null ? null : (
                        <span>—</span>
                      )}
                    </div>
                    <div className="range-chip">
                      {rangeStats.prevMonthTab}{rangeStats.prevWhole ? "整月" : "同一段"}{" "}
                      <strong>{money(rangeStats.prevMonth)}</strong>
                      {rangeMoM !== null ? (
                        <span className={rangeIncomplete ? "" : rangeMoM >= 0 ? "up" : "down"}>
                          {rangeMoM >= 0 ? "+" : ""}
                          {rangeMoM.toFixed(1)}%
                        </span>
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                    <div className="range-group">
                    {/* 0 天時顯示「—」不顯示 $0：區間內還沒有這種日子（例：月初選到週末前），
                        印 $0 會被讀成「那天做 0 元」 */}
                    <div className="range-chip">
                      平日平均{" "}
                      <strong>
                        {dayTypeStats.wdDays
                          ? money(dayTypeStats.avgWeekday)
                          : "—"}
                      </strong>
                      <span>{dayTypeStats.wdDays} 天</span>
                    </div>
                    {holidayTableIncomplete(
                      getCalendarYearMonth(activeYear, activeMonth).calendarYear
                    ) && (
                      <div
                        className="range-chip"
                        title="春節、端午、中秋這些農曆假日，要等政府公布行事曆才能補上"
                      >
                        ⚠{" "}
                        {
                          getCalendarYearMonth(activeYear, activeMonth)
                            .calendarYear
                        }{" "}
                        假日表還沒補齊，平日／假日只供參考
                      </div>
                    )}
                    <div className="range-chip">
                      假日平均{" "}
                      <strong>
                        {dayTypeStats.weDays
                          ? money(dayTypeStats.avgWeekend)
                          : "—"}
                      </strong>
                      <span>{dayTypeStats.weDays} 天</span>
                      {dayTypeStats.diffPct !== null && (
                        <span>
                          比平日 {dayTypeStats.diffPct >= 0 ? "+" : ""}
                          {dayTypeStats.diffPct.toFixed(0)}%
                        </span>
                      )}
                    </div>
                    {(rangeHasToday || rangeSkipToday) && (
                      <span className="range-tail">
                        {rangeSkipToday ? "比較不含今天" : "平均不含今天"}
                      </span>
                    )}
                    </div>
                  </div>
                </div>

                {search && (
                  <div
                    style={{
                      marginBottom: "calc(8 * var(--u))",
                      fontFamily: "'Noto Sans TC', sans-serif",
                      fontSize: "max(12px, calc(16 * var(--t)))",
                      color: "var(--text-dim)",
                      fontWeight: 600,
                    }}
                  >
                    顯示 {filteredRows.length} / {daysInMonth} 天
                  </div>
                )}

                <div className="table-wrap">
                  <div className="table-scroll">
                    <table
                      ref={tableRef}
                      className={currentChannels.length > 8 ? "many" : undefined}
                      aria-label={`${activeYear} 年度 ${activeMonth} 每日營收（各通路）`}
                    >
                      <thead>
                        <tr>
                          <th className="sticky-left" scope="col">
                            日期
                            <MoreDays tableRef={tableRef} days={filteredRows.map((r) => r.day)} />
                          </th>
                          {FIXED_CHANNELS.map((ch) => (
                            <th
                              key={ch.key}
                              scope="col"
                              title={`每天早上 07:30 自動寫入昨天的數字，並更正近 ${ch.key === "shopee" ? "2 個月" : "14 天"}；手動改的隔天會被換掉`}
                            >
                              {ch.label}
                              <small className="th-sub">{lastFilledDay[ch.key] ? `到 ${lastFilledDay[ch.key]}日` : ""}</small>
                            </th>
                          ))}
                          {monthData.dynamicChannels.map((key) => (
                            <th
                              key={key}
                              scope="col"
                              title={
                                laterInfo[key]
                                  ? `${laterInfo[key].late ? `${labelOf(key)} 後面幾天還沒抓到，抓到會自己補齊。` : ""}每天早上 07:30 自動寫入昨天的數字，並更正近 2 個月；手動改的隔天會被換掉`
                                  : undefined
                              }
                            >
                              {labelOf(key)}
                              <small className="th-sub" style={laterInfo[key]?.late ? { color: "var(--warn)" } : undefined}>
                                {laterInfo[key]
                                  ? laterInfo[key].cover ? `${laterInfo[key].late ? "只" : ""}到 ${laterInfo[key].cover}日` : laterInfo[key].late ? "還沒抓到" : ""
                                  : lastFilledDay[key] ? `${isDense ? "上次" : "上次賣"} ${lastFilledDay[key]}日` : "本月沒有"}
                              </small>
                            </th>
                          ))}
                          <th scope="col" className="th-subtotal" style={{ color: "var(--gold)" }}>小計</th>
                        </tr>
                      </thead>
                      <tbody>
                        {/* 搜尋不到任何一天時，原本表頭底下直接接月總計、中間什麼都沒有 */}
                        {filteredRows.length === 0 && (
                          <tr>
                            <td
                              className="table-empty"
                              colSpan={currentChannels.length + 2}
                            >
                              {effRangeStart}–{effRangeEnd} 日裡找不到含「
                              {search.trim().replace(/[^0-9]/g, "")}」的日期
                            </td>
                          </tr>
                        )}
                        {filteredRows.map((row) => {
                          const subtotal = rowTotal(row, currentChannels);
                          const flag = anomalyFlags[row.day];
                          const flagLabel =
                            flag === "spike"
                              ? anomalyTexts[row.day]
                              : flag === "low"
                              ? anomalyTexts[row.day]
                              : flag === "zero"
                              ? "○ 無營收"
                              : null;
                          const { wd, holiday, isOff } =
                            dayInfo[row.day] || {};
                          const isToday = row.day === todayDay;
                          const rowCls = [
                            flag ? `row-${flag}` : "",
                            isToday ? "row-today" : "",
                          ]
                            .filter(Boolean)
                            .join(" ");
                          return (
                            <tr
                              key={row.day}
                              className={rowCls}
                              data-today={isToday ? "true" : undefined}
                            >
                              <td className="sticky-left">
                                {row.day}
                                <span
                                  className={`weekday-badge${
                                    isOff ? " weekend" : ""
                                  }`}
                                  title={holiday || undefined}
                                >
                                  {WEEKDAY_NAMES[wd]}
                                  {holiday ? "·假" : ""}
                                </span>
                                {isToday && (
                                  <span
                                    className="anomaly-badge today"
                                    title={`今天的 ${autoNames()}先自己打，明天早上換成正式數字`}
                                  >
                                    今天自己打
                                  </span>
                                )}
                                {flagLabel && (
                                  <span
                                    className={`anomaly-badge ${flag}`}
                                    title={flag === "zero" ? undefined : "跟這個月平日（或假日）平均一天的營收比"}
                                  >
                                    {flagLabel}
                                  </span>
                                )}
                              </td>
                              {FIXED_CHANNELS.map((ch) => {
                                const cid = `c-${row.day}-${ch.key}`;
                                return (
                                  <td key={ch.key}>
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      className={`cell-input${isToday ? "" : " auto"}`}
                                      style={{ "--min-ch": cellMinCh[ch.key] || 0 }}
                                      data-day={row.day}
                                      data-ch={ch.key}
                                      value={displayCell(row[ch.key], cid)}
                                      aria-label={`${row.day}日 ${ch.label} 營收`}
                                      onChange={typeCell(cid, (v) =>
                                        setRowValue(row.day, ch.key, v)
                                      )}
                                      onFocus={(e) => handleCellFocus(e, cid)}
                                      onBlur={handleCellBlur}
                                      onKeyDown={handleCellKeyDown}
                                      onPaste={handleCellPaste(
                                        row.day,
                                        ch.key
                                      )}
                                    />
                                  </td>
                                );
                              })}
                              {monthData.dynamicChannels.map((key) => {
                                const cid = `c-${row.day}-${key}`;
                                return (
                                  <td key={key}>
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      className={`cell-input${!isToday && autoKeys.includes(key) ? " auto" : ""}`}
                                      placeholder={isMissing(row, key) ? "還沒抓到" : undefined}
                                      style={{ "--min-ch": cellMinCh[key] || 0 }}
                                      data-day={row.day}
                                      data-ch={key}
                                      value={displayCell(row[key], cid)}
                                      aria-label={`${row.day}日 ${labelOf(
                                        key
                                      )} 營收`}
                                      onChange={typeCell(cid, (v) =>
                                        setRowValue(row.day, key, v)
                                      )}
                                      onFocus={(e) => handleCellFocus(e, cid)}
                                      onBlur={handleCellBlur}
                                      onKeyDown={handleCellKeyDown}
                                      onPaste={handleCellPaste(row.day, key)}
                                    />
                                  </td>
                                );
                              })}
                              <td
                                className={`subtotal ${
                                  subtotal > 100000
                                    ? "high"
                                    : subtotal > 0
                                    ? "mid"
                                    : "low"
                                }`}
                              >
                                {subtotal === 0 ? "—" : num(subtotal)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="tfoot-row-upgraded">
                          <td className="tfoot-left upgraded">
                            <div className="tfoot-left-wrap">
                              <div className="tfoot-title">
                                {isFullRange
                                  ? "月總計"
                                  : `${effRangeStart}–${effRangeEnd}日總計`}
                              </div>
                              <MoreDays tableRef={tableRef} days={filteredRows.map((r) => r.day)} below />
                            </div>
                          </td>
                          {FIXED_CHANNELS.map((ch) => (
                            <td
                              key={ch.key}
                              className="tfoot-right upgraded"
                              style={{ color: textColorOf(ch.key, 0, theme) }}
                            >
                              <div className="tfoot-number">
                                {num(displayTotals[ch.key])}
                              </div>
                            </td>
                          ))}
                          {monthData.dynamicChannels.map((key) => (
                            <td key={key} className="tfoot-right upgraded">
                              <div className="tfoot-number muted">
                                {num(displayTotals[key])}
                              </div>
                            </td>
                          ))}
                          <td className="tfoot-right upgraded grand-total">
                            <div className="tfoot-total-value">
                              {num(displayTotals.total)}
                            </div>
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>

                <div className="footer-note">
                  <SyncBadge
                    syncState={syncState}
                    lastSyncedAt={lastSyncedAt}
                    onRetry={retrySync}
                  />
                  <span>
                    {/* 雲端資料還沒讀到之前是鎖住不能改的（blockIfNotHydrated），不能說「存在這台電腦」 */}
                    {!hydrated
                      ? syncState === "error"
                        ? "連不上雲端，暫時不能改；連上會自動解鎖"
                        : "正在讀雲端資料，讀完才能改"
                      : syncState === "error"
                      ? "現在存不到雲端，先存在這台電腦"
                      : "打完自動存"}
                  </span>
                  {runningMonthTab === activeMonth && (
                    <span>{lateKeys.length ? `${lateNames} 連上後補，其他自動的明早換` : `${autoNames()}明早換`}</span>
                  )}
                  <span>Tab 往右、Enter 往下、Ctrl+Z 復原，可以從 Excel 整塊貼上</span>
                </div>
              </div>
            </div>
          </section>
        </main>
        )}
      </div>
    </>
  );
}

/* =========================
   Error Boundary
   任何 render 錯誤都不再整頁白屏：資料仍在雲端與 localStorage，
   重新載入即可恢復
========================= */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("Dashboard crashed:", error, info);
  }
  render() {
    if (!this.state.error) return this.props.children;
    let dark = false;
    try {
      dark = localStorage.getItem("hq_warroom_theme") === "dark";
    } catch {}
    const c = dark
      ? { bg: "#1F1E1B", fg: "#F2EFE8", dim: "#B8B3A8", line: "#4A4740", btn: "#F2EFE8", btnFg: "#1F1E1B" }
      : { bg: "#FAF9F6", fg: "#1F1E1B", dim: "#5E5A52", line: "#CFCAC0", btn: "#1F1E1B", btnFg: "#FFFFFF" };
    const btn = { padding: "12px 24px", borderRadius: 10, fontSize: 18, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" };
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: c.bg,
          color: c.fg,
          fontFamily: "'Noto Sans TC', system-ui, sans-serif",
          padding: 24,
        }}
      >
        <div style={{ maxWidth: 520, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 12px", fontSize: 28 }}>畫面出了問題</h2>
          <p style={{ color: c.dim, fontSize: 18, lineHeight: 1.7, margin: 0 }}>
            數字都還在雲端，按「重新載入」就會回來。一直出現的話，把這個畫面拍給 Claude 看。
          </p>
          <div style={{ display: "flex", gap: 12, justifyContent: "center", marginTop: 24 }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ ...btn, border: "1px solid " + c.btn, background: c.btn, color: c.btnFg }}
            >
              重新載入
            </button>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              style={{ ...btn, border: "1px solid " + c.line, background: "transparent", color: c.fg }}
            >
              先試著繼續
            </button>
          </div>
          <p style={{ color: c.dim, fontSize: 14, margin: "24px 0 0", wordBreak: "break-word" }}>
            {String(this.state.error?.message || this.state.error).slice(0, 200)}
          </p>
        </div>
      </div>
    );
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <Dashboard />
    </ErrorBoundary>
  );
}
