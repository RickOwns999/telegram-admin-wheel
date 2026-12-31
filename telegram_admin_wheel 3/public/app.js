(() => {
  const tg = window.Telegram?.WebApp;
  if (tg) { tg.ready(); tg.expand(); }

  const $ = (id) => document.getElementById(id);
  const canvas = $('wheel');
  const ctx = canvas.getContext('2d');
  const participantsEl = $('participants');
  const daysEl = $('days');
  const saveButton = $('save-button');
  const spinButton = $('spin-button');
  const statusEl = $('status-message');
  const historyEl = $('history-list');
  const countEl = $('participant-count');
  const resultBox = $('result-box');
  let rotation = 0;
  let participants = [];
  let busy = false;
  let isAdmin = false;

  function authHeaders() {
    return { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': tg?.initData || '' };
  }

  async function api(path, options = {}) {
    const response = await fetch(path, { ...options, headers: { ...authHeaders(), ...(options.headers || {}) } });
    let body = {};
    try { body = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(body.detail || `Ошибка ${response.status}`);
    return body;
  }

  function readNames() {
    const raw = participantsEl.value.split(/[\n,;]+/).map(x => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
    const seen = new Set();
    return raw.filter(name => {
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function pluralPeople(n) {
    const x = n % 100;
    if (x >= 11 && x <= 14) return 'участников';
    const y = n % 10;
    if (y === 1) return 'участник';
    if (y >= 2 && y <= 4) return 'участника';
    return 'участников';
  }

  function pluralDays(n) {
    const x = n % 100;
    if (x >= 11 && x <= 14) return 'дней';
    const y = n % 10;
    if (y === 1) return 'день';
    if (y >= 2 && y <= 4) return 'дня';
    return 'дней';
  }

  function updateCount(count = participants.length) {
    countEl.textContent = `${count} ${pluralPeople(count)}`;
  }

  function setSpinDisabled(disabled) {
    spinButton.disabled = disabled;
    $('wheel-spin').disabled = disabled;
  }

  function drawWheel(names) {
    const size = canvas.width;
    const center = size / 2;
    const radius = center - 5;
    ctx.clearRect(0, 0, size, size);
    if (!names.length) {
      ctx.beginPath();
      ctx.arc(center, center, radius, 0, Math.PI * 2);
      ctx.fillStyle = '#303a59';
      ctx.fill();
      ctx.fillStyle = '#e8e7ff';
      ctx.font = 'bold 25px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Ждём участников', center, center);
      return;
    }

    const slice = Math.PI * 2 / names.length;
    names.forEach((name, i) => {
      const start = -Math.PI / 2 + i * slice;
      const end = start + slice;
      const hue = (252 + i * (290 / Math.max(names.length, 1))) % 360;
      ctx.beginPath();
      ctx.moveTo(center, center);
      ctx.arc(center, center, radius, start, end);
      ctx.closePath();
      ctx.fillStyle = `hsl(${hue}, 68%, ${i % 2 ? 48 : 55}%)`;
      ctx.fill();
      ctx.strokeStyle = '#ffffff55';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.save();
      ctx.translate(center, center);
      ctx.rotate(start + slice / 2);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.shadowColor = '#1c164b99';
      ctx.shadowBlur = 4;
      const fontSize = Math.max(12, Math.min(20, 230 / names.length));
      ctx.font = `700 ${fontSize}px -apple-system, sans-serif`;
      let label = String(name).split('|')[0].trim();
      const maxWidth = radius * .62;
      while (ctx.measureText(label).width > maxWidth && label.length > 4) label = label.slice(0, -2) + '…';
      ctx.fillText(label, radius - 22, 0, maxWidth);
      ctx.restore();
    });

    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff88';
    ctx.lineWidth = 5;
    ctx.stroke();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  }

  function renderHistory(items) {
    if (!items.length) {
      historyEl.innerHTML = '<p class="empty-state">Пока розыгрышей не было.</p>';
      return;
    }
    historyEl.innerHTML = items.map(item => {
      const date = new Date(item.created_at.replace(' ', 'T') + 'Z');
      const dateText = Number.isNaN(date.getTime()) ? item.created_at : date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return `<div class="history-item"><div class="history-avatar">🏅</div><div class="history-main"><div class="history-winner">${escapeHtml(item.winner)}</div><div class="history-date">#${escapeHtml(item.id)} · ${dateText} · ${item.participant_count} участн. · крутил: ${escapeHtml(item.spun_by || 'неизвестно')}</div></div><div class="history-days">${item.days} дн.</div></div>`;
    }).join('');
  }

  function showRole(role) {
    isAdmin = role === 'admin';
    $('settings-panel').classList.toggle('hidden', !isAdmin);
    $('history-panel').classList.toggle('hidden', !isAdmin);
    $('role-pill').textContent = isAdmin ? 'АДМИН' : 'УЧАСТНИК';
    $('role-pill').classList.remove('hidden');
    $('spin-note').textContent = isAdmin
      ? 'Можно проверить колесо самому. История и настройки видны только тебе.'
      : 'Нажми кнопку, чтобы запустить розыгрыш. Ты увидишь только результат своего вращения.';
  }

  async function loadState() {
    const state = await api('/api/state');
    showRole(state.role);
    participants = Array.isArray(state.participants) ? state.participants : [];
    if (isAdmin) {
      participantsEl.value = participants.join('\n');
      daysEl.value = state.days || 1;
      renderHistory(state.history || []);
    }
    $('prize-preview').textContent = `${state.days || 1} ${pluralDays(state.days || 1)} админки`;
    updateCount();
    drawWheel(participants);
    setSpinDisabled(participants.length === 0);
    if (!participants.length) {
      statusEl.textContent = isAdmin
        ? 'Добавь участников в настройках, чтобы запустить колесо.'
        : 'Администратор ещё не добавил участников.';
    }
  }

  async function saveSettings(showStatus = true) {
    if (!isAdmin) throw new Error('Настройки доступны только администратору.');
    const names = readNames();
    const days = Number(daysEl.value);
    if (!names.length) throw new Error('Добавь хотя бы одного участника.');
    if (names.length > 100) throw new Error('Максимум 100 участников.');
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Количество дней должно быть от 1 до 365.');

    const saved = await api('/api/settings', { method: 'POST', body: JSON.stringify({ participants: names, days }) });
    participants = saved.participants;
    participantsEl.value = participants.join('\n');
    $('prize-preview').textContent = `${days} ${pluralDays(days)} админки`;
    updateCount();
    drawWheel(participants);
    if (showStatus) {
      statusEl.style.color = '';
      statusEl.textContent = 'Настройки сохранены.';
    }
    setSpinDisabled(participants.length === 0);
    return saved;
  }

  function animateWheel(winnerIndex) {
    if (!participants.length) return Promise.resolve();
    const slice = 360 / participants.length;
    // The pointer is fixed at 12 o'clock. Align the selected slice's centre to it.
    const desiredAngle = ((360 - (winnerIndex + 0.5) * slice) % 360 + 360) % 360;
    const currentAngle = ((rotation % 360) + 360) % 360;
    const alignment = (desiredAngle - currentAngle + 360) % 360;
    const targetRotation = rotation + 360 * 7 + alignment;

    canvas.style.transition = 'none';
    canvas.style.transform = `rotate(${rotation}deg)`;
    void canvas.offsetWidth;

    return new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        canvas.removeEventListener('transitionend', onTransitionEnd);
        rotation = targetRotation;
        resolve();
      };
      const onTransitionEnd = event => {
        if (event.target === canvas && event.propertyName === 'transform') finish();
      };
      canvas.addEventListener('transitionend', onTransitionEnd);
      requestAnimationFrame(() => {
        canvas.style.transition = 'transform 5.4s cubic-bezier(.10,.78,.12,1)';
        canvas.style.transform = `rotate(${targetRotation}deg)`;
      });
      window.setTimeout(finish, 6000);
    });
  }

  saveButton.addEventListener('click', async () => {
    if (busy || !isAdmin) return;
    busy = true;
    saveButton.disabled = true;
    statusEl.style.color = '';
    statusEl.textContent = 'Сохраняю настройки…';
    try {
      await saveSettings(true);
    } catch (error) {
      statusEl.textContent = error.message;
      statusEl.style.color = '#ff9caa';
    } finally {
      busy = false;
      saveButton.disabled = false;
    }
  });

  participantsEl.addEventListener('input', () => {
    if (!isAdmin) return;
    const names = readNames();
    updateCount(names.length);
    drawWheel(names);
  });

  daysEl.addEventListener('input', () => {
    if (!isAdmin) return;
    const days = Math.max(1, Math.min(365, Number(daysEl.value) || 1));
    $('prize-preview').textContent = `${days} ${pluralDays(days)} админки`;
  });

  $('wheel-spin').addEventListener('click', () => spinButton.click());

  spinButton.addEventListener('click', async () => {
    if (busy || !participants.length) return;
    busy = true;
    setSpinDisabled(true);
    saveButton.disabled = true;
    statusEl.style.color = '';
    statusEl.textContent = 'Запускаю розыгрыш…';
    resultBox.classList.add('hidden');

    try {
      // Only an admin may persist draft settings. Participants always spin the saved server wheel.
      if (isAdmin) await saveSettings(false);
      const result = await api('/api/draw', { method: 'POST', body: '{}' });
      // Match the exact participant snapshot used by the server, even if the admin edited it moments ago.
      if (Array.isArray(result.participants) && result.participants.length) {
        participants = result.participants;
        drawWheel(participants);
        updateCount();
      }
      await animateWheel(result.winner_index);

      $('winner-name').textContent = result.winner;
      const grantMessage = result.admin_grant?.message ? ` · ${result.admin_grant.message}` : '';
      $('winner-prize').textContent = `${result.days} ${pluralDays(result.days)} админки · розыгрыш №${result.id}${grantMessage}`;
      resultBox.classList.remove('hidden');

      if (isAdmin) {
        statusEl.textContent = result.notified > 0
          ? `Результат записан. Уведомлено администраторов: ${result.notified}.`
          : 'Результат записан в закрытую историю администратора.';
        const refreshed = await api('/api/state');
        renderHistory(refreshed.history || []);
      } else {
        statusEl.textContent = 'Готово! Это результат твоего вращения. Остальные результаты видит только администратор.';
      }
      tg?.HapticFeedback?.notificationOccurred('success');
    } catch (error) {
      statusEl.textContent = error.message;
      statusEl.style.color = '#ff9caa';
      tg?.HapticFeedback?.notificationOccurred('error');
    } finally {
      busy = false;
      setSpinDisabled(participants.length === 0);
      saveButton.disabled = false;
    }
  });

  loadState().catch(error => {
    statusEl.textContent = error.message;
    statusEl.style.color = '#ff9caa';
    drawWheel([]);
    setSpinDisabled(true);
    if (!tg?.initData) statusEl.textContent = 'Открой приложение через кнопку в Telegram-боте.';
  });

  // Keep the administrator's private results list fresh while the Mini App is open.
  window.setInterval(async () => {
    if (!isAdmin || busy || document.visibilityState === 'hidden') return;
    try {
      const state = await api('/api/state');
      renderHistory(state.history || []);
    } catch (error) {
      console.warn('Не удалось обновить историю розыгрышей:', error);
    }
  }, 15000);
})();
