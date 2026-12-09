(() => {
  const usage = 'https://chatgpt.com/settings/usage';
  const maxText = 12000;
  const messages = {
    disconnected: 'ChatGPT 구독 미연결',
    awaiting_login: 'ChatGPT에서 로그인과 구독 사용 권한 확인을 마쳐 주세요.',
    unverified: '로그인 완료 · 구독 사용 확인 필요',
    ready: 'ChatGPT 구독 사용 가능',
    permission_required: 'ChatGPT에서 구독 사용 권한을 허용해 주세요.',
    limited: '구독 사용량 한도에 도달했어요. ChatGPT 사용량을 확인해 주세요.',
    ineligible: '선택한 계정 또는 앱에서 구독 사용이 허용되지 않았어요.',
    reauth_required: 'ChatGPT에 다시 로그인해 주세요.',
    declined: 'ChatGPT 연결이 취소됐어요.',
    authorization_error: 'ChatGPT가 로그인 요청을 완료하지 못했어요. 연결을 다시 시작해 주세요.',
    invalid_state: '로그인 요청이 만료됐어요. 다시 연결해 주세요.',
    invalid_callback: 'ChatGPT에서 로그인 완료에 필요한 정보를 받지 못했어요. 연결을 다시 시작해 주세요.',
    invalid_identity: 'ChatGPT 로그인 정보를 확인하지 못했어요. 연결을 다시 시작해 주세요.',
    provider_error: 'OpenAI와 통신하는 중 문제가 발생했어요. 잠시 후 다시 시도해 주세요.',
    provider_network: 'ChatGPT 서버에 연결하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
    provider_timeout: 'ChatGPT 응답 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.',
    provider_unavailable: 'ChatGPT 서비스가 일시적으로 응답하지 않아요. 잠시 후 다시 시도해 주세요.',
    unsupported_capability: 'ChatGPT 구독 경로에서 이 요청 형식을 처리하지 못했어요.',
    forbidden: 'Drop을 127.0.0.1:3000 주소로 열어 다시 연결해 주세요.',
    account_mismatch: '처음 연결한 ChatGPT 계정으로 로그인해 주세요.',
    busy: '다른 AI 요청이 진행 중이에요. 잠시 후 다시 시도해 주세요.',
    incomplete: 'ChatGPT 응답이 끝나기 전에 중단됐어요. 다시 요청할 수 있어요.',
    provider_content_filtered: 'ChatGPT가 이 응답의 생성을 제한했어요.',
    no_model: '이 계정에서 사용할 모델을 확인하지 못했어요.',
    model_unavailable: '연결된 ChatGPT 모델을 사용할 수 없어요. 설정에서 구독 연결을 다시 확인해 주세요.',
    usage_confirmation_required: '추가 크레딧 설정을 확인해 주세요.',
    unavailable: 'AI 연결은 Docker에서 실행한 Drop에서 사용할 수 있어요.',
    invalid_organization: 'AI 정리 형식을 확인하지 못했어요. 다시 시도할 수 있습니다.',
    invalid_answer: '답변의 원문 근거를 확인하지 못했어요. 질문을 바꾸거나 다시 시도해 주세요.',
    invalid_answer_request: '질문이나 발췌 범위를 줄인 뒤 다시 시도해 주세요.',
    answer_consent_required: '전송할 내용을 먼저 확인해 주세요.',
    study_consent_required: '공부에 사용할 본문을 먼저 확인해 주세요.',
    invalid_study_request: '선택한 자료를 다시 확인해 주세요.',
    invalid_study_result: 'ChatGPT 응답에서 문제 형식이나 원문 근거를 확인하지 못했어요. 다시 보내면 같은 범위로 시도해요.',
    study_repeat: '이전에 출제한 개념이나 근거가 겹쳤어요. 다시 출제해 주세요.',
    study_changed: '공부에 사용한 자료나 복습 기록이 바뀌었어요. 다시 선택해 주세요.',
    interrupted: '정리 작업이 중단됐어요. 보류한 정리를 다시 시작할 수 있습니다.',
  };
  const message = code => messages[code] || 'ChatGPT 연결을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.';

  async function request(path, data) {
    let response;
    let payload;
    try {
      response = await fetch('/api/ai/' + path, data === undefined ? { cache: 'no-store' } : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      payload = await response.json();
    } catch { throw new Error('unavailable'); }
    if (!response.ok) throw new Error(payload.error);
    return payload;
  }

  function element(tag, text, attributes = {}) {
    const node = document.createElement(tag);
    node.textContent = text;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  function button(text) {
    return element('button', text, { type: 'button', class: 'button' });
  }

  function connectionControls(root, statusText, { startAgain = false } = {}) {
    const group = element('div', '', { class: 'ai-login-actions' });
    const connect = button(startAgain ? '로그인 다시 시작' : 'Continue with ChatGPT');
    connect.classList.add('primary');
    const refresh = button('연결 상태 확인');
    refresh.onclick = async () => {
      refresh.disabled = true;
      try {
        const current = await request('status');
        if (current.state === 'awaiting_login') {
          statusText.textContent = message(current.state);
        } else {
          await fillSettings(root, undefined, current);
        }
      } catch (error) {
        statusText.textContent = message(error.message);
      } finally {
        refresh.disabled = false;
      }
    };
    group.append(connect);
    if (startAgain) group.append(refresh);
    connect.onclick = async () => {
      connect.disabled = true;
      try {
        const { authorize } = await request('connect', {});
        const url = new URL(authorize);
        if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize') {
          throw new Error('invalid_callback');
        }
        const login = element('a', 'ChatGPT 로그인 열기', {
          href: url.href, class: 'button primary', target: '_blank', rel: 'noopener noreferrer',
        });
        const copy = button('로그인 링크 복사');
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(url.href);
            statusText.textContent = 'Chrome이나 Edge의 주소창에 링크를 붙여넣어 주세요.';
          } catch {
            statusText.textContent = '‘ChatGPT 로그인 열기’를 마우스 오른쪽 버튼으로 눌러 링크를 복사할 수 있어요.';
          }
        };
        statusText.textContent = '새 탭에서 로그인한 뒤 이 창으로 돌아와 연결 상태를 확인해 주세요.';
        group.replaceChildren(login, copy, refresh);
        login.focus();
      } catch (error) {
        statusText.textContent = message(error.message);
        connect.disabled = false;
      }
    };
    return group;
  }

  async function fillSettings(root, outcome, status) {
    if (!status) {
      try { status = await request('status'); }
      catch { status = { state: 'unavailable' }; }
    }
    if (!root.isConnected) return;
    const { state, model } = status;
    const statusText = element('p', message(state), { role: 'status' });
    const link = element('a', 'ChatGPT 사용량 설정', { href: usage, target: '_blank', rel: 'noopener noreferrer' });
    root.replaceChildren(statusText);
    const feedback = outcome && outcome !== 'signed_in' ? outcome : status.error;
    if (feedback) root.append(element('p', message(feedback), { role: 'alert' }));
    if (state === 'unavailable') return;
    if (outcome === 'signed_in' && state === 'disconnected') {
      statusText.textContent = '로그인 완료. 연결을 시작한 Drop 창으로 돌아가 ‘연결 상태 확인’을 눌러 주세요.';
      return;
    }
    if (model && state === 'ready') root.append(element('p', '연결 모델 ' + model, { class: 'settings-info' }));
    root.append(link);

    if (['unverified', 'limited'].includes(state)) {
      const label = element('label', '한도 초과 시 추가 크레딧 사용을 껐어요', { class: 'setting-row' });
      const check = element('input', '', { type: 'checkbox' });
      label.prepend(check);
      const verify = button('구독 연결 확인');
      verify.disabled = true;
      check.onchange = () => { verify.disabled = !check.checked; };
      verify.onclick = async () => {
        verify.disabled = check.disabled = true;
        statusText.textContent = '예제 문장으로 구독 사용을 확인하고 있어요.';
        try {
          await request('verify', { creditsDisabled: check.checked });
          await fillSettings(root);
          window.dispatchEvent(new Event('drop-plan-verified'));
        } catch (error) {
          statusText.textContent = message(error.message);
          verify.disabled = check.disabled = false;
        }
      };
      root.append(element('p', 'Drop의 사용량 설정에서 한도 초과 시 크레딧 사용을 끄고 아래에 표시해 주세요.'));
      root.append(label, verify);
    }
    if (['disconnected', 'permission_required', 'reauth_required', 'awaiting_login'].includes(state)) {
      link.before(connectionControls(root, statusText, { startAgain: state === 'awaiting_login' }));
    }
    if (!['disconnected', 'awaiting_login'].includes(state)) {
      const disconnect = button('연결 해제');
      disconnect.onclick = async () => {
        disconnect.disabled = true;
        try {
          const { revoked } = await request('disconnect', {});
          await fillSettings(root, revoked ? undefined : 'revocation_unconfirmed');
        } catch (error) {
          statusText.textContent = message(error.message);
          disconnect.disabled = false;
        }
      };
      root.append(' ', disconnect);
    }
  }

  async function fillSummary(root, body) {
    let status;
    try { status = await request('status'); }
    catch { status = { state: 'unavailable' }; }
    if (!root.isConnected) return;
    if (status.state === 'unavailable') return;
    if (status.state !== 'ready') {
      const settings = element('button', 'AI 연결 설정', { type: 'button', class: 'button', 'data-action': 'settings' });
      root.append(settings);
      return;
    }
    const run = button('ChatGPT로 요약');
    const info = body.length > maxText ? '본문 앞 12,000자를 ChatGPT에 보내 요약해요.' : '이 기록의 본문을 ChatGPT에 보내 요약해요.';
    root.append(run, element('p', info, { class: 'settings-info' }));
    const result = element('div', '', { role: 'status' });
    root.append(result);
    run.onclick = async () => {
      run.disabled = true;
      result.textContent = 'ChatGPT에서 요약하고 있어요.';
      try {
        const { text } = await request('summary', { text:body.slice(0,maxText) });
        result.replaceChildren(element('h3', 'ChatGPT 요약'), element('p', text));
        result.style.whiteSpace = 'pre-wrap';
      } catch (error) {
        result.textContent = message(error.message);
        if (error.message === 'limited') {
          result.append(' ', element('a', 'ChatGPT 사용량 설정', { href: usage, target: '_blank', rel: 'noopener noreferrer' }));
        }
      } finally { run.disabled = false; }
    };
  }

  messages.revocation_unconfirmed = 'Drop 연결을 해제했어요. ChatGPT 쪽 연결 상태는 사용량 설정에서 확인해 주세요.';
  window.DropPlanUI = { fillSettings, fillSummary, message, answer:data => request('answer',data), study:data => request('study',data),
    organize: data => request('organize',data), status:() => request('status') };
})();
