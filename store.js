/**
 * SillyTavern - Simulation Manager
 * 시뮬 저장소 · 모아보기 인덱스 · 백업/정리
 *
 * 저장 모델
 * - 원본:      채팅 .jsonl 의 chat_metadata[EXTENSION_NAME].simulations
 * - 인덱스:    extension_settings 의 globalIndex — 방마다 이름·개수·최신시각·출처만 (수 KB)
 * - 본문:      memCache — 휘발성. 모아보기에서 방을 펼칠 때만 채운다
 *
 * 1.5.0 전에는 시뮬 본문 전체를 globalSimulations 로 settings.json 에 복사해 뒀다.
 * 설정 파일이 수십 MB 로 불어나고, 시뮬 하나 저장할 때마다 그 전체를 다시 쓰는 게 문제라
 * 인덱스만 남기고 본문은 필요할 때 채팅 파일에서 읽도록 바꿨다.
 * 기존 사용자 처리는 migrateLegacyGlobalStore() 참고.
 */

import { extension_settings, getContext } from '../../../extensions.js';
import { chat_metadata, saveChatDebounced, saveSettingsDebounced, getRequestHeaders, cancelDebouncedChatSave } from '../../../../script.js';
import { EXTENSION_NAME, DEBUG_PREFIX } from './constants.js';
import { ensureSettings } from './config.js';
import { applySwap, getSimAliases } from './utils.js';
import { S } from './state.js';
import { uuidv4 } from '../../../utils.js';
import * as chaptersApi from './chapters.js';

// ============================================
// Sim 헬퍼
// ============================================
export function getEffectivePromptText(sim) {
    return applySwap(sim?.promptText || '', !!sim?.swapCharUser, !!sim?.swapPronouns, getSimAliases(sim));
}

/**
 * 시뮬 목록/상세에 표시할 제목.
 * 사용자가 직접 지정한 customTitle 이 최우선 (프롬프트 자동 동기화로 덮이지 않음).
 */
export function getSimDisplayTitle(sim) {
    if (sim?.customTitle && sim.customTitle.trim()) return sim.customTitle.trim();
    if (sim?.promptName) return sim.promptName;
    const pt = sim?.promptText || '';
    if (!pt) return '(제목 없음)';
    return pt.length > 80 ? pt.slice(0, 80) + '...' : pt;
}

export function getSimulations() {
    if (!chat_metadata[EXTENSION_NAME]) {
        chat_metadata[EXTENSION_NAME] = { simulations: [] };
    }
    if (!Array.isArray(chat_metadata[EXTENSION_NAME].simulations)) {
        chat_metadata[EXTENSION_NAME].simulations = [];
    }
    return chat_metadata[EXTENSION_NAME].simulations;
}

/** 새 시뮬은 전부 여기로 들어온다 — 지금 챕터를 찍고 목록에 넣는다. */
export function addSim(sim) {
    const sims = getSimulations();
    chaptersApi.stampChapter(chat_metadata[EXTENSION_NAME], sim);
    sims.push(sim);
    return sim;
}

// ============================================
// 챕터 (현재 방)
// ============================================
function chapterStore() {
    getSimulations();
    return chat_metadata[EXTENSION_NAME];
}

export const getChapters = () => chaptersApi.listChapters(chapterStore());
export const getActiveChapterId = () => chaptersApi.activeChapterId(chapterStore());
export const getSimsInChapter = id => chaptersApi.simsInChapter(chapterStore(), id);
export const getChapterIdOf = sim => chaptersApi.chapterIdOf(sim, getChapters());

/** 보던 챕터는 따로 저장하지 않는다 — 탭 한 번에 채팅 전체를 올리지 않게. 다음 저장 때 같이 실린다. */
export function setActiveChapter(id) {
    chaptersApi.setActiveChapter(chapterStore(), id);
}

export function addChapter(name) {
    const chapter = chaptersApi.addChapter(chapterStore(), name, uuidv4);
    saveChatDebounced();
    return chapter;
}

export function renameChapter(id, name) {
    const ok = chaptersApi.renameChapter(chapterStore(), id, name);
    if (ok) saveChatDebounced();
    return ok;
}

/** 시뮬까지 지울 땐 저장을 확인하고, 안 되면 챕터와 시뮬을 되돌린 뒤 던진다. */
export async function deleteChapter(id, opts) {
    const store = chapterStore();
    const sims = store.simulations;
    const before = {
        sims: sims.slice(),
        chapterIds: sims.map(sim => sim.chapterId),
        had: Array.isArray(store.chapters),
        chapters: store.chapters?.slice(),
        active: store.activeChapterId,
    };
    const result = chaptersApi.deleteChapter(store, id, opts);
    if (!result.removed) return result;
    if (!opts?.deleteSims) {
        saveSimulations();
        return result;
    }
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.splice(0, sims.length, ...before.sims);
        before.sims.forEach((sim, i) => {
            if (before.chapterIds[i] === undefined) delete sim.chapterId; else sim.chapterId = before.chapterIds[i];
        });
        if (before.had) store.chapters = before.chapters; else delete store.chapters;
        if (before.active) store.activeChapterId = before.active; else delete store.activeChapterId;
        throw e;
    }
    return result;
}

export function moveSimToChapter(sim, id) {
    const ok = chaptersApi.moveSimToChapter(chapterStore(), sim, id);
    if (ok) saveSimulations();
    return ok;
}

/** 다른 방 시뮬 배열(모아보기·백업)에 딸린 챕터 목록. 열려 있는 방이면 그 방 것. */
const chaptersOfSims = new WeakMap();
export function getChaptersForSims(sims) {
    if (sims === chat_metadata[EXTENSION_NAME]?.simulations) return getChapters();
    return chaptersApi.listChapters({ chapters: chaptersOfSims.get(sims) });
}

/** 백업에 넣을 챕터 목록. 챕터를 안 쓰는 방이면 null. */
function storedChaptersOf(sims) {
    const store = chat_metadata[EXTENSION_NAME];
    const chapters = sims === store?.simulations ? store.chapters : chaptersOfSims.get(sims);
    return Array.isArray(chapters) && chapters.length ? chapters : null;
}

export function saveSimulations() {
    saveChatDebounced();
    syncToGlobal();
}

/** Core saveChat may swallow errors. Read back before reporting a generation as saved. */
export async function saveSimulationsVerified() {
    const key = getCurrentChatKey();
    const source = getCurrentChatSource();
    const expected = JSON.stringify(getSimulations());
    S.unsavedChatKey = key;
    cancelDebouncedChatSave();
    await getContext().saveChat();
    const saved = await fetchSimsFromChatFile(source);
    if (key !== getCurrentChatKey() || JSON.stringify(saved) !== expected) {
        throw new Error('시뮬 저장을 확인하지 못했습니다. 현재 결과를 보존한 채 다시 시도해주세요.');
    }
    syncToGlobal();
    S.unsavedChatKey = null;
}

// ============================================
// 채팅 식별
// ============================================
/**
 * 그룹은 방 하나에 채팅이 여러 개다. `group.chats` 가 채팅 id 목록이고
 * `group.chat_id` 가 지금 열려 있는 것. /api/chats/group/get 도 그룹 id 가 아니라
 * **채팅 id** 를 받는다(<id>.jsonl 을 그대로 읽음). 그룹 id 로 키를 잡으면
 * 같은 그룹의 채팅들이 한 칸을 덮어쓰고, 불러올 때도 엉뚱한 파일을 읽게 된다.
 */
function getGroup(context, groupId) {
    return (context.groups || []).find(g => String(g.id) === String(groupId));
}

function groupChatIds(group) {
    if (Array.isArray(group?.chats) && group.chats.length) return group.chats.map(String);
    return group?.chat_id ? [String(group.chat_id)] : [];
}

function groupChatKey(groupId, chatId) {
    return `group_${groupId}_${chatId}`;
}

/** 채팅이 여럿인 그룹은 어느 채팅인지 구분되게 이름에 붙여 준다. */
function groupChatLabel(group, chatId, chatCount) {
    const name = group?.name || '그룹 채팅';
    return chatCount > 1 ? `${name} / ${chatId}` : name;
}

export function getCurrentChatKey() {
    try {
        const context = getContext();
        if (context.groupId) {
            const group = getGroup(context, context.groupId);
            const chatId = group?.chat_id || context.chatId || context.groupId;
            return groupChatKey(context.groupId, chatId);
        }
        // 캐릭터 이름 + 채팅 파일명 (스캔 키와 동일 형식)
        const charIdx = context.characterId;
        const characters = context.characters || [];
        const char = characters[charIdx];
        if (char) {
            // char.chat = 현재 열린 채팅 파일명 (확장자 없음)
            return `${char.name}_${char.chat || context.chatId || 0}`;
        }
        const charName = context.name2 || 'unknown';
        const chatId = context.chatId ?? 0;
        return `${charName}_${chatId}`;
    } catch {
        return null;
    }
}

export function getCurrentChatDisplayName() {
    try {
        const context = getContext();
        if (context.groupId) {
            const group = getGroup(context, context.groupId);
            if (group) return groupChatLabel(group, group.chat_id, groupChatIds(group).length);
            return context.name2 || '그룹 채팅';
        }
        const charIdx = context.characterId;
        const characters = context.characters || [];
        const char = characters[charIdx];
        const chatFile = char?.chat || context.chatId || '';
        if (chatFile) {
            return String(chatFile);
        }
        return context.name2 || '알 수 없는 채팅';
    } catch {
        return '알 수 없는 채팅';
    }
}

/**
 * 지금 열려 있는 채팅을 나중에 다시 읽어올 수 있는 최소 정보.
 * 인덱스에 같이 넣어 둬야 모아보기에서 온디맨드 로드가 가능하다.
 */
function getCurrentChatSource() {
    try {
        const context = getContext();
        if (context.groupId) {
            const group = getGroup(context, context.groupId);
            const chatId = group?.chat_id || context.chatId || context.groupId;
            return { groupId: String(context.groupId), groupChatId: String(chatId) };
        }
        const char = (context.characters || [])[context.characterId];
        if (char?.avatar) {
            return {
                avatar: char.avatar,
                chName: char.name,
                fileName: String(char.chat || context.chatId || ''),
            };
        }
    } catch { /* 채팅 미로드 상태 */ }
    return {};
}

// ============================================
// 모아보기 인덱스 + 본문 캐시
// ============================================

/**
 * chatKey -> simulations[] · 세션 동안만 유지되고 설정 파일에는 안 들어간다.
 * 방을 옮겨 다녀도 본문이 계속 쌓이지 않도록 최근 몇 개만 붙들어 둔다.
 */
const memCache = new Map();
const MEM_CACHE_LIMIT = 4;

function cacheSims(chatKey, sims) {
    memCache.delete(chatKey);          // 최근 사용 순서로 다시 넣기
    memCache.set(chatKey, sims);
    const currentKey = getCurrentChatKey();
    for (const key of memCache.keys()) {
        if (memCache.size <= MEM_CACHE_LIMIT) break;
        if (key === chatKey || key === currentKey) continue;
        memCache.delete(key);
    }
}

/** 붙들고 있던 본문을 놓아준다 (백업처럼 전체를 훑고 난 뒤). */
export function clearSimCache() {
    memCache.clear();
}

export function getGlobalIndex() {
    ensureSettings();
    return extension_settings[EXTENSION_NAME].globalIndex;
}

/** 인덱스에 넣을 요약치. 본문은 빼고 목록 렌더에 필요한 것만. */
function summarize(sims) {
    let lastAt = 0;
    for (const s of sims) {
        if (typeof s?.createdAt === 'number' && s.createdAt > lastAt) lastAt = s.createdAt;
    }
    return { count: sims.length, lastAt };
}

/** 채팅 .jsonl 첫 줄(헤더)에서 시뮬 배열 꺼내기. */
function readSimsFromHeader(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    const store = messages[0]?.chat_metadata?.[EXTENSION_NAME];
    const sims = Array.isArray(store?.simulations) ? store.simulations : [];
    if (Array.isArray(store?.chapters)) chaptersOfSims.set(sims, store.chapters);
    return sims;
}

export function syncToGlobal() {
    const chatKey = getCurrentChatKey();
    if (!chatKey) return;
    const index = getGlobalIndex();
    const sims = getSimulations();

    if (sims.length === 0) {
        delete index[chatKey];
        memCache.delete(chatKey);
    } else {
        index[chatKey] = {
            chatName: getCurrentChatDisplayName(),
            ...summarize(sims),
            ...getCurrentChatSource(),
        };
        // 현재 방은 chat_metadata 가 곧 최신본이라 복사하지 않고 참조만 둔다.
        cacheSims(chatKey, sims);
    }
    saveSettingsDebounced();
}

/**
 * 한 방의 시뮬 본문 가져오기. 캐시에 없으면 그 채팅 파일만 읽는다.
 * @param {string} chatKey
 * @returns {Promise<Array>}
 */
export async function loadSimsForChat(chatKey) {
    if (!chatKey) return [];
    // 열려 있는 방이면 메타데이터가 원본이다.
    if (chatKey === getCurrentChatKey()) return getSimulations();
    if (memCache.has(chatKey)) return memCache.get(chatKey);

    const entry = getGlobalIndex()[chatKey];
    if (!entry) return [];

    try {
        const sims = await fetchSimsFromChatFile(entry);
        cacheSims(chatKey, sims);
        return sims;
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Failed to load sims for chat:', e);
        // Do not cache a transient read failure as an empty chat.
        return [];
    }
}

async function fetchSimsFromChatFile(entry) {
    const headers = getRequestHeaders();
    try {
        let res;
        if (entry.groupChatId) {
            // 그룹은 반드시 채팅 id 로 조회한다. 그룹 id 를 넣으면 <그룹id>.jsonl 을 읽는데,
            // 그건 그 그룹의 첫 채팅이거나 아예 없는 파일이다 (요즘 그룹은 채팅 파일명이
            // humanizedDateTime). 그래서 groupId 밖에 없는 구버전 항목은 폴백하지 않고
            // 아래 '출처 없음' 으로 떨군다 — 엉뚱한 방을 보여주느니 스캔을 기다리는 게 낫다.
            res = await fetch('/api/chats/group/get', {
                method: 'POST',
                headers,
                cache: 'no-cache',
                body: JSON.stringify({ id: entry.groupChatId }),
            });
        } else if (entry.avatar && entry.fileName) {
            res = await fetch('/api/chats/get', {
                method: 'POST',
                headers,
                cache: 'no-cache',
                body: JSON.stringify({
                    ch_name: entry.chName,
                    file_name: entry.fileName,
                    avatar_url: entry.avatar,
                }),
            });
        } else {
            // 출처 정보가 없거나 구버전 형식인 항목 — 스캔이 다시 채워야 한다.
            throw new Error('채팅 파일 출처가 없습니다.');
        }
        if (!res.ok) throw new Error(`채팅 읽기 실패: HTTP ${res.status}`);
        const messages = await res.json();
        if (!Array.isArray(messages) || !messages.length || !messages[0]?.chat_metadata) {
            throw new Error('채팅 파일 헤더를 읽지 못했습니다.');
        }
        return readSimsFromHeader(messages);
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Failed to load sims for chat:', e);
        throw e;
    }
}

/**
 * 전체 채팅방 스캔 → 인덱스 재구축.
 * 채팅당 파일 전체를 받던 걸 캐릭터당 1회 요청(metadata:true, 서버가 첫 줄만 읽음)으로 바꿨다.
 * @returns {Promise<{total: number, complete: boolean}>}
 *   total = 찾은 시뮬 개수 (스캔 자체가 실패하면 -1),
 *   complete = 채팅 목록·파일을 하나도 빠짐없이 읽었는지. false 면 유령 항목 정리를 건너뛴다.
 */
export async function scanAllChatsForSimulations() {
    const index = getGlobalIndex();
    let totalFound = 0;

    try {
        const context = getContext();
        const headers = getRequestHeaders();
        const seen = new Set();
        let complete = true;

        // 인덱스만 세운다. 본문을 여기서 붙들면 설정에서 뺀 의미가 없어진다.
        const record = (chatKey, chatName, sims, source) => {
            if (!chatKey || !Array.isArray(sims) || sims.length === 0) return;
            index[chatKey] = { chatName, ...summarize(sims), ...source };
            seen.add(chatKey);
            totalFound += sims.length;
        };

        // 1. 현재 채팅 — chat_metadata 가 최신본이라 요청 없이 바로
        const currentKey = getCurrentChatKey();
        if (currentKey) {
            record(currentKey, getCurrentChatDisplayName(), getSimulations(), getCurrentChatSource());
        }

        // 2. 캐릭터별 채팅
        for (const char of (context.characters || [])) {
            if (!char?.avatar) continue;

            let chats = [];
            try {
                const res = await fetch('/api/characters/chats', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ avatar_url: char.avatar, metadata: true }),
                });
                if (!res.ok) { complete = false; continue; }
                const body = await res.json();
                chats = Array.isArray(body) ? body : Object.values(body || {});
            } catch (e) {
                complete = false;
                continue;
            }

            for (const info of chats) {
                const fileName = String(info?.file_name || '').replace('.jsonl', '');
                if (!fileName) continue;
                const chatKey = `${char.name}_${fileName}`;
                if (chatKey === currentKey) continue;
                if (!info?.chat_metadata && index[chatKey]?.count > 0) {
                    complete = false;
                    continue;
                }
                const sims = info?.chat_metadata?.[EXTENSION_NAME]?.simulations;
                record(chatKey, fileName, sims, { avatar: char.avatar, chName: char.name, fileName });
            }
        }

        // 3. 그룹 채팅 — 그룹당 채팅이 여러 개다. 그룹 수는 적으니 채팅마다 파일을 받아도 된다
        for (const group of (context.groups || [])) {
            if (!group?.id) continue;
            const chatIds = groupChatIds(group);

            for (const chatId of chatIds) {
                const chatKey = groupChatKey(group.id, chatId);
                if (chatKey === currentKey) continue;

                try {
                    const res = await fetch('/api/chats/group/get', {
                        method: 'POST',
                        headers,
                        cache: 'no-cache',
                        body: JSON.stringify({ id: chatId }),
                    });
                    if (!res.ok) { complete = false; continue; }
                    const messages = await res.json();
                    if (!Array.isArray(messages) || !messages.length || !messages[0]?.chat_metadata) {
                        complete = false;
                        continue;
                    }
                    record(
                        chatKey,
                        groupChatLabel(group, chatId, chatIds.length),
                        readSimsFromHeader(messages),
                        { groupId: String(group.id), groupChatId: String(chatId) },
                    );
                } catch (e) {
                    complete = false;
                    continue;
                }
            }
        }

        // 스캔에 안 잡힌 항목은 실체가 없는 것 → 제거.
        // 단 목록을 하나라도 못 읽었으면 판단 근거가 불완전하므로 보류한다.
        if (complete) {
            for (const key of Object.keys(index)) {
                if (!seen.has(key)) {
                    delete index[key];
                    memCache.delete(key);
                }
            }
        }

        // 스캔이 끝까지 돌았으면 인덱스는 현재 형식으로 다시 세워진 것이다.
        // 일부 출처를 못 읽었어도 여기서 끈다 — stale 을 붙들고 있으면 깨진 채팅 폴더 하나
        // 때문에 모아보기를 열 때마다 전체 스캔이 반복된다. 못 읽은 방은 펼칠 때 비어
        // 보이고, 그 화면의 새로고침으로 다시 시도할 수 있다.
        ensureSettings();
        extension_settings[EXTENSION_NAME].globalIndexStale = false;
        saveSettingsDebounced();
        return { total: totalFound, complete };
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Scan failed:', e);
        return { total: -1, complete: false };
    }
}

// ============================================
// Backup (내보내기) & Cleanup (인덱스 정리)
// ============================================

/**
 * 전체 시뮬을 방마다 JSON 하나씩 담은 zip 으로 내보내기 (다운로드).
 * 채팅 파일은 건드리지 않음 — 스캔(읽기) 후 직렬화만.
 * 각 JSON 은 방 백업과 같은 형식이라 하나씩 따로 가져올 수 있다.
 * @returns {Promise<number>} 내보낸 시뮬 개수 (실패 시 -1)
 */
export async function exportSimBackup() {
    try {
        const scan = await scanAllChatsForSimulations();
        if (!scan.complete || scan.total < 0) throw new Error('일부 채팅을 읽지 못해 백업을 중단했습니다.');
        const { files, simCount } = await buildBackupPayload();
        if (simCount === 0) throw new Error('백업할 시뮬이 없습니다.');

        const JSZip = await loadJSZip();
        const zip = new JSZip();
        for (const [name, json] of files) zip.file(name, json);
        const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        downloadBlob(`sim-manager-backup_${fileStamp()}.zip`, blob);
        return simCount;
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Export failed:', e);
        toastr.error(e.message, '백업 실패');
        return -1;
    } finally {
        clearSimCache();
    }
}

/**
 * zip 에 넣을 방별 파일 목록. 읽지 못한 방이 있으면 조용히 빼지 않고 throw 한다.
 * @returns {Promise<{files: Map<string, string>, simCount: number}>}
 */
async function buildBackupPayload() {
    const files = new Map();
    const usedNames = new Set();
    const exportedAt = new Date().toISOString();
    let simCount = 0;

    for (const [key, entry] of Object.entries(getGlobalIndex())) {
        const sims = key === getCurrentChatKey() ? getSimulations() : await fetchSimsFromChatFile(entry);
        if (!sims.length) continue;
        const chatName = entry.chatName || key;
        files.set(uniqueName(usedNames, safeFileName(chatName)) + '.json',
            JSON.stringify(buildRoomPayload(key, chatName, sims, exportedAt, storedChaptersOf(sims)), null, 2));
        simCount += sims.length;
        memCache.delete(key);           // 방 하나 직렬화했으면 본문은 바로 놓는다
    }
    return { files, simCount };
}

/** 방 하나짜리 백업 본문. 1.5.0 이전 전체 백업과 같은 모양(globalSimulations)이라 서로 호환된다. */
function buildRoomPayload(key, chatName, sims, exportedAt = new Date().toISOString(), chapters = null) {
    return {
        type: 'sim-manager-backup',
        version: 1,
        exportedAt,
        chatCount: 1,
        simCount: sims.length,
        globalSimulations: { [key]: { chatName, simulations: sims, ...(chapters ? { chapters } : {}) } },
    };
}

async function loadJSZip() {
    if (!('JSZip' in window)) await import('../../../../lib/jszip.min.js');
    if (!window.JSZip) throw new Error('zip 라이브러리를 불러오지 못했습니다.');
    return window.JSZip;
}

function uniqueName(used, base) {
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return name;
}

// ============================================
// 방 단위 백업 · 가져오기 · 전체 삭제 (현재 채팅만)
// ============================================

/** 현재 방 시뮬만 JSON 으로 내려받는다. */
export function exportCurrentChatBackup() {
    const key = getCurrentChatKey();
    const sims = getSimulations();
    if (!key || sims.length === 0) return 0;
    const chatName = getCurrentChatDisplayName();
    const payload = buildRoomPayload(key, chatName, sims, undefined, storedChaptersOf(sims));
    downloadBlob(`sim-manager-backup_${safeFileName(chatName)}_${fileStamp()}.json`,
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    return sims.length;
}

/**
 * 백업 파일(.json 또는 .zip)에서 방 목록을 꺼낸다.
 * @param {File|Blob} file
 * @returns {Promise<Array<{key: string, chatName: string, simulations: Array}>>}
 */
export async function readBackupFile(file) {
    const name = String(file?.name || '').toLowerCase();
    const isZip = name.endsWith('.zip') || file?.type === 'application/zip' || file?.type === 'application/x-zip-compressed';
    if (!isZip) return parseBackupRooms(JSON.parse(await file.text()));

    const JSZip = await loadJSZip();
    const zip = await JSZip.loadAsync(file);
    const rooms = [];
    for (const entry of Object.values(zip.files)) {
        if (entry.dir || !entry.name.toLowerCase().endsWith('.json')) continue;
        try {
            rooms.push(...parseBackupRooms(JSON.parse(await entry.async('string'))));
        } catch (e) {
            console.warn(DEBUG_PREFIX, 'Skipped zip entry:', entry.name, e);
        }
    }
    if (!rooms.length) throw new Error('zip 안에 시뮬 백업 파일이 없습니다.');
    return rooms;
}

/**
 * 백업 JSON 에서 방 목록을 꺼낸다. 전체 백업·방 백업·시뮬 배열 모두 받는다.
 * @returns {Array<{key: string, chatName: string, simulations: Array}>}
 */
export function parseBackupRooms(data) {
    if (Array.isArray(data)) {
        return [{ key: '', chatName: '시뮬 목록', simulations: data.filter(isValidSim) }];
    }
    const rooms = data?.globalSimulations;
    if (!rooms || typeof rooms !== 'object') throw new Error('시뮬 매니저 백업 파일이 아닙니다.');
    return Object.entries(rooms)
        .map(([key, room]) => ({
            key,
            chatName: room?.chatName || key,
            simulations: (Array.isArray(room?.simulations) ? room.simulations : []).filter(isValidSim),
            chapters: Array.isArray(room?.chapters) ? room.chapters : [],
        }))
        .filter(r => r.simulations.length > 0);
}

function isValidSim(sim) {
    return !!sim && typeof sim === 'object' && typeof sim.id === 'string'
        && typeof sim.promptText === 'string' && Array.isArray(sim.responses);
}

/**
 * 시뮬 목록을 현재 방에 합친다. id 가 같은 건 건너뛴다.
 * @returns {Promise<{added: number, skipped: number}>}
 */
export async function importSimsIntoCurrentChat(incoming, sourceChapters = []) {
    const sims = getSimulations();
    const store = chat_metadata[EXTENSION_NAME];
    const before = sims.slice();
    const chaptersBefore = { had: Array.isArray(store.chapters), chapters: store.chapters?.slice(), active: store.activeChapterId };
    const have = new Set(sims.map(s => s.id));
    const fresh = [];
    let skipped = 0;
    for (const sim of incoming) {
        if (have.has(sim.id)) { skipped++; continue; }
        fresh.push(structuredClone(sim));
        have.add(sim.id);
    }
    const added = fresh.length;
    if (added === 0) return { added, skipped };
    chaptersApi.adoptImportedChapters(store, fresh, sourceChapters, uuidv4);
    sims.push(...fresh);
    sims.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.splice(0, sims.length, ...before);
        if (chaptersBefore.had) store.chapters = chaptersBefore.chapters; else delete store.chapters;
        if (chaptersBefore.active) store.activeChapterId = chaptersBefore.active; else delete store.activeChapterId;
        throw e;
    }
    return { added, skipped };
}

/** 한 챕터의 시뮬만 지운다 (챕터 자체는 남는다). 저장 확인이 안 되면 되돌린다. */
export async function deleteSimsInChapter(chapterId) {
    const sims = getSimulations();
    const before = sims.slice();
    const gone = new Set(getSimsInChapter(chapterId));
    if (gone.size === 0) return 0;
    sims.splice(0, sims.length, ...before.filter(sim => !gone.has(sim)));
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.splice(0, sims.length, ...before);
        throw e;
    }
    return gone.size;
}

/** 현재 방 시뮬을 모두 지운다. 저장 확인이 안 되면 되돌린다. */
export async function deleteAllSimsInCurrentChat() {
    const sims = getSimulations();
    const before = sims.slice();
    const count = before.length;
    if (count === 0) return 0;
    sims.length = 0;
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.push(...before);
        throw e;
    }
    return count;
}

function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function safeFileName(name) {
    return String(name || 'chat').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40) || 'chat';
}

/**
 * 모아보기 인덱스 정리.
 * - 빈 항목(시뮬 0개) 제거: 항상 안전
 * - 삭제된 채팅의 유령 항목 제거: 채팅 목록을 모두 성공적으로 읽었을 때만
 * 채팅 파일은 건드리지 않음 (인덱스만 수정).
 * @returns {Promise<{removedEmpty: number, removedGone: number, prunedGone: boolean}>}
 */
export async function cleanupGlobalCache() {
    const index = getGlobalIndex();
    const { keys, complete } = await collectExistingChatKeys();

    let removedEmpty = 0;
    let removedGone = 0;

    for (const key of Object.keys(index)) {
        const entry = index[key];
        if (!entry || !entry.count) {
            delete index[key];
            memCache.delete(key);
            removedEmpty++;
            continue;
        }
        if (complete && !keys.has(key)) {
            delete index[key];
            memCache.delete(key);
            removedGone++;
        }
    }

    saveSettingsDebounced();
    return { removedEmpty, removedGone, prunedGone: complete };
}

/**
 * 현재 존재하는 채팅방 키 집합 수집 (채팅 내용은 안 읽고 목록만).
 * @returns {Promise<{keys: Set<string>, complete: boolean}>}
 *   complete=false 면 일부 캐릭터 목록을 못 읽은 것 → '유령 항목' 정리는 보류해야 안전.
 */
async function collectExistingChatKeys() {
    const keys = new Set();
    let complete = true;
    const context = getContext();
    const headers = getRequestHeaders();

    const cur = getCurrentChatKey();
    if (cur) keys.add(cur);

    for (const char of (context.characters || [])) {
        if (!char?.avatar) continue;
        try {
            const res = await fetch('/api/characters/chats', {
                method: 'POST',
                headers,
                body: JSON.stringify({ avatar_url: char.avatar, simple: true }),
            });
            if (!res.ok) { complete = false; continue; }
            const body = await res.json();
            const files = Array.isArray(body) ? body : Object.values(body || {});
            for (const f of files) {
                const fn = f?.file_name;
                if (fn) keys.add(`${char.name}_${String(fn).replace('.jsonl', '')}`);
            }
        } catch (e) {
            complete = false;
        }
    }

    for (const group of (context.groups || [])) {
        if (!group?.id) continue;
        for (const chatId of groupChatIds(group)) keys.add(groupChatKey(group.id, chatId));
    }

    return { keys, complete };
}

// ============================================
// 1.5.0 마이그레이션
// ============================================

/**
 * 구버전 globalSimulations(시뮬 본문 통째 사본)를 settings 에서 걷어낸다.
 *
 * 원본은 채팅 파일에 그대로 있지만, 예전 모아보기에서 한 편집은 캐시에만 남아 있을 수
 * 있다(그쪽 저장이 채팅 파일까지 안 갔음). 그래서 지우기 전에 서버에 파일로 한 벌
 * 떨궈 둔다 — 폰에서 다운로드 창이 뜨지 않도록 /api/files/upload 를 쓴다.
 * 백업이 실패하면 아무것도 지우지 않는다.
 *
 * @returns {Promise<{simCount: number, chatCount: number, path: string}|null>}
 *   마이그레이션할 게 없으면 null.
 */
export async function migrateLegacyGlobalStore() {
    ensureSettings();
    const s = extension_settings[EXTENSION_NAME];
    const legacy = s.globalSimulations;
    if (!legacy || typeof legacy !== 'object') return null;

    const chatCount = Object.keys(legacy).length;
    if (chatCount === 0) {
        delete s.globalSimulations;
        saveSettingsDebounced();
        return null;
    }

    // 백업이 실패하더라도 모아보기가 텅 비어 보이지 않도록 인덱스를 먼저 세운다.
    // 출처 정보가 없어서 본문 로드는 안 되므로, 다음에 모아보기를 열 때 스캔하도록 표시.
    const index = getGlobalIndex();
    let simCount = 0;
    for (const [key, data] of Object.entries(legacy)) {
        const sims = Array.isArray(data?.simulations) ? data.simulations : [];
        if (sims.length === 0) continue;
        simCount += sims.length;
        // 이미 제대로 잡힌 항목(출처 정보 있음)은 덮어쓰지 않는다.
        if (index[key]) continue;
        index[key] = { chatName: data.chatName || key, ...summarize(sims) };
    }
    s.globalIndexStale = true;

    const path = await uploadJsonToUserFiles(`sim-manager-legacy-backup_${fileStamp()}.json`, {
        type: 'sim-manager-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        note: 'Auto-saved before the 1.5.0 storage migration.',
        chatCount,
        simCount,
        globalSimulations: legacy,
    });

    if (!path) {
        // 백업 실패 — 원본 사본을 그대로 둔다. 다음 실행에서 다시 시도.
        saveSettingsDebounced();
        return null;
    }

    delete s.globalSimulations;
    saveSettingsDebounced();
    return { simCount, chatCount, path };
}

/** 사용자 파일 폴더에 JSON 저장. 실패하면 null. */
async function uploadJsonToUserFiles(name, payload) {
    try {
        const res = await fetch('/api/files/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name, data: toBase64(JSON.stringify(payload, null, 2)) }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        return body?.path || null;
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Backup upload failed:', e);
        return null;
    }
}

/** UTF-8 문자열 → base64. 큰 파일에서 인자 개수로 스택이 터지지 않게 잘라서 처리. */
function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    const CHUNK = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

/** 파일명용 타임스탬프. /api/files/upload 는 영숫자 · _ · - · . 만 받는다. */
function fileStamp() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
