import { getSavedPrompts, updateSavedPrompts } from './prompt-storage.js';
/**
 * 시뮬 생성 파이프라인: 전송/재생성/이어쓰기/통제광, 프롬프트 주입과 중단 제어.
 */
import {
    getContext,
} from '../../../extensions.js';
import {
    generateQuietPrompt,
    substituteParams,
    setExtensionPrompt,
    extension_prompt_types,
    extension_prompt_roles,
    doNewChat,
    chat,
    saveChatConditional,
    printMessages,
    addOneMessage,
    stopGeneration,
    eventSource,
    event_types,
    isGenerating,
    main_api,
} from '../../../../script.js';
import { uuidv4 } from '../../../utils.js';
import {
    DEBUG_PREFIX,
    SIM_CONTINUE_INSTRUCTION,
    SIM_CONTINUE_DIRECTED_INSTRUCTION,
    SIM_TALK_INSTRUCTION,
    SIM_SYSTEM_INSTRUCTION,
    SIM_POSITIONS,
    SIM_DIRECTIVE_KEY,
    SIM_OOC_KEY,
} from './constants.js';
import {
    normalizeSimPosition,
    applySwap,
    getSimAliases,
    normalizePromptText,
    getFullResponseText,
    userTurnLabel,
} from './utils.js';
import { ensureSettings } from './config.js';
import { withSimulationPreset as applySimulationPreset } from './preset.js';
import { appendPartRevision, appendContinuation, appendContinuationRegeneration, makeChatAnchor, setResponseAnchor, buildTurns, sliceParts } from './responseData.js';
import { withPromptIntercept } from './promptPreview.js';
import { S } from './state.js';
import {
    getEffectivePromptText,
    getSimulations,
    addSim,
    getChapters,
    saveSimulations,
    getCurrentChatKey,
    saveSimulationsVerified,
} from './store.js';
import {
    captureCurrentLocation,
    getSelectedMultiSendTargets,
    handleMultiSendSimulation,
    sameLocation,
} from './multiSend.js';
import { showSimNotification } from './popup.js';
import { renderDetailView } from './views/detail.js';
import { renderCreateView } from './views/list.js';

/** Guard the entire preset/request lifetime, including a switch away and back. */
export async function withGenerationPreset(presetName, toggleName, fn) {
    const chatKey = getCurrentChatKey();
    let changed = false;
    const onChanged = () => {
        changed = true;
        stopSimGeneration();
    };
    const check = () => {
        if (changed || getCurrentChatKey() !== chatKey || S.simAborted) {
            throw new Error('시뮬 생성이 취소되었거나 채팅방이 변경되었습니다.');
        }
    };
    eventSource.on(event_types.CHAT_CHANGED, onChanged);
    try {
        const result = await applySimulationPreset(presetName, toggleName, () => {
            check();
            return fn();
        }, () => !changed && getCurrentChatKey() === chatKey);
        check();
        if (typeof result !== 'string' || !result.trim()) throw new Error('생성 결과가 비어있습니다.');
        return result;
    } finally {
        eventSource.removeListener(event_types.CHAT_CHANGED, onChanged);
    }
}

const GENERATION_BUTTON_IDS = ['sim-continue', 'sim-continue-dir', 'sim-regenerate', 'sim-talk-send'];

export function refreshSimGeneratingButtons() {
    if (!S.simGenerating) return;
    const popup = document.getElementById('sim-manager-popup');
    popup?.querySelectorAll('button, input, select, textarea').forEach(el => {
        if (el.id !== 'sim-close') {
            if (el.dataset.simDisabledWas === undefined) el.dataset.simDisabledWas = String(el.disabled);
            el.disabled = true;
        }
    });
    const active = document.getElementById(S.activeGenerationButton || 'sim-regenerate');
    if (active) {
        active.dataset.simStop = '1';
        active.disabled = false;
        active.classList.add('sim-btn-danger');
        active.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 취소';
    }
}

/**
 * 시뮬 생성을 중단. generateQuietPrompt 는 GENERATION_STOPPED 이벤트를 듣고 abort 한다.
 */
export function stopSimGeneration() {
    S.simAborted = true;
    try { stopGeneration(); } catch (e) { console.error(DEBUG_PREFIX, 'stopGeneration failed:', e); }
}

/**
 * 전송 전 프롬프트 확인(인터셉트)을 걸고 fn 실행.
 * 설정이 꺼져 있으면 그냥 fn 을 통과시킨다. 모달에서 취소하면 S.simAborted 를 세워
 * 기존 '취소했습니다' 안내 경로를 그대로 탄다.
 */
export function withSimIntercept(meta, fn) {
    return withPromptIntercept({ ...meta, onCancel: () => { S.simAborted = true; } }, fn);
}

/**
 * 생성 시작 시 호출. activeBtnId 버튼을 '중단' 버튼으로 바꾸고, 다른 생성 버튼은 비활성화.
 */
export function enterSimGeneratingMode(activeBtnId) {
    S.simGenerating = true;
    S.simAborted = false;
    S.activeGenerationButton = activeBtnId;
    refreshSimGeneratingButtons();
    for (const id of GENERATION_BUTTON_IDS) {
        const b = document.getElementById(id);
        if (!b) continue;
        if (id === activeBtnId) {
            b.dataset.simStop = '1';
            b.disabled = false;
            b.classList.add('sim-btn-danger');
            b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 취소';
        } else {
            b.disabled = true;
        }
    }
}

/**
 * 생성 종료 시 호출. 보통 직후 재렌더로 푸터가 새로 그려지지만, 방어적으로 stop 플래그를 정리.
 */
export function exitSimGeneratingMode() {
    S.simGenerating = false;
    S.activeGenerationButton = null;
    document.querySelectorAll('[data-sim-disabled-was]').forEach(el => {
        el.disabled = el.dataset.simDisabledWas === 'true';
        delete el.dataset.simDisabledWas;
    });
    for (const id of GENERATION_BUTTON_IDS) {
        const el = document.getElementById(id);
        if (!el) continue;
        delete el.dataset.simStop;
        el.classList.remove('sim-btn-danger');
    }
}

// ============================================
// 전송 (신규 시뮬 생성)
// ============================================
export async function handleSendSimulation() {
    if (S.simGenerating || S.multiSendRunning || isGenerating()) return;
    const promptInput = document.getElementById('sim-prompt-input');
    if (!promptInput) return;

    const rawPrompt = normalizePromptText(promptInput.value.trim());
    if (!rawPrompt) {
        alert('시뮬레이션 내용을 입력해주세요.');
        return;
    }

    const titleInput = document.getElementById('sim-title-input');
    const customTitle = titleInput ? titleInput.value.trim() : '';
    const noSave = document.getElementById('sim-no-save')?.checked || false;
    const noSavePrompt = document.getElementById('sim-no-save-prompt')?.checked || false;
    const loadedPromptId = document.getElementById('sim-load-prompt')?.value || '';
    const chosenPosition = normalizeSimPosition(document.getElementById('sim-position-select')?.value);
    const chosenSwapCharUser = !!document.getElementById('sim-swap-charuser')?.checked;
    const chosenSwapPronouns = !!document.getElementById('sim-swap-pronouns')?.checked;
    const chosenCharAlias = document.getElementById('sim-char-alias')?.value.trim() || '';
    const chosenUserAlias = document.getElementById('sim-user-alias')?.value.trim() || '';

    // 프리셋 선택값 캡처
    const chosenPresetName = document.getElementById('sim-preset-select')?.value || '';
    const chosenTogglePresetName = document.getElementById('sim-toggle-preset-select')?.value || '';

    // 다중 전송 분기: 현재 방 외에 다른 방이 하나라도 포함됐을 때만 다중 흐름.
    // (드로어 미사용 = 현재 방만 선택된 상태 → 기존 단일 인터랙티브 흐름 유지)
    const multiTargets = getSelectedMultiSendTargets();
    const curLoc = captureCurrentLocation();
    const onlyCurrent = multiTargets.length === 1 && sameLocation(multiTargets[0], curLoc);
    if (multiTargets.length > 0 && !onlyCurrent) {
        ensureSettings();
        const savedPrompts = getSavedPrompts();
        const matchedPrompt = savedPrompts.find(p => p.content === rawPrompt);
        await handleMultiSendSimulation(multiTargets, {
            rawPrompt,
            promptName: customTitle || (matchedPrompt ? matchedPrompt.name : ''),
            customTitle,
            noSavePrompt,
            loadedPromptId,
            chosenPresetName,
            chosenTogglePresetName,
            chosenPosition,
            chosenSwapCharUser,
            chosenSwapPronouns,
            chosenCharAlias,
            chosenUserAlias,
        });
        return;
    }

    await sendSimulation({
        rawPrompt,
        customTitle,
        noSave,
        noSavePrompt,
        loadedPromptId,
        chosenPosition,
        chosenSwapCharUser,
        chosenSwapPronouns,
        chosenCharAlias,
        chosenUserAlias,
        chosenPresetName,
        chosenTogglePresetName,
    });
}

/**
 * 시뮬 생성 코어. DOM 을 읽지 않고 인자만으로 동작한다.
 * 작성 화면 전송(handleSendSimulation)과 슬래시 명령(/sim)이 공유한다.
 *
 * @param {object} opts
 * @param {string} opts.rawPrompt               시뮬 프롬프트 원문 (스왑/치환 전)
 * @param {string} [opts.customTitle='']        사용자가 지정한 제목
 * @param {boolean} [opts.noSave=false]         true 면 목록에 저장하지 않고 임시 sim 으로만
 * @param {boolean} [opts.noSavePrompt=false]   true 면 보낸 프롬프트를 저장 목록에 추가하지 않음
 * @param {string} [opts.loadedPromptId='']     불러온 저장 프롬프트 id (제목 변경 감지용)
 * @param {string} [opts.chosenPosition]        SIM_POSITIONS.* 주입 위치
 * @param {boolean} [opts.chosenSwapCharUser=false]
 * @param {boolean} [opts.chosenSwapPronouns=false]
 * @param {string} [opts.chosenCharAlias='']   {{char}} 대신 쓸 단어
 * @param {string} [opts.chosenUserAlias='']   {{user}} 대신 쓸 단어
 * @param {string} [opts.chosenPresetName='']
 * @param {string} [opts.chosenTogglePresetName='']
 * @param {boolean} [opts.ui=true]              뷰 전환·작성화면 복원 등 팝업 UI 를 건드릴지.
 *                                              슬래시 백그라운드 실행은 false.
 * @param {boolean} [opts.notify=true]          완료 토스트를 띄울지
 * @returns {Promise<{sim: object, text: string}|null>} 실패·취소 시 null
 */
export async function sendSimulation({
    rawPrompt,
    customTitle = '',
    noSave = false,
    noSavePrompt = false,
    loadedPromptId = '',
    chosenPosition = undefined,
    chosenSwapCharUser = false,
    chosenSwapPronouns = false,
    chosenCharAlias = '',
    chosenUserAlias = '',
    chosenPresetName = '',
    chosenTogglePresetName = '',
    chosenChapterId = '',
    ui = true,
    notify = true,
}) {
    if (S.simGenerating || S.multiSendRunning || isGenerating()) return null;
    chosenPosition = normalizeSimPosition(chosenPosition);
    const originChatKey = getCurrentChatKey();

    // 스왑 먼저 적용한 뒤 substituteParams
    const resolvedPrompt = substituteParams(applySwap(rawPrompt, chosenSwapCharUser, chosenSwapPronouns, { char: chosenCharAlias, user: chosenUserAlias }));

    // 프롬프트 이름 결정
    ensureSettings();
    const savedPrompts = getSavedPrompts();
    const matchedPrompt = savedPrompts.find(p => p.content === rawPrompt);
    const promptName = customTitle || (matchedPrompt ? matchedPrompt.name : '');

    const isTemp = noSave;
    const sim = {
        id: isTemp ? `temp_${uuidv4()}` : `sim_${uuidv4()}`,
        promptText: rawPrompt,
        promptName: promptName,
        customTitle,
        responses: [],
        currentIndex: 0,
        createdAt: Date.now(),
        presetName: chosenPresetName,
        togglePresetName: chosenTogglePresetName,
        injectPosition: chosenPosition,
        swapCharUser: chosenSwapCharUser,
        swapPronouns: chosenSwapPronouns,
        ...(chosenCharAlias ? { charAlias: chosenCharAlias } : {}),
        ...(chosenUserAlias ? { userAlias: chosenUserAlias } : {}),
    };

    // 팝업을 쓰는 흐름에서만 상세 뷰로 전환한다. 슬래시 백그라운드 실행은 화면을 건드리지 않음.
    if (ui) {
        S.tempSim = sim; // Pending results must not enter chat_metadata before success.
        S.currentSimId = sim.id;
        S.currentView = 'detail';
        S.isEditingPrompt = false;
        renderDetailView();
    }

    const anchor = makeChatAnchor(chat);
    enterSimGeneratingMode('sim-regenerate');
    try {
        if (!isTemp) {
            // 보낸 프롬프트 자동 저장 (체크박스로 옵트아웃 가능)
            if (!noSavePrompt) {
                const loadedPrompt = loadedPromptId ? savedPrompts.find(p => p.id === loadedPromptId) : null;
                const titleChanged = customTitle && loadedPrompt && customTitle !== loadedPrompt.name;
                const contentChanged = !savedPrompts.some(p => p.content === rawPrompt);

                if (titleChanged || contentChanged) {
                    await updateSavedPrompts(prompts => {
                        prompts.push({
                            id: `prompt_${uuidv4()}`,
                            name: customTitle || (rawPrompt.length > 20 ? rawPrompt.substring(0, 20) + '...' : rawPrompt),
                            content: rawPrompt,
                        });
                    });
                }
            }
        }

        console.log(DEBUG_PREFIX, 'Generating simulation response...');

        // sim 의 injectPosition 사용 + 프리셋/토글 프리셋 임시 적용
        const rawResponse = await withGenerationPreset(chosenPresetName, chosenTogglePresetName, () =>
            withSimIntercept(
                { kind: ui ? '새 시뮬 전송' : '/sim 전송', position: sim.injectPosition },
                () => runSimGeneration(SIM_SYSTEM_INSTRUCTION, resolvedPrompt, sim.injectPosition))
        );
        console.log(DEBUG_PREFIX, 'Raw response length:', rawResponse?.length);

        // 생성 중에 시뮬 배열이 갈렸을 수 있으니 저장형은 id 로 다시 잡는다
        const targetSim = sim;
        targetSim.responses.push(rawResponse);
        setResponseAnchor(targetSim, 0, anchor);
        targetSim.currentIndex = 0;
        if (!isTemp) {
            addSim(targetSim);
            if (chosenChapterId && getChapters().some(c => c.id === chosenChapterId)) targetSim.chapterId = chosenChapterId;
            if (S.tempSim?.id === sim.id) S.tempSim = null;
            await saveSimulationsVerified();
        }
        delete S.createDrafts[originChatKey];

        if (notify) showSimNotification(targetSim);
        console.log(DEBUG_PREFIX, 'Simulation response received.');
        return { sim: targetSim, text: rawResponse };
    } catch (err) {
        if (S.simAborted) {
            toastr.info('시뮬레이션 생성을 취소했습니다.', '시뮬 매니저');
        } else {
            console.error(DEBUG_PREFIX, 'Generation failed:', err);
            toastr.error('시뮬레이션 생성에 실패했습니다.', '시뮬 매니저');
        }

        if (ui) {
            // 방금 만든 시뮬이 응답 하나 없이 끝났으면 되돌리고 작성 화면으로 복귀
            if (getCurrentChatKey() === originChatKey && S.currentSimId === sim.id && discardEmptyNewSim()) {
                S.pendingCreateDraft = {
                    rawPrompt,
                    customTitle,
                    chosenPresetName,
                    chosenTogglePresetName,
                    chosenPosition,
                    chosenSwapCharUser,
                    chosenSwapPronouns,
                    chosenCharAlias,
                    chosenUserAlias,
                    noSavePrompt,
                    loadedPromptId,
                };
                S.currentView = 'create';
                S.isEditingPrompt = false;
            }
        } else if (!isTemp && !sim.responses.length && getCurrentChatKey() === originChatKey) {
            // 백그라운드 실행은 S.currentSimId 를 안 쓰므로 직접 롤백
            const live = getSimulations();
            const idx = live.findIndex(s => s.id === sim.id);
            if (idx !== -1) {
                live.splice(idx, 1);
                saveSimulations();
            }
        }
        return null;
    } finally {
        exitSimGeneratingMode();
        if (ui) {
            if (S.currentView === 'create') {
                renderCreateView();
            } else if (S.currentView === 'detail') {
                renderDetailView();
            }
        }
    }
}

/**
 * 현재 보고 있는 시뮬이 응답 0개면 목록에서 제거한다 (전송 취소/실패 롤백용).
 * 응답이 하나라도 있으면 손대지 않는다.
 * @returns {boolean} 실제로 제거했는지
 */
export function discardEmptyNewSim() {
    if (!S.currentSimId) return false;

    // 저장 안 하기 모드: 메모리상의 임시 sim
    if (S.tempSim && S.tempSim.id === S.currentSimId) {
        if (S.tempSim.responses?.length) return false;
        S.tempSim = null;
        S.currentSimId = null;
        return true;
    }

    const liveSims = getSimulations();
    const idx = liveSims.findIndex(s => s.id === S.currentSimId);
    if (idx === -1) return false;
    if (liveSims[idx].responses?.length) return false;

    liveSims.splice(idx, 1);
    saveSimulations();
    S.currentSimId = null;
    return true;
}

export async function handleRegenerateSimulation(sim) {
    if (S.simGenerating || S.isTranslating || isGenerating()) return;
    const resolvedPrompt = substituteParams(getEffectivePromptText(sim));

    const anchor = makeChatAnchor(chat);
    enterSimGeneratingMode('sim-regenerate');

    const simId = sim.id;
    try {
        const rawResponse = await withGenerationPreset(sim.presetName, sim.togglePresetName, () =>
            withSimIntercept(
                { kind: '답변 재생성', position: sim.injectPosition },
                () => runSimGeneration(SIM_SYSTEM_INSTRUCTION, resolvedPrompt, sim.injectPosition))
        );
        // 생성 후에 live sim 을 다시 찾아서 push (preset 전환 중 chat_metadata 가 바뀌었을 수 있음)
        const liveSims = getSimulations();
        const targetSim = (S.tempSim && S.tempSim.id === simId) ? S.tempSim : liveSims.find(s => s.id === simId) || sim;
        if (!Array.isArray(targetSim.responses)) targetSim.responses = [];
        targetSim.responses.push(rawResponse);
        setResponseAnchor(targetSim, targetSim.responses.length - 1, anchor);
        targetSim.currentIndex = targetSim.responses.length - 1;
        if (!S.tempSim || S.tempSim.id !== simId) await saveSimulationsVerified();

        showSimNotification(targetSim);
    } catch (err) {
        if (S.simAborted) {
            toastr.info('답변 재생성을 취소했습니다.', '시뮬 매니저');
        } else {
            console.error(DEBUG_PREFIX, 'Regeneration failed:', err);
            toastr.error('답변 재생성에 실패했습니다.', '시뮬 매니저');
        }
    } finally {
        exitSimGeneratingMode();
        if (S.currentView === 'detail' && S.currentSimId === simId) {
            renderDetailView();
        }
    }
}

/**
 * @param {object} sim
 * @param {number} responseIdx
 * @param {string} [direction=''] 비어 있으면 일반 이어쓰기, 있으면 OOC 이어쓰기
 * @param {object} [opts]
 * @param {boolean} [opts.regenerate=false] 마지막 이어쓰기 파트를 다시 뽑아 그 파트의 새 버전으로 추가
 */
export async function handleContinueSimulation(sim, responseIdx, direction = '', { regenerate = false } = {}) {
    if (S.simGenerating || S.isTranslating || isGenerating()) return;
    const currentResponse = sim.responses[responseIdx];
    if (!currentResponse) {
        toastr.warning('이어쓸 응답이 없습니다.', '시뮬 매니저');
        return;
    }

    const key = String(responseIdx);
    const priorParts = sim.continuations?.[key] || [];
    if (regenerate && !priorParts.length) return;
    const label = regenerate ? '파트 재생성' : '이어쓰기';

    const continuePrompt = substituteParams(getEffectivePromptText(sim));

    direction = String(direction || '').trim();
    const resolvedDirection = direction
        ? substituteParams(applySwap(direction, !!sim.swapCharUser, !!sim.swapPronouns, getSimAliases(sim)))
        : '';

    enterSimGeneratingMode(regenerate ? 'sim-regenerate' : direction ? 'sim-continue-dir' : 'sim-continue');

    try {
        const fullResponse = regenerate
            ? getFullResponseText(sliceParts(sim, responseIdx, priorParts.length - 1), responseIdx)
            : getFullResponseText(sim, responseIdx);
        // 이어쓰기: 지시문은 system, ghost/inject 본문은 "원래 요청 + 지금까지의 응답"
        const continueDirective = direction ? SIM_CONTINUE_DIRECTED_INSTRUCTION : SIM_CONTINUE_INSTRUCTION;
        let continueBody = `<original_request>\n${continuePrompt}\n</original_request>\n\n<response_so_far>\n${fullResponse}\n</response_so_far>`;
        if (direction) continueBody += `\n\n<continuation_direction>\n${resolvedDirection}\n</continuation_direction>`;
        const rawResponse = await withGenerationPreset(sim.presetName, sim.togglePresetName, () =>
            withSimIntercept(
                { kind: regenerate ? '파트 재생성' : direction ? 'OOC 이어쓰기' : '이어쓰기', position: sim.injectPosition },
                () => runSimGeneration(continueDirective, continueBody, sim.injectPosition))
        );
        // preset 전환 중 chat_metadata 가 바뀌었을 수 있으므로 live sim 재조회
        const liveSims = getSimulations();
        const target = (S.tempSim && S.tempSim.id === sim.id) ? S.tempSim : liveSims.find(s => s.id === sim.id) || sim;
        if (regenerate) appendContinuationRegeneration(target, responseIdx, rawResponse, direction);
        else appendContinuation(target, responseIdx, rawResponse, direction);

        if (!S.tempSim || S.tempSim.id !== target.id) await saveSimulationsVerified();

        toastr.success(regenerate ? '파트를 재생성했습니다.' : '응답이 이어쓰기되었습니다.', '시뮬 매니저');
    } catch (err) {
        if (S.simAborted) {
            toastr.info(`${label}${regenerate ? "을" : "를"} 취소했습니다.`, '시뮬 매니저');
        } else {
            console.error(DEBUG_PREFIX, 'Continue failed:', err);
            toastr.error(`${label}에 실패했습니다.`, '시뮬 매니저');
        }
    } finally {
        exitSimGeneratingMode();
        if (S.currentView === 'detail' && S.currentSimId === sim.id) renderDetailView();
    }
}

// ============================================
// 대화 모드: 시뮬 안에서 한 턴씩 주고받기
// ============================================

/** 유저가 직접 친 대사라 대명사 교체는 걸지 않는다. 매크로와 별칭만 시뮬 설정을 따른다. */
function resolveTalkInput(sim, text) {
    return substituteParams(applySwap(text, !!sim.swapCharUser, false, getSimAliases(sim)));
}

/** 대화 한 턴의 OOC 본문: 원래 요청 + 지금까지의 장면(유저 입력 포함) + 이번 유저 입력. */
function buildTalkBody(sim, responseIdx, partCount, resolvedTurn) {
    const resolve = text => resolveTalkInput(sim, text);
    const label = userTurnLabel(sim);
    const scene = buildTurns(sim, responseIdx, partCount)
        .filter(turn => turn.text)
        .map(turn => (turn.role === 'user' ? `${label} ${resolve(turn.text)}` : turn.text))
        .join('\n\n');
    const request = substituteParams(getEffectivePromptText(sim));
    return `<original_request>\n${request}\n</original_request>\n\n<scene_so_far>\n${scene}\n</scene_so_far>\n\n<user_turn>\n${resolvedTurn}\n</user_turn>`;
}

/**
 * 유저 입력 한 턴을 보내고 답을 받아 그 뒤에 붙인다. 입력은 답과 한 쌍으로 저장된다.
 * @param {string} text 유저가 친 원문
 * @param {object} [opts]
 * @param {boolean} [opts.regenerate=false] 마지막 턴을 이 입력으로 다시 뽑아 그 파트의 새 버전으로 추가
 * @returns {Promise<boolean>} 답을 받아 저장했는지
 */
export async function handleTalkTurn(sim, responseIdx, text, { regenerate = false } = {}) {
    if (S.simGenerating || S.isTranslating || isGenerating()) return false;
    text = String(text || '').trim();
    if (!text) return false;
    if (!sim.responses[responseIdx]) {
        toastr.warning('대화를 이어갈 응답이 없습니다.', '시뮬 매니저');
        return false;
    }
    const priorCount = sim.continuations?.[String(responseIdx)]?.length || 0;
    if (regenerate && !priorCount) return false;

    const resolvedTurn = resolveTalkInput(sim, text);
    const label = regenerate ? '대화 재생성' : '대화';
    let ok = false;

    S.talkPending = { simId: sim.id, responseIdx, text, regenerate };
    S.talkScroll = 'end';
    delete S.talkDrafts[sim.id];
    enterSimGeneratingMode('sim-talk-send');
    if (S.currentView === 'detail' && S.currentSimId === sim.id) renderDetailView();

    try {
        const body = buildTalkBody(sim, responseIdx, regenerate ? priorCount - 1 : priorCount, resolvedTurn);
        const rawResponse = await withGenerationPreset(sim.presetName, sim.togglePresetName, () =>
            withSimIntercept(
                { kind: label, position: sim.injectPosition },
                () => runSimGeneration(SIM_TALK_INSTRUCTION, body, sim.injectPosition))
        );
        const liveSims = getSimulations();
        const target = (S.tempSim && S.tempSim.id === sim.id) ? S.tempSim : liveSims.find(s => s.id === sim.id) || sim;
        if (regenerate) appendContinuationRegeneration(target, responseIdx, rawResponse, text);
        else appendContinuation(target, responseIdx, rawResponse, text, 'talk');

        if (!S.tempSim || S.tempSim.id !== target.id) await saveSimulationsVerified();
        S.talkScroll = 'reply';
        ok = true;
    } catch (err) {
        // 입력은 날리지 않는다 — 입력창에 되돌려 놓는다.
        if (!regenerate) S.talkDrafts[sim.id] = text;
        S.talkScroll = null;
        if (S.simAborted) {
            toastr.info(`${label}${regenerate ? '을' : '를'} 취소했습니다.`, '시뮬 매니저');
        } else {
            console.error(DEBUG_PREFIX, 'Talk turn failed:', err);
            toastr.error(`${label}에 실패했습니다. 입력은 그대로 남겨 두었습니다.`, '시뮬 매니저');
        }
    } finally {
        S.talkPending = null;
        exitSimGeneratingMode();
        if (S.currentView === 'detail' && S.currentSimId === sim.id) renderDetailView();
    }
    return ok;
}

/** 마지막 대화 턴의 입력을 고쳐서 다시 뽑는다. */
export function showTalkRetryDialog(sim, responseIdx, initial = '') {
    if (S.simGenerating || S.isTranslating || isGenerating()) return;
    const sourceChatKey = getCurrentChatKey();

    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `
        <div class="sim-dialog-box">
            <div class="sim-dialog-title"><i class="fa-solid fa-rotate-right"></i> 이 턴 재생성</div>
            <p class="sim-dialog-note">입력을 고쳐서 다시 받을 수 있습니다. 지금 답은 이전 버전으로 남습니다.</p>
            <textarea id="sim-talk-retry-input" class="text_pole sim-revision-textarea"></textarea>
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" id="sim-talk-retry-cancel">취소</button>
                <button class="menu_button sim-btn sim-btn-primary" id="sim-talk-retry-send"><i class="fa-solid fa-rotate-right"></i> 재생성</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const textarea = overlay.querySelector('#sim-talk-retry-input');
    textarea.value = initial;
    overlay.querySelector('#sim-talk-retry-cancel').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('#sim-talk-retry-send').addEventListener('click', () => {
        if (S.simGenerating || S.isTranslating || isGenerating()) return;
        if (sourceChatKey !== getCurrentChatKey()) {
            overlay.remove();
            toastr.warning('채팅방이 변경되었습니다. 원래 채팅방에서 다시 시도해주세요.');
            return;
        }
        const text = textarea.value.trim();
        if (!text) { toastr.warning('입력을 적어주세요.'); return; }
        overlay.remove();
        handleTalkTurn(sim, responseIdx, text, { regenerate: true });
    });
}

/**
 * 지시를 입력받아 이어쓰기. 마지막 지시는 sim 에 남겨 다음에 다시 채워준다.
 * regenerate 면 그 파트의 지시(initial)를 채워서 마지막 파트를 다시 뽑는다.
 */
export function showDirectedContinueDialog(sim, responseIdx, { regenerate = false, initial = '' } = {}) {
    if (S.simGenerating || S.isTranslating || isGenerating()) return;
    const sourceChatKey = getCurrentChatKey();

    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `
        <div class="sim-dialog-box">
            <div class="sim-dialog-title"><i class="fa-solid fa-signs-post"></i> ${regenerate ? 'OOC 재생성' : 'OOC 이어쓰기'}</div>
            <p class="sim-dialog-note">다음 내용이 어떻게 흘러갈지 적어주세요.</p>
            <textarea id="sim-continue-direction" class="text_pole sim-revision-textarea" placeholder="어떤 방향으로 이어갈까요?"></textarea>
            <p class="sim-dialog-note-dim">마지막에 쓴 지시는 저장됩니다.</p>
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" id="sim-continue-direction-cancel">취소</button>
                <button class="menu_button sim-btn sim-btn-primary" id="sim-continue-direction-send"><i class="fa-solid ${regenerate ? 'fa-rotate-right' : 'fa-forward'}"></i> ${regenerate ? '재생성' : '이어쓰기'}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    const textarea = overlay.querySelector('#sim-continue-direction');
    textarea.value = (regenerate ? initial : '') || sim.continueDirection || '';

    overlay.querySelector('#sim-continue-direction-cancel').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    overlay.querySelector('#sim-continue-direction-send').addEventListener('click', () => {
        if (S.simGenerating || S.isTranslating || isGenerating()) return;
        if (sourceChatKey !== getCurrentChatKey()) {
            overlay.remove();
            toastr.warning('채팅방이 변경되었습니다. 원래 채팅방에서 다시 시도해주세요.');
            return;
        }
        const direction = textarea.value.trim();
        if (!direction) { toastr.warning('지시 내용을 입력해주세요.'); return; }
        overlay.remove();

        sim.continueDirection = direction;
        if (!S.tempSim || S.tempSim.id !== sim.id) saveSimulations();
        handleContinueSimulation(sim, responseIdx, direction, { regenerate });
    });
}

export function setSimDirectiveSystem(directive) {
    setExtensionPrompt(SIM_DIRECTIVE_KEY, directive, extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
}
export function clearSimDirectiveSystem() {
    setExtensionPrompt(SIM_DIRECTIVE_KEY, '', extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
}

export function setSimOocInChat(oocContent, depth) {
    setExtensionPrompt(SIM_OOC_KEY, oocContent, extension_prompt_types.IN_CHAT, depth, false, extension_prompt_roles.USER);
}
export function clearSimOocInChat() {
    setExtensionPrompt(SIM_OOC_KEY, '', extension_prompt_types.IN_CHAT, 0, false, extension_prompt_roles.USER);
}

/**
 * 시뮬 생성 공통 래퍼.
 *  - directive: 시스템 지시문 (SIM_SYSTEM_INSTRUCTION / SIM_CONTINUE_INSTRUCTION)
 *  - ooc:       OOC 본문 (유저가 입력한 시뮬 프롬프트 등)
 *  - position:  SIM_POSITIONS.* 중 하나 (sim 별 저장값)
 */
export async function runSimGeneration(directive, ooc, position = SIM_POSITIONS.DEPTH_0) {
    position = normalizeSimPosition(position);
    let quietPromptArg = '';
    // 프롬프트가 조립되면 임시 메시지는 더 필요 없다. 확인창이 뜨기 전에 먼저 뺀다.
    const promptReadyEvent = main_api === 'openai'
        ? event_types.CHAT_COMPLETION_PROMPT_READY
        : event_types.GENERATE_AFTER_COMBINE_PROMPTS;
    const onPromptReady = (data) => { if (!data?.dryRun) removeActiveGhost(); };

    await purgeLeakedSimGhosts().catch(e => console.error(DEBUG_PREFIX, 'ghost cleanup failed:', e));

    try {
        switch (position) {
            case SIM_POSITIONS.TEMP_MESSAGE:
                setSimDirectiveSystem(directive);
                // 진짜 유저 턴으로 잠깐 넣는다 — 로어북 스캔과 깊이 0 주입 순서가 실제 전송과 같아진다.
                activeGhost = {
                    name: getContext()?.name1 || 'User',
                    is_user: true,
                    is_system: false,
                    send_date: Date.now(),
                    mes: ooc,
                    extra: { [SIM_GHOST_FLAG]: true },
                };
                activeGhostChat = chat;
                activeGhostChat.push(activeGhost);
                if (eventSource.makeFirst) eventSource.makeFirst(promptReadyEvent, onPromptReady);
                else eventSource.on(promptReadyEvent, onPromptReady);
                break;
            case SIM_POSITIONS.DEPTH_1:
                setSimDirectiveSystem(directive);
                setSimOocInChat(ooc, 1);
                break;
            case SIM_POSITIONS.DEPTH_0:
                setSimDirectiveSystem(directive);
                setSimOocInChat(ooc, 0);
                break;
            case SIM_POSITIONS.BOTTOM:
                // 맨 밑: 지시문 + OOC 를 quietPrompt 로 함께 (controlPrompts, </history> 밖)
                quietPromptArg = `${directive}\n\n${ooc}`;
                break;
        }
        return await generateQuietPrompt({ quietPrompt: quietPromptArg, quietToLoud: true });
    } finally {
        eventSource.removeListener(promptReadyEvent, onPromptReady);
        removeActiveGhost();
        clearSimDirectiveSystem();
        clearSimOocInChat();
        // 생성 중 채팅방을 옮겼다면 그 채팅의 잔류분은 아직 안 치워졌다.
        purgeLeakedSimGhosts().catch(e => console.error(DEBUG_PREFIX, 'ghost cleanup failed:', e));
    }
}

const SIM_GHOST_FLAG = 'sim_manager_ghost';
let activeGhost = null;
let activeGhostChat = null;
let purging = null;

function removeActiveGhost() {
    if (!activeGhost) return;
    const idx = activeGhostChat.lastIndexOf(activeGhost);
    if (idx !== -1) activeGhostChat.splice(idx, 1);
    activeGhost = null;
    activeGhostChat = null;
}

/** 생성 도중 채팅이 저장돼 파일에 남은 임시 메시지를 걷어낸다. 진행 중이면 그 작업을 돌려준다. */
export function purgeLeakedSimGhosts() {
    if (purging) return purging;
    if (activeGhost || !chat.some(m => m?.extra?.[SIM_GHOST_FLAG])) return Promise.resolve(false);
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i]?.extra?.[SIM_GHOST_FLAG]) chat.splice(i, 1);
    }
    purging = (async () => {
        try {
            await saveChatConditional();
            await printMessages();
            return true;
        } finally {
            purging = null;
        }
    })();
    return purging;
}



export function showPartRevisionDialog(sim, responseIdx, partIdx) {
    if (S.simGenerating || S.isTranslating || isGenerating()) return;
    const sourceChatKey = getCurrentChatKey();
    const key = String(responseIdx);
    const conts = sim.continuations?.[key] || [];
    const partText = partIdx === 0 ? sim.responses[responseIdx] : conts[partIdx - 1];
    if (!partText) return;

    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `
        <div class="sim-dialog-box">
            <div class="sim-dialog-title"><i class="fa-solid fa-wand-magic-sparkles"></i> 통제광 (파트 ${partIdx + 1})</div>
            <p class="sim-dialog-note">이 파트를 어떻게 수정할지 피드백을 입력하세요.</p>
            <textarea id="sim-part-revision-feedback" class="text_pole sim-revision-textarea" placeholder="어떻게 수정할까요?"></textarea>
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" id="sim-part-revision-cancel">취소</button>
                <button class="menu_button sim-btn sim-btn-primary" id="sim-part-revision-send"><i class="fa-solid fa-paper-plane"></i> 요청</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('#sim-part-revision-cancel').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    overlay.querySelector('#sim-part-revision-send').addEventListener('click', async () => {
        if (S.simGenerating || S.isTranslating || isGenerating()) return;
        if (sourceChatKey !== getCurrentChatKey()) {
            overlay.remove();
            toastr.warning('채팅방이 변경되었습니다. 원래 채팅방에서 다시 시도해주세요.');
            return;
        }
        const feedback = document.getElementById('sim-part-revision-feedback')?.value?.trim();
        if (!feedback) { toastr.warning('피드백을 입력해주세요.'); return; }
        overlay.remove();

        // 이전 파트들을 컨텍스트로 구성
        const allParts = [sim.responses[responseIdx], ...conts];
        const precedingParts = allParts.slice(0, partIdx);
        const precedingContext = precedingParts.length > 0
            ? `\n<preceding_parts context_only="true">\n${precedingParts.join('\n---\n')}\n</preceding_parts>\n`
            : '';

        const revisionPrompt = `<revision_task priority="critical" mode="EDIT_ONLY">
<rule>You are performing an editorial revision. Your ONLY task is to rewrite the original_message below according to the feedback provided.</rule>
<rule>Output ONLY the revised message text. Nothing else.</rule>
<rule>Do NOT continue the story or add new events beyond the original ending point.</rule>
<rule>Do NOT add meta-commentary, explanations, or notes.</rule>
<rule>Do NOT generate a new roleplay response. This is NOT a continuation of the conversation.</rule>
<rule>Do NOT respond as if you are roleplaying. You are an EDITOR, not a character.</rule>
<rule>Maintain the same general length unless the feedback specifically requests otherwise.</rule>
<rule>Preserve the original message's structure, formatting, and style — only change what the feedback asks for.</rule>
<rule>The preceding_parts are provided for context ONLY. Do NOT include or modify them in your output.</rule>
</revision_task>

<original_request context_only="true">
${getEffectivePromptText(sim)}
</original_request>
${precedingContext}
<original_message target="revision">
${partText}
</original_message>

<feedback>
${feedback}
</feedback>

You are an editor. Rewrite ONLY the original_message above based on the feedback. Do NOT roleplay. Do NOT continue the story. Begin the revised text now:`;

        enterSimGeneratingMode('sim-regenerate');
        try {
            const rawResponse = await withGenerationPreset(sim.presetName, sim.togglePresetName, () =>
                withSimIntercept(
                    { kind: '통제광 (파트 수정)', position: SIM_POSITIONS.BOTTOM },
                    () => generateQuietPrompt({ quietPrompt: revisionPrompt, quietToLoud: true }))
            );
            // preset 전환 중 chat_metadata 가 바뀌었을 수 있어 live sim 재조회
            const liveSims = getSimulations();
            const target = (S.tempSim && S.tempSim.id === sim.id) ? S.tempSim : liveSims.find(s => s.id === sim.id) || sim;
            appendPartRevision(target, responseIdx, partIdx, rawResponse);

            if (!S.tempSim || S.tempSim.id !== target.id) await saveSimulationsVerified();
            toastr.success(partIdx === 0
                ? '수정본을 새 답변으로 저장했습니다. 이전 답변에서 원문을 볼 수 있습니다.'
                : '수정본을 이 파트의 새 버전으로 저장했습니다. 파트의 ‹ › 로 원문을 볼 수 있습니다.', '통제광');
        } catch (err) {
            if (S.simAborted) {
                toastr.info('수정 요청을 취소했습니다.', '통제광');
            } else {
                console.error(DEBUG_PREFIX, 'Part revision failed:', err);
                toastr.error('수정 요청에 실패했습니다.', '통제광');
            }
        } finally {
            exitSimGeneratingMode();
            if (S.currentView === 'detail' && S.currentSimId === sim.id) renderDetailView();
        }
    });
}

export function showNewChatDialog(promptText, responseText) {
    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `
        <div class="sim-dialog-box">
            <div class="sim-dialog-title">새 챗 시작</div>
            <div class="sim-dialog-desc">${Array.isArray(responseText) && responseText.length > 1
                ? `첫 응답을 그리팅으로 새 챗을 시작하고, 대화 ${responseText.length}턴을 메시지로 하나씩 잇습니다.`
                : '이 시뮬 응답을 그리팅으로 새 챗을 시작합니다.'}</div>
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" id="sim-newchat-response-only">응답만</button>
                <button class="menu_button sim-btn" id="sim-newchat-with-request">요청 포함</button>
                <button class="menu_button sim-btn sim-btn-muted" id="sim-newchat-cancel">취소</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('#sim-newchat-response-only').addEventListener('click', async () => {
        overlay.remove();
        await startNewChatWithGreeting(null, responseText);
    });
    overlay.querySelector('#sim-newchat-with-request').addEventListener('click', async () => {
        overlay.remove();
        await startNewChatWithGreeting(promptText, responseText);
    });
    overlay.querySelector('#sim-newchat-cancel').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

/** 문자열 하나(예전 방식)든 턴 배열이든 턴 배열로 맞춘다. */
function toTurns(response) {
    const turns = typeof response === 'string' ? [{ role: 'assistant', text: response }] : (response || []);
    return turns.filter(turn => turn?.text);
}

function turnToMessage(turn, context) {
    const isUser = turn.role === 'user';
    return {
        name: isUser ? context.name1 : context.name2,
        is_user: isUser,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: turn.text,
        extra: {},
    };
}

/**
 * 시뮬 내용으로 새 챗을 시작한다. 대화 턴이 있으면 턴마다 메시지 하나씩 들어간다.
 * @param {string|null} promptText 맨 앞에 유저 메시지로 넣을 시뮬 요청 (없으면 응답부터)
 * @param {string|Array<{role: string, text: string}>} response
 */
export async function startNewChatWithGreeting(promptText, response) {
    try {
        const turns = toTurns(response);
        if (!turns.length) return;
        await doNewChat();
        const context = getContext();

        if (promptText) {
            // 요청 포함: 기존 그리팅을 치우고 요청부터 쌓는다
            if (chat.length > 0) chat.splice(0, chat.length);
            chat.push(turnToMessage({ role: 'user', text: promptText }, context));
            for (const turn of turns) chat.push(turnToMessage(turn, context));
        } else {
            // 응답만: 그리팅 자리에 첫 응답을 넣고 나머지 턴을 잇는다
            const [first, ...rest] = turns;
            if (chat.length > 0) {
                chat[0].mes = first.text;
                chat[0].swipes = [first.text];
                chat[0].swipe_id = 0;
            } else {
                chat.push(turnToMessage(first, context));
            }
            for (const turn of rest) chat.push(turnToMessage(turn, context));
        }
        await saveChatConditional();
        await printMessages();
        toastr.success(turns.length > 1
            ? `시뮬 대화 ${turns.length}턴으로 새 챗이 생성되었습니다.`
            : '시뮬 응답으로 새 챗이 생성되었습니다.', '시뮬 매니저');
    } catch (err) {
        console.error(DEBUG_PREFIX, 'Failed to create new chat:', err);
        toastr.error('새 챗 생성에 실패했습니다.', '시뮬 매니저');
    }
}

export function showInsertToChatDialog(promptText, responseText) {
    const overlay = document.createElement('div');
    overlay.className = 'sim-dialog-overlay';
    overlay.innerHTML = `
        <div class="sim-dialog-box">
            <div class="sim-dialog-title">기존 챗에 삽입</div>
            <div class="sim-dialog-desc">${Array.isArray(responseText) && responseText.length > 1
                ? `대화 ${responseText.length}턴을 현재 채팅방 끝에 메시지로 하나씩 추가합니다.`
                : '이 시뮬 응답을 현재 채팅방 끝에 추가합니다.'}</div>
            <div class="sim-dialog-buttons">
                <button class="menu_button sim-btn" id="sim-insert-response-only">응답만</button>
                <button class="menu_button sim-btn" id="sim-insert-with-request">요청 포함</button>
                <button class="menu_button sim-btn sim-btn-muted" id="sim-insert-cancel">취소</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('#sim-insert-response-only').addEventListener('click', async () => {
        overlay.remove();
        await insertSimIntoCurrentChat(null, responseText);
    });
    overlay.querySelector('#sim-insert-with-request').addEventListener('click', async () => {
        overlay.remove();
        await insertSimIntoCurrentChat(promptText, responseText);
    });
    overlay.querySelector('#sim-insert-cancel').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

/**
 * 시뮬 내용을 현재 채팅 끝에 붙인다. 대화 턴이 있으면 턴마다 메시지 하나씩 들어간다.
 * @param {string|null} promptText 맨 앞에 유저 메시지로 넣을 시뮬 요청
 * @param {string|Array<{role: string, text: string}>} response
 */
export async function insertSimIntoCurrentChat(promptText, response) {
    try {
        const turns = toTurns(response);
        if (!turns.length) return;
        if (promptText) turns.unshift({ role: 'user', text: promptText });
        if (turns.length > 2 && !confirm(`메시지 ${turns.length}개가 현재 채팅 끝에 추가됩니다. 계속할까요?`)) return;

        const context = getContext();
        for (const turn of turns) {
            const message = turnToMessage(turn, context);
            chat.push(message);
            addOneMessage(message);
        }

        await saveChatConditional();
        toastr.success(turns.length > 2
            ? `메시지 ${turns.length}개를 현재 챗에 삽입했습니다.`
            : '시뮬 응답이 현재 챗에 삽입되었습니다.', '시뮬 매니저');
    } catch (err) {
        console.error(DEBUG_PREFIX, 'Failed to insert into chat:', err);
        toastr.error('기존 챗 삽입에 실패했습니다.', '시뮬 매니저');
    }
}
