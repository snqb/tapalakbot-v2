(() => {
  const field = document.querySelector('#message');
  const tabs = [...document.querySelectorAll('.choices button')];
  const examples = document.querySelectorAll('article');
  const copy = document.querySelector('#copy');
  const status = document.querySelector('#steps');
  const drafts = [
    field.defaultValue,
    'Ищу детский велосипед с колёсами 20 дюймов в Бишкеке до 7 000 сом.',
    ''
  ];
  let active = 0;
  let revision = 0;

  function update() {
    revision++;
    copy.disabled = !field.value.trim();
    status.classList.remove('info');
    const hint = copy.disabled
      ? 'Напишите, что ищете. Поиск начнётся в Telegram, когда вы отправите сообщение.'
      : 'Скопируйте запрос, откройте Telegram, вставьте текст в чат и отправьте.';
    if (status.textContent !== hint) status.textContent = hint;
  }

  function change(index) {
    active = index;
    field.value = drafts[index];
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-pressed', String(i === index));
      examples[i].hidden = i !== index;
    });
    update();
  }
  tabs.forEach((tab, i) => tab.addEventListener('click', () => {
    if (i !== active) change(i);
    if (i === 2) field.focus();
  }));
  field.addEventListener('input', () => {
    drafts[active] = field.value;
    update();
  });
  copy.addEventListener('click', async () => {
    const text = field.value;
    if (!text.trim()) return;
    const id = ++revision;
    try {
      await navigator.clipboard.writeText(text);
      if (id !== revision) return;
      status.textContent = 'Скопировано! Теперь откройте Telegram, вставьте текст в чат и отправьте.';
    } catch {
      if (id !== revision) return;
      field.focus();
      field.select();
      field.setSelectionRange(0, text.length);
      status.textContent = 'Буфер недоступен. Скопируйте выделенный текст вручную, вставьте в чат и отправьте.';
    }
    status.classList.add('info');
  });
  change(0);
})();
