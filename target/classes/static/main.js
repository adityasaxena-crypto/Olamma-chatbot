const modelSelect = document.getElementById('modelSelect');
const streamToggle = document.getElementById('streamToggle');
const thinkingToggle = document.getElementById('thinkingToggle');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');
const clearBtn = document.getElementById('clearBtn');
const chatContainer = document.getElementById('chatContainer');

// Keep conversation state for /api/chat
const messages = [];

function scrollToBottom() {
  chatContainer.scrollTop = chatContainer.scrollHeight;
}

function renderMessage(role, content) {
  const item = document.createElement('div');
  item.className = `msg ${role}`;

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = content;

  item.appendChild(bubble);
  chatContainer.appendChild(item);
  scrollToBottom();
  return bubble; // return bubble so we can update content during streaming
}

function renderAssistantBubble() {
  const item = document.createElement('div');
  item.className = 'msg assistant';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const thinkWrap = document.createElement('details');
  thinkWrap.className = 'thinking';
  thinkWrap.open = !!(thinkingToggle && thinkingToggle.checked);
  const thinkSummary = document.createElement('summary');
  thinkSummary.textContent = 'Thinking';
  const thinkPre = document.createElement('pre');
  thinkPre.className = 'thinking-pre';
  thinkWrap.appendChild(thinkSummary);
  thinkWrap.appendChild(thinkPre);

  const answerDiv = document.createElement('div');
  answerDiv.className = 'answer';

  bubble.appendChild(thinkWrap);
  bubble.appendChild(answerDiv);
  item.appendChild(bubble);
  chatContainer.appendChild(item);
  scrollToBottom();
  return { bubble, thinkWrap, thinkPre, answerDiv };
}

function splitThinking(raw) {
  // Accumulate all <think>...</think> (including incomplete tail)
  const blocks = [];
  let rest = '';
  let i = 0;
  while (i < raw.length) {
    const open = raw.indexOf('<think>', i);
    if (open === -1) { rest += raw.slice(i); break; }
    rest += raw.slice(i, open);
    const close = raw.indexOf('</think>', open + 7);
    if (close === -1) {
      blocks.push(raw.slice(open + 7));
      i = raw.length;
      break;
    } else {
      blocks.push(raw.slice(open + 7, close));
      i = close + 8;
    }
  }
  const thinking = blocks.join('');
  const answer = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  return { thinking, answer };
}

async function loadModels() {
  modelSelect.innerHTML = '';
  try {
    const res = await fetch('/api/models');
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    if (models.length === 0) throw new Error('No models found from Ollama');
    for (const m of models) {
      const name = m.name || m.model || String(m);
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      modelSelect.appendChild(opt);
    }
  } catch (e) {
    // Fallback to a common local name; user can edit manually
    const fallback = 'llama3.1:8b';
    const opt = document.createElement('option');
    opt.value = fallback;
    opt.textContent = fallback + ' (fallback)';
    modelSelect.appendChild(opt);
    console.warn('Failed to load models:', e);
  }
}

async function sendNonStream(model, prompt) {
  const req = {
    model,
    messages: [...messages, { role: 'user', content: prompt }],
    stream: false,
  };
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(await res.text());
  const data = await res.json();
  const content = data?.message?.content ?? '';
  return content;
}

async function sendStream(model, prompt, ui) {
  const req = {
    model,
    messages: [...messages, { role: 'user', content: prompt }],
    stream: true,
  };
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(await res.text());

  // Read NDJSON lines progressively
  const reader = res.body
    .pipeThrough(new TextDecoderStream())
    .getReader();

  let buffer = '';
  let raw = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        const delta = obj?.message?.content ?? obj?.response ?? '';
        if (delta) {
          raw += delta;
          const { thinking, answer } = splitThinking(raw);
          if (ui.thinkPre) ui.thinkPre.textContent = thinking;
          if (ui.answerDiv) ui.answerDiv.textContent = answer;
          if (ui.thinkWrap && thinkingToggle) ui.thinkWrap.open = thinkingToggle.checked;
          scrollToBottom();
        }
        if (obj?.done === true) return raw;
      } catch (err) {
        console.warn('Failed to parse NDJSON line', line, err);
      }
    }
  }
  return raw;
}

async function onSend() {
  const prompt = messageInput.value.trim();
  if (!prompt) return;

  // UI: render user message
  renderMessage('user', prompt);
  messages.push({ role: 'user', content: prompt });
  messageInput.value = '';

  const model = modelSelect.value;

  try {
    if (streamToggle.checked) {
      // Create placeholder assistant bubble for streaming
      const ui = renderAssistantBubble();
      const full = await sendStream(model, prompt, ui);
      const { thinking, answer } = splitThinking(full);
      ui.thinkPre.textContent = thinking;
      ui.answerDiv.textContent = answer;
      messages.push({ role: 'assistant', content: full });
    } else {
      const content = await sendNonStream(model, prompt);
      const ui = renderAssistantBubble();
      const { thinking, answer } = splitThinking(content);
      ui.thinkPre.textContent = thinking;
      ui.answerDiv.textContent = answer;
      messages.push({ role: 'assistant', content });
    }
  } catch (e) {
    renderMessage('assistant', 'Error: ' + e.message);
  }
}

sendBtn.addEventListener('click', onSend);
messageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    // Send on Enter (without Shift)
    onSend();
    e.preventDefault();
  }
  // Shift+Enter will create a new line
});

clearBtn.addEventListener('click', () => {
  messages.length = 0;
  chatContainer.innerHTML = '';
});

if (thinkingToggle) {
  thinkingToggle.addEventListener('change', () => {
    document.querySelectorAll('.thinking').forEach(d => {
      d.open = thinkingToggle.checked;
    });
  });
}

loadModels();
messageInput.focus();
