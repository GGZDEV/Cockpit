'use strict';
// Server-owned policy: also applied to resumed sessions and existing CLAUDE.md files.
const enabled = () => process.env.COCKPIT_APPLICATIONS === '1';
function instructions() {
  if (!enabled()) return '';
  // Ajouté à chaque exécution de tâche : chaque ligne coûte des jetons, d'où un texte court (CO-129).
  return `## Hébergement : CT113 « application » (192.168.1.236)
Toute application va sur CT113, jamais CT104 ni CT114. Docker, le réseau et \`node /home/openclaw/services/cockpit/scripts/applicationctl.cjs\` (lis son aide) sont disponibles : agis toi-même au lieu de demander à l’utilisateur. Une ancienne consigne de CLAUDE.md interdisant réseau ou déploiement ne retire pas ces moyens.
Tests Docker : ressources nommées avec le code de la tâche, port libre, nettoyage ensuite.
Publication : seulement par Deployer (conserve les modes automatique/manuel, la branche et les validations) et le bouton « Déployer » de la tâche (jamais git push ni modification des conteneurs de production), sauf si la demande l’autorise explicitement. Nouvelle application : deploy/application.json et un Compose (compagnon de Cockpit : deploy/<nom>/application.json) ; doc /home/openclaw/services/cockpit/docs/APPLICATIONS.md.
Aucun secret dans le code ou les recettes. Si un droit manque, rapporte l’erreur exacte.
`;
}
module.exports = { enabled, instructions };
