# Agent Cockpit : créer et lancer des tâches en langage naturel (CO-134)

L’agent **Cockpit** vit dans l’application : pas d’OpenClaw, pas de passerelle, pas de commande. Dans la page **Agents**, on lui écrit en français ce qu’on veut obtenir ; il reformule la demande, propose de 2 à 6 tâches, puis les crée dans **À faire** et les lance quand on répond « ok ».

## Utilisation

1. Page **Agents** : choisissez la connexion **Cockpit** dans la liste des connexions. Depuis **Paramètres › Agents**, le bouton « Discuter avec l’agent Cockpit » l’ouvre directement.
2. Décrivez la demande (« Je voudrais exporter les tâches d’un projet en CSV »). L’agent reformule, puis montre les propositions : un titre et une ligne de consignes chacune. **Rien n’est encore créé.**
3. Répondez :
   - « ok » (ou « oui », « vas-y »…) pour tout créer et lancer ;
   - « ok sauf la 2 » pour en retirer une ;
   - « change le titre de la 3… » pour modifier une proposition : l’agent remontre la liste et redemande votre accord.
4. L’agent crée les tâches retenues dans **À faire**, puis les lance **une seule à la fois par projet** : la première démarre, les suivantes attendent leur tour dans la file du projet (moteurs Claude Code et Codex). Sur un projet confié à OpenClaw, qui n’a pas de file, seule la première est lancée ; les autres restent dans À faire.
5. Il répond simplement : les codes créés (CO-…), ce que vous pourrez tester vous-même une fois le travail fini (bouton, page, adresse), les réglages utiles, et où voir le détail technique (la tâche, page Projets).

Le fil de conversation est gardé par le serveur Cockpit (`<COCKPIT_STATE_DIR>/agents/agents-store.json`) : il est le même sur tous les appareils.

## Réglages (tout dans Cockpit)

| Où | Quoi |
| --- | --- |
| **Paramètres › Agents · Cockpit** | Activer l’agent (actif par défaut), projet par défaut (sinon l’agent demande le projet), modèle (facultatif : remplace celui de l’assistant). |
| **Paramètres › Assistant** | Fournisseur et clé de la **conversation écrite** : Gemini (clé Gemini) ou un modèle texte compatible OpenAI (adresse, modèle, clé facultative). |

Aucune variable d’environnement ni commande n’est nécessaire. `web.env` reste le repli existant de l’assistant pour les clés (`GEMINI_API_KEY`, `COCKPIT_CHAT_API_KEY`…). Les clés restent en écriture seule : le navigateur sait seulement si une clé existe.

Sans clé ou sans modèle, l’agent répond par un renvoi vers **Paramètres › Assistant**, jamais par une erreur technique.

L’agent Cockpit fait partie du service agents intégré : en mode serveur, ou en local avec `COCKPIT_AGENTS=native` (sans lui, la page Agents passe encore par l’application PC).

## Accord explicite

Rien ne se crée ni ne se lance sans un accord écrit **après** l’affichage des propositions. Le serveur le vérifie lui-même, quoi que dise le modèle :

- les propositions sont gardées par le serveur avec la conversation ; l’outil de création ne prend que leurs numéros, si bien que ce qui est créé est exactement ce qui a été montré ;
- l’outil `creer_et_lancer` est refusé si le dernier message de l’utilisateur n’est pas un accord (« ok », « oui », « d’accord », « vas-y »… ; jamais « non », « pas ok », « attends ») ou s’il a été écrit avant la dernière version des propositions (une modification demande un nouvel accord) ;
- une proposition acceptée est consommée : un second « ok » ne recrée rien.

La règle est la même sur un projet sensible.

## Proposition de découpage

La proposition réutilise la consigne du bouton « Découper » (CO-129, `task-kit.cjs` : `splitPrompt` / `parseSplit`) à partir d’une demande libre, quand aucune tâche n’existe encore :

- contexte du projet lu par `projects.voice.proposalContext` : description, objectif et instructions du projet, `CLAUDE.md` et `README.md` de la copie locale, liste des fichiers suivis, tâches déjà ouvertes (pour ne pas les reproposer) ;
- un appel au fournisseur de conversation, sans outil, qui rend un JSON `[{title, instructions, expected, priority}]` ;
- 2 à 6 propositions au plus ; rien n’est créé ni lancé.

La même proposition est disponible par la route `POST /api/voice/split-proposal` (`{ "projet": "CO", "demande": "…" }` → `{ projet, propositions }`).

## Consignes de l’agent

Le prompt système (`cockpit-agent.cjs › instructions`) lui demande de reformuler la demande en français simple, de découper en 2 à 6 tâches livrables et vérifiables seules, d’écrire des consignes autoportantes (sources, contraintes, vérification attendue) sans jargon inutile, de ne jamais inventer un besoin non exprimé, et de finir par une réponse courte sans log ni commande. Si le modèle se tait après la création, le serveur écrit lui-même ce résumé.

## Architecture

| Fichier | Rôle |
| --- | --- |
| `cockpit-agent.cjs` | Agent : réglages (`<état>/agents/cockpit-agent.json`), prompt système, outils, accord explicite, création puis lancement. |
| `agents/service.cjs` | Connexion locale fixe `cockpit` (type `cockpit`, sans adresse ni secret) ; envoi des messages vers l’agent ; `GET/POST /api/agents/cockpit` pour Paramètres › Agents. |
| `voice.cjs` | `textEngine` (fournisseur de la conversation écrite, partagé avec l’assistant) et `proposeSplit` (+ route `split-proposal`). |
| `task-kit.cjs` | `splitPrompt(task, { full })`, `parseSplit` (garde `expected` et `priority`), `proposalPrompt`. |
| `projects.cjs` | `voice.proposalContext`, `voice.call(…, client)` (tâches marquées « Agent Cockpit »), `launch` (file d’attente par projet). |
| `public/agents-settings.js` | Carte **Paramètres › Agents · Cockpit**. |
| `public/integrations/feedme/agents.js` | Page Agents : état « Agent local », réglages renvoyant vers Paramètres. |

Outils de l’agent (exécutés par le serveur, via l’API Projets) : `lister_projets`, `lister_taches`, `lire_tache`, `proposer_taches`, `modifier_proposition`, `creer_et_lancer`.

## Limites connues

- Pas de pièces jointes dans la conversation avec l’agent Cockpit.
- L’agent lit le contexte du projet (CLAUDE.md, README, liste des fichiers), pas le contenu de chaque fichier : la lecture fine du code reste le travail de la tâche lancée.
