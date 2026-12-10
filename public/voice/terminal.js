// CO-97 : terminal flottant de la vue vocale — prompt, tag #voix, appels d’outils en arbre, réponses « >> »,
// curseur bloc pendant la diffusion, défilement automatique. Garde la transcription rendue à la conversation.
import { PROMPT, toolLine, toolStatus, lastLogin } from './hud.js';

export function createTerminal(log) {
  const transcript = [];
  let user = null, assistant = null;
  const span = (cls, text = '') => Object.assign(document.createElement('span'), { className: cls, textContent: text });
  function add(cls, ...parts) {
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    const li = document.createElement('li'); li.className = 'vx-line ' + cls; li.append(...parts); log.append(li);
    if (stick) log.scrollTop = log.scrollHeight;
    return li;
  }
  const follow = () => { if (log.scrollHeight - log.scrollTop - log.clientHeight < 96) log.scrollTop = log.scrollHeight; };
  const endAssistant = () => { assistant?.cursor.remove(); assistant = null; };

  return {
    login(date = new Date()) { add('vx-sys', lastLogin(date)); },
    // Message de l’utilisateur ; la dictée arrive par morceaux et porte le tag #voix.
    user(text, { voice = false } = {}) {
      if (!text) return;
      endAssistant();
      if (!user || !voice) {
        const msg = { role: 'user', content: '' }; transcript.push(msg);
        const t = span('vx-u');
        add('vx-cmd', span('vx-p', PROMPT), ' ', t, ...(voice ? [span('vx-tag', '  #voix')] : []));
        user = voice ? { t, msg } : null;
        if (!voice) { t.textContent = text; msg.content = text; return; }
      }
      user.t.textContent += text; user.msg.content += text; follow();
    },
    // Réponse diffusée : renvoie true au premier morceau d’une réponse.
    assistant(text) {
      if (!text) return false;
      const first = !assistant;
      if (first) {
        user = null;
        const msg = { role: 'assistant', content: '' }; transcript.push(msg);
        const t = span('vx-t'), cursor = span('vx-cursor', '█');
        add('vx-ans', span('vx-pre', '>> '), t, cursor);
        assistant = { t, msg, cursor };
      }
      assistant.t.textContent += text; assistant.msg.content += text; follow();
      return first;
    },
    // Appel d’outil : « ├─ nom args » puis « └─ [ OK ] 142ms » une fois terminé.
    tool(name, args) {
      endAssistant(); user = null;
      add('vx-tool', span('vx-tree', '  ├─ '), span('vx-call', toolLine(name, args)));
      const status = span('vx-st', toolStatus(null));
      add('vx-tool', span('vx-tree', '  └─ '), status);
      return (ok, ms) => { status.textContent = toolStatus(ok, ms); status.classList.add(ok ? 'is-ok' : 'is-fail'); };
    },
    // Réplique hors conversation (pas gardée dans la transcription), ex. l’œil qui s’agace (CO-100).
    aside(text) { if (text) { endAssistant(); add('vx-ans vx-aside', span('vx-pre', '>> '), text); } },
    note(text, kind = '') { if (text) { endAssistant(); add('vx-sys' + (kind ? ' vx-' + kind : ''), (kind === 'error' ? '[ERR] ' : kind === 'warn' ? '[!] ' : '# ') + text); } },
    retry(onRetry) {
      const button = Object.assign(document.createElement('button'), { type: 'button', className: 'vx-btn', textContent: '[ reprendre ]' });
      const li = add('vx-sys', button);
      button.addEventListener('click', () => { li.remove(); onRetry(); });
    },
    interrupted() { endAssistant(); },
    endTurn() { endAssistant(); user = null; },
    transcript: () => transcript.map(m => ({ role: m.role, content: m.content.trim() })).filter(m => m.content),
  };
}
