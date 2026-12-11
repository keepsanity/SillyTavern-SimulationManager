/**
 * SillyTavern - Simulation Manager
 * 확장 설정(기본값/검증) 및 표시(브랜딩) 헬퍼
 */

import { extension_settings } from '../../../extensions.js';
import {
    EXTENSION_NAME,
    SIM_ICON_PRESETS,
    LORE_ACTIVATION,
    LORE_ACTIVATION_LABELS,
    LORE_POSITION_LABELS,
    LORE_DEFAULT_DEPTH,
    TRANSLATION_PROMPT,
} from './constants.js';
import { normalizeSimPosition } from './utils.js';

const defaultSettings = {
    notificationsEnabled: true,
    // 모아보기 인덱스: { chatKey: { chatName, count, lastAt, avatar?, chName?, fileName?, groupId?, groupChatId? } }
    // 다시 읽어올 때 쓰는 건 캐릭터 채팅이면 avatar+chName+fileName, 그룹이면 groupChatId.
    // 시뮬 본문은 여기 안 들어간다 — 원본은 채팅 파일, 본문 캐시는 store.js 메모리.
    globalIndex: {},
    // 인덱스를 다시 만들어야 하는 상태면 true (다음 모아보기에서 스캔)
    globalIndexStale: false,
    // 인덱스 키 형식 버전. 안 맞으면 stale 로 올려 재스캔시킨다.
    globalIndexVersion: 0,
    // 번역 설정
    translationEnabled: false,
    translationTargetLang: '한국어',
    // null 이면 기본 지시, '' 이면 지시 없이 본문만
    translationPrompt: null,
    translationCustomPrompt: '',
    translationProfileId: '',
    translationVertexAuthMode: 'express', // 'express' | 'full'
    // 기본 주입 위치 ('depth_0' | 'temp_message' | 'depth_1' | 'bottom')
    defaultInjectPosition: 'depth_0',
    // 표시(브랜딩) 설정: 지팡이 버튼 + 헤더에 공통 적용
    displayName: '시뮬레이션',
    displayIcon: 'fa-flask',
    // 강조색 직접 지정 ('#rrggbb'). 비어 있으면 테마를 따라간다
    accentColor: '',
    // 저장된 프롬프트 불러오기 정렬 ('newest' | 'oldest' | 'name')
    promptSortOrder: 'newest',
    // 전송 전 프롬프트 확인(인터셉트) — 켜면 생성 직전 최종 프롬프트를 보여주고 전송/취소를 묻는다
    promptIntercept: false,
    // 로어북 엔트리 생성 — 팝업이 미리 채워질 기본값들
    loreSummaryPrompt: '',              // 비우면 LORE_SUMMARY_PROMPT 사용
    loreProfileId: '',                  // 비우면 현재 API/프리셋으로 요약
    loreDefaultActivation: LORE_ACTIVATION.NORMAL,
    loreDefaultPosition: 0,             // LORE_POSITIONS.BEFORE_CHAR
    loreDefaultDepth: LORE_DEFAULT_DEPTH,
    loreLastLorebook: '',               // 마지막으로 저장한 로어북 이름
};

/**
 * 모아보기 인덱스 키 형식 버전.
 * 1: 최초 (그룹은 `group_<groupId>`)
 * 2: 그룹 키에 채팅 id 포함 — 그룹 하나에 채팅이 여럿이라 덮어써지고 있었다
 */
const GLOBAL_INDEX_VERSION = 2;

export const PROMPT_SORT_ORDERS = ['newest', 'oldest', 'name'];

export function ensureSettings() {
    if (!extension_settings[EXTENSION_NAME]) {
        extension_settings[EXTENSION_NAME] = structuredClone(defaultSettings);
    }
    const s = extension_settings[EXTENSION_NAME];
    if (typeof s.notificationsEnabled !== 'boolean') s.notificationsEnabled = true;
    if (!s.globalIndex || typeof s.globalIndex !== 'object') s.globalIndex = {};
    if (typeof s.globalIndexStale !== 'boolean') s.globalIndexStale = false;
    // 키 형식이 바뀌면 예전 키가 유령으로 남는다. 재스캔하면 스캔이 쳐낸다.
    if (s.globalIndexVersion !== GLOBAL_INDEX_VERSION) {
        s.globalIndexVersion = GLOBAL_INDEX_VERSION;
        s.globalIndexStale = true;
    }
    // s.globalSimulations(구버전 본문 사본)는 여기서 건드리지 않는다.
    // store.js 의 migrateLegacyGlobalStore() 가 백업한 뒤 지운다.
    if (typeof s.translationEnabled !== 'boolean') s.translationEnabled = false;
    if (!s.translationTargetLang) s.translationTargetLang = '한국어';
    if (typeof s.translationCustomPrompt !== 'string') s.translationCustomPrompt = '';
    // 예전 '추가 지시'는 기본 지시 뒤에 붙여 한 칸으로 합친다
    if (s.translationPrompt !== null && typeof s.translationPrompt !== 'string') {
        const old = s.translationCustomPrompt.trim();
        s.translationPrompt = old ? `${TRANSLATION_PROMPT}\n\n${old}` : null;
        s.translationCustomPrompt = '';
    }
    if (typeof s.translationProfileId !== 'string') s.translationProfileId = '';
    if (typeof s.translationVertexAuthMode !== 'string' || s.translationVertexAuthMode === '') s.translationVertexAuthMode = 'express';
    if (typeof s.defaultInjectPosition !== 'string') s.defaultInjectPosition = 'depth_0';
    if (typeof s.displayName !== 'string' || s.displayName.trim() === '') s.displayName = '시뮬레이션';
    if (typeof s.displayIcon !== 'string' || s.displayIcon.trim() === '') s.displayIcon = 'fa-flask';
    if (!/^#[0-9a-f]{6}$/i.test(s.accentColor || '')) s.accentColor = '';
    if (!PROMPT_SORT_ORDERS.includes(s.promptSortOrder)) s.promptSortOrder = 'newest';
    if (typeof s.promptIntercept !== 'boolean') s.promptIntercept = false;
    if (typeof s.loreSummaryPrompt !== 'string') s.loreSummaryPrompt = '';
    if (typeof s.loreProfileId !== 'string') s.loreProfileId = '';
    if (!Object.hasOwn(LORE_ACTIVATION_LABELS, s.loreDefaultActivation)) s.loreDefaultActivation = LORE_ACTIVATION.NORMAL;
    if (!Object.hasOwn(LORE_POSITION_LABELS, s.loreDefaultPosition)) s.loreDefaultPosition = 0;
    s.loreDefaultDepth = normalizeLoreDepth(s.loreDefaultDepth);
    if (typeof s.loreLastLorebook !== 'string') s.loreLastLorebook = '';
}

/** 깊이는 0 이상의 정수만. 이상한 값은 코어 기본값으로. */
export function normalizeLoreDepth(v) {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : LORE_DEFAULT_DEPTH;
}

/** 로어북 팝업이 미리 채워둘 기본값 묶음. */
export function getLoreDefaults() {
    ensureSettings();
    const s = extension_settings[EXTENSION_NAME];
    return {
        activation: s.loreDefaultActivation,
        position: Number(s.loreDefaultPosition),
        depth: normalizeLoreDepth(s.loreDefaultDepth),
        lastLorebook: s.loreLastLorebook,
    };
}

export function getDisplayName() {
    ensureSettings();
    return extension_settings[EXTENSION_NAME].displayName;
}

export function getDisplayIcon() {
    ensureSettings();
    const icon = extension_settings[EXTENSION_NAME].displayIcon;
    // 프리셋에 없는 값이면 기본값으로 폴백 (잘못된 클래스 주입 방지)
    return SIM_ICON_PRESETS.includes(icon) ? icon : 'fa-flask';
}

const THEME_COLOR_VARS = ['--SmartThemeUnderlineColor', '--SmartThemeQuoteColor', '--SmartThemeEmColor', '--SmartThemeBorderColor'];
/** 이보다 무채색에 가까우면 강조색으로 안 쓴다 (회색·검정 계열 테마) */
const MIN_ACCENT_CHROMA = 24;

function parseColor(value) {
    const v = String(value || '').trim();
    let m = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
    m = v.match(/^#([0-9a-f]{6})$/i);
    if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
    return null;
}

/**
 * 테마 색 가운데 가장 선명한 것을 고른다. ST 에는 '강조색' 변수가 따로 없어서
 * 테마마다 포인트 색을 밑줄·인용·기울임·테두리 중 다른 칸에 넣어 둔다.
 * @returns {string} 'rgb(r, g, b)' 또는 선명한 색이 없으면 ''
 */
export function pickThemeAccent(readVar) {
    let best = null;
    let bestChroma = MIN_ACCENT_CHROMA;
    for (const name of THEME_COLOR_VARS) {
        const c = parseColor(readVar(name));
        if (!c || c.a < 0.5) continue;
        const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
        if (chroma > bestChroma) { best = c; bestChroma = chroma; }
    }
    return best ? `rgb(${best.r}, ${best.g}, ${best.b})` : '';
}

/** 강조색 반영: 직접 지정한 색이 있으면 그것, 없으면 테마에서 고른 색. */
export function applyAccentColor() {
    ensureSettings();
    const root = document.documentElement;
    const set = (name, value) => (value ? root.style.setProperty(name, value) : root.style.removeProperty(name));
    set('--sim-accent-user', extension_settings[EXTENSION_NAME].accentColor);
    const styles = getComputedStyle(root);
    set('--sim-accent-auto', pickThemeAccent(name => styles.getPropertyValue(name)));
}

export function getDefaultInjectPosition() {
    ensureSettings();
    return normalizeSimPosition(extension_settings[EXTENSION_NAME].defaultInjectPosition);
}
